import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { followRendererSession, queryClient as readModelClient, refreshFailure, useReplica } from '@/lib/replica';
import * as agentReplicas from './agent-replicas';
import { wireAgentReadings, agentIcons, agentInstallationStatus, agentMetadata, agentSettings, agentsMetadata, harnessModelCatalog, harnessModelCredential, installSourceVersions, managementAgent, managementAgents } from './agent-replicas';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentInstallProgressChannel, agentInstallationStatusUpdatedChannel } from '@shared/events/appEvents';
import { useAgentInstallationStatus, useAgentInstallationStatuses } from './use-agent-installation-statuses';
import { LibraryHostProvider, LOCAL_LIBRARY_HOST } from '@renderer/features/library/library-host';
import { toast } from '@renderer/lib/hooks/use-toast';
import { connectionAvailability } from '@renderer/features/settings/subscriptions/subscription-queries';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  listAgentInstallationStatus: vi.fn(),
  install: vi.fn(),
  update: vi.fn(),
  on: vi.fn<(channel: unknown, listener: (event: unknown) => void) => () => void>(() => () => {}),
  refreshLatestVersion: vi.fn(),
  probeAll: vi.fn(),
  refreshAuthStatus: vi.fn(),
}));

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async (machine: string | null) => ({
    refreshAuthStatus: (input: { providerId: string }) => mocks.refreshAuthStatus(machine, input),
  }),
}));

vi.mock('@renderer/lib/ipc', () => {
  const rpc = {
    agents: {
      listAgentInstallationStatus: mocks.listAgentInstallationStatus,
      install: mocks.install,
      update: mocks.update,
      refreshLatestVersion: mocks.refreshLatestVersion,
      probeAll: mocks.probeAll,
    },
  };
  return { rpc, rpcOn: () => rpc, events: { on: mocks.on }, onMachineEvent: () => () => {} };
});

vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn() }));

vi.mock('./use-agents', () => ({
  useAgents: () => ({ state: 'value', value: [], stale: false, error: null }),
}));

const ACCOUNT = 'account-1';
const SOURCE_VERSIONS_KEY = ['installSourceVersions', ACCOUNT, null, 'claude'] as const;

type Api = ReturnType<typeof useAgentInstallationStatuses>;

function Probe({ onReady }: { onReady: (api: Api) => void }) {
  onReady(useAgentInstallationStatuses());
  return React.createElement('div');
}

/**
 * The per-registry version numbers are a third cache, separate from the status query and the
 * agents metadata query, and they carry a 30-minute staleTime. Leaving them out of invalidate()
 * left the user with no way to refresh them: a source could read "outdated" forever while
 * "check for updates" re-ran and changed nothing on screen.
 *
 * Fake timers throughout — react-dom and react-query both schedule work on timers that would
 * otherwise fire after the teardown below has removed `window`, failing the run from outside
 * any test.
 */
describe('useAgentInstallationStatuses invalidate', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;
  let queryClient: QueryClient;
  let api: Api | undefined;
  let unwire: () => void = () => {};

  beforeEach(async () => {
    vi.useFakeTimers();
    mocks.listAgentInstallationStatus.mockResolvedValue([]);
    mocks.install.mockResolvedValue({ success: true, data: {} });
    mocks.refreshLatestVersion.mockResolvedValue(undefined);
    mocks.probeAll.mockResolvedValue(undefined);
    mocks.refreshAuthStatus.mockResolvedValue({ success: true, data: { kind: 'unknown' } });

    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Event', dom.window.Event);

    // The availability reading is a replica: it lives in the one client (lib/replica), cleared after each case.
    queryClient = readModelClient;
    followRendererSession('SIGNED_IN', ACCOUNT);
    // This computer's install-state push, wired once per document (embedded.tsx).
    unwire = wireAgentReadings();
    container = dom.window.document.getElementById('root') as HTMLDivElement;
    root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          // 结果提示现在走 catalog(toast 标题与失败文案都不再是硬编码英文),所以这个 hook
          // 真的需要 localization provider —— 缺它会在 useSessionMessages 处抛,而不是静默降级。
          React.createElement(
            SessionLocalizationProvider,
            null,
            React.createElement(Probe, {
              onReady: (value: Api) => {
                api = value;
              },
            })
          )
        )
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    unwire();
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    dom.window.close();
  });

  async function settle() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
  }

  // The open connection's sign-in reading (the account row's replica), as a mounted surface holds it.
  let availability: { auth: unknown; error: Error | null };
  async function renderAvailability(machine: string | null, providerId = 'codex') {
    function Availability() {
      const reading = useReplica(connectionAvailability, [machine, providerId, 'native']);
      availability = { auth: reading.state === 'value' ? reading.value : undefined, error: refreshFailure(reading) };
      return null;
    }
    const host = machine ? {
      ...LOCAL_LIBRARY_HOST,
      key: `remote:${machine}`,
      remote: { deviceId: machine, deviceLabel: machine, online: true, lastSeenAt: null },
    } : LOCAL_LIBRARY_HOST;
    await act(async () => {
      root.render(React.createElement(QueryClientProvider, { client: queryClient },
        React.createElement(SessionLocalizationProvider, null,
          // LibraryMainPanel remounts its host subtree when the selected device changes.
          React.createElement(LibraryHostProvider, { value: host, key: host.key },
            React.createElement(Probe, { onReady: (value: Api) => { api = value; } }),
            React.createElement(Availability)))));
    });
    await settle();
  }

  it('re-reads the open connection after installation through the existing cache refresh', async () => {
    let installed = false;
    mocks.refreshAuthStatus.mockImplementation(async () => ({
      success: true, data: { kind: installed ? 'unauthenticated' : 'unknown' },
    }));
    let finish!: (value: { success: true; data: object }) => void;
    mocks.install.mockImplementation(() => {
      installed = true;
      const statusEvent = mocks.on.mock.calls.find(([channel]) => channel === agentInstallationStatusUpdatedChannel);
      statusEvent![1]({ id: 'codex', reading: 'installed', installations: [] });
      return new Promise(resolve => { finish = resolve; });
    });
    await renderAvailability(null);
    expect(availability.auth).toEqual({ kind: 'unknown' });

    let operation!: Promise<unknown>;
    await act(async () => { operation = api!.installAsync({ id: 'codex', method: 'mise' }); });
    await settle();
    expect(mocks.refreshAuthStatus).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ success: true, data: {} }); await operation; });
    await settle();

    expect(availability.auth).toEqual({ kind: 'unauthenticated' });
    expect(mocks.refreshAuthStatus).toHaveBeenCalledTimes(2);
  });

  it('keeps the actual unknown reading when installation fails', async () => {
    mocks.install.mockResolvedValue({ success: false, error: { type: 'no-install-command' } });
    await renderAvailability(null);

    await act(async () => { await api!.installAsync({ id: 'codex', method: 'mise' }); });
    await settle();

    expect(availability.auth).toEqual({ kind: 'unknown' });
  });

  it.each([
    [null, { success: true, data: {} }, { result: 'ok' }],
    [null, { success: false, error: { type: 'no-install-command', output: 'private words' } }, { result: 'failed', reason: 'no-install-command' }],
    [null, { success: false, error: { type: 'cancelled' } }, { result: 'cancelled', reason: 'cancelled' }],
    [null, undefined, { result: 'failed', reason: 'unknown' }],
    ['server-a', { success: true, data: {} }, null],
  ])('tells how an install on this computer ended (machine %s, %j)', async (machine, answer, told) => {
    const eventSend = vi.fn();
    window.electronAPI = { eventSend } as never;
    try {
      mocks.install.mockResolvedValue(answer);
      await renderAvailability(machine);
      await act(async () => { await api!.installAsync({ id: 'codex' }).catch(() => undefined); });
      expect(eventSend.mock.calls).toEqual(told ? [['product-event:report', { account: ACCOUNT, event: { event: 'engine_install', engine: 'codex', ...told, duration_ms: expect.any(Number) } }]] : []);
    } finally { delete (window as { electronAPI?: unknown }).electronAPI; }
  });

  it('tells an install as the account it began under, whoever is signed in when it ends', async () => {
    const eventSend = vi.fn();
    window.electronAPI = { eventSend } as never;
    try {
      let fail!: (error: Error) => void;
      mocks.install.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
      await renderAvailability(null);
      let operation!: Promise<unknown>;
      await act(async () => { operation = api!.installAsync({ id: 'codex' }).catch(() => undefined); });
      await act(async () => { followRendererSession('SIGNED_IN', 'somebody-else'); fail(new Error('gone')); await operation; });
      expect(eventSend.mock.calls.map(([, sent]) => sent.account)).toEqual([ACCOUNT]);
    } finally { delete (window as { electronAPI?: unknown }).electronAPI; }
  });

  it('preserves an authentication read error after a successful install', async () => {
    await renderAvailability(null);
    mocks.refreshAuthStatus.mockRejectedValue(new Error('Authentication read failed'));

    await act(async () => { await api!.installAsync({ id: 'codex', method: 'mise' }); });
    await settle();

    expect(availability.error?.message).toBe('Authentication read failed');
    expect(availability.auth).not.toEqual({ kind: 'authenticated' });
  });

  it.each([
    { machine: 'server-b', providerId: 'codex' },
    { machine: 'server-a', providerId: 'claude' },
  ])('refreshes the initiating host/provider after switching to $machine/$providerId', async (other) => {
    let installed = false;
    mocks.refreshAuthStatus.mockImplementation(async (machine: string, { providerId }: { providerId: string }) => ({
      success: true, data: { kind: machine === 'server-a' && providerId === 'codex' && installed ? 'unauthenticated' : 'unknown' },
    }));
    let finish!: (value: { success: true; data: object }) => void;
    mocks.install.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await renderAvailability('server-a');
    let operation!: Promise<unknown>;
    await act(async () => { operation = api!.installAsync({ id: 'codex', method: 'mise' }); });
    await renderAvailability(other.machine, other.providerId);
    const otherReads = () => mocks.refreshAuthStatus.mock.calls.filter(([machine, input]) =>
      machine === other.machine && input.providerId === other.providerId);
    expect(otherReads()).toHaveLength(1);

    await act(async () => { installed = true; finish({ success: true, data: {} }); await operation; });
    await settle();

    expect(otherReads()).toHaveLength(1);
    expect(queryClient.getQueryState(connectionAvailability.key('server-a', 'codex', 'native')!)?.isInvalidated).toBe(true);
    expect(availability.auth).toEqual({ kind: 'unknown' });
    await renderAvailability('server-a');
    expect(availability.auth).toEqual({ kind: 'unauthenticated' });
    expect(otherReads()).toHaveLength(1);
  });

  it('keeps a pending recheck scoped when the host subtree remounts', async () => {
    let finish!: () => void;
    mocks.probeAll.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    await renderAvailability('server-a');
    await act(async () => { api!.probeAll(); });
    await renderAvailability('server-b');

    await act(async () => { finish(); });
    await settle();

    expect(mocks.refreshAuthStatus.mock.calls.filter(([machine]) => machine === 'server-b')).toHaveLength(1);
    expect(queryClient.getQueryState(connectionAvailability.key('server-a', 'codex', 'native')!)?.isInvalidated).toBe(true);
  });

  it.each([
    { version: '2.1.332', latest: '2.1.332', remaining: false, expected: 'claude updated to v2.1.332' },
    { version: '2.1.278', latest: '2.1.332', remaining: true, expected: 'Update still available for claude v2.1.332' },
  ])('waits for the target reading and reports $expected', async ({ version, latest, remaining, expected }) => {
    await renderAvailability('server-a');
    const status = {
      id: 'claude',
      installations: [{ version, latestVersion: latest, provenance: { ours: true }, updateAvailable: remaining }],
    };
    let finishRead!: (value: typeof status[]) => void;
    mocks.listAgentInstallationStatus.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
    mocks.update.mockResolvedValueOnce({ success: true, data: {} });
    let operation!: Promise<unknown>;
    await act(async () => { operation = api!.updateAsync({ id: 'claude', method: 'mise' }); });
    await settle();
    expect(finishRead).toBeTypeOf('function');
    expect(toast).not.toHaveBeenCalled();
    await act(async () => { finishRead([status]); await operation; });
    expect(toast).toHaveBeenCalledWith({ title: expected });
    expect(agentInstallationStatus.peekValue('server-a')?.[0]?.installations[0]?.updateAvailable).toBe(remaining);
  });


  it('keeps the verified version when a status read from before the update finishes late', async () => {
    await renderAvailability('server-a');
    const snapshot = (version: string) => [{ id: 'claude', installations: [
      { version, provenance: { ours: true }, updateAvailable: version !== '2.1.332', latestVersion: '2.1.332' },
    ] }];
    let oldRead!: (value: ReturnType<typeof snapshot>) => void;
    mocks.listAgentInstallationStatus.mockImplementationOnce(() => new Promise(resolve => { oldRead = resolve; }));
    let earlier!: Promise<void>;
    await act(async () => { earlier = agentInstallationStatus.refresh('server-a'); });
    expect(oldRead).toBeTypeOf('function');
    mocks.listAgentInstallationStatus.mockResolvedValue(snapshot('2.1.332'));
    mocks.update.mockResolvedValueOnce({ success: true, data: {} });
    await act(async () => { await api!.updateAsync({ id: 'claude', method: 'mise' }); });
    await act(async () => { oldRead(snapshot('2.1.278')); await earlier; });
    expect(toast).toHaveBeenCalledWith({ title: 'claude updated to v2.1.332' });
    expect(agentInstallationStatus.peekValue('server-a')?.[0]?.installations[0]?.version).toBe('2.1.332');
  });


  it('subscribes to progress while updating and clears it when the update settles', async () => {
    let complete!: (value: { success: true; data: object }) => void;
    mocks.update.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    let status!: ReturnType<typeof useAgentInstallationStatus>;
    function AgentProbe() { status = useAgentInstallationStatus('claude'); return null; }
    await act(async () => {
      root.render(React.createElement(QueryClientProvider, { client: queryClient },
        React.createElement(SessionLocalizationProvider, null, React.createElement(AgentProbe))));
    });
    let operation!: Promise<void>;
    await act(async () => { operation = status.update('mise', 'npmmirror'); });
    await settle();
    expect(status.isUpdating).toBe(true);
    expect(status.isInstalling).toBe(false);
    const subscription = mocks.on.mock.calls.find(call => call[0] === agentInstallProgressChannel);
    expect(subscription).toBeDefined();
    const progress = { providerId: 'claude', phase: 'downloading', elapsedMs: 3000, bytesDone: 1000, bytesTotal: 5000 };
    await act(async () => { (subscription![1] as (event: unknown) => void)(progress); });
    expect(status.installProgress).toEqual(progress);
    await act(async () => { complete({ success: true, data: {} }); await operation; });
    await settle();
    expect(status.isUpdating).toBe(false);
    expect(status.installProgress).toBeNull();
  });

  it('the statuses read before, a re-read that fails: the installation stays and the failure is handed to the surface', async () => {
    let status!: ReturnType<typeof useAgentInstallationStatus>;
    function AgentProbe() { status = useAgentInstallationStatus('claude'); return null; }
    await act(async () => {
      root.render(React.createElement(QueryClientProvider, { client: queryClient },
        React.createElement(SessionLocalizationProvider, null, React.createElement(AgentProbe))));
    });
    await settle();
    expect(status.statusFailure).toBeNull();
    mocks.listAgentInstallationStatus.mockRejectedValue(new Error('machine gone'));
    await act(async () => {
      const read = agentInstallationStatus.refresh(null).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(60_000);
      await read;
    });
    await settle();
    expect(agentInstallationStatus.peek(null)).toMatchObject({ state: 'value', value: [] });
    expect(status.statusFailure?.message).toBe('machine gone');
  });

  it('marks the per-registry version cache stale after an install', async () => {
    queryClient.setQueryData(SOURCE_VERSIONS_KEY, {
      npmmirror: { version: '1.0.0', outdated: true },
    });
    expect(queryClient.getQueryState(SOURCE_VERSIONS_KEY)?.isInvalidated).toBe(false);

    await act(async () => {
      api?.install({ id: 'claude' as never, method: 'npm', registry: 'npmmirror' });
    });
    await settle();

    expect(queryClient.getQueryState(SOURCE_VERSIONS_KEY)?.isInvalidated).toBe(true);
  });

  it('marks it stale after an explicit check for updates', async () => {
    queryClient.setQueryData(SOURCE_VERSIONS_KEY, {
      npmmirror: { version: '1.0.0', outdated: true },
    });

    await act(async () => {
      api?.refreshLatestVersion('claude');
    });
    await settle();

    expect(queryClient.getQueryState(SOURCE_VERSIONS_KEY)?.isInvalidated).toBe(true);
  });
  /**
   * #5719 owner 真机实测:装完之后「资源库 → 智能体」那张列表仍旧画着「未安装」,要切换页面
   * 或者重启应用才更新;点 ⟳ 重新检测也不管用。主进程那边没有问题 —— 同一时刻
   * `listAgentInstallationStatus` 已经报 available,是界面手里那份缓存没被作废。
   *
   * 徽标读的是 `agent.status`(AgentRow.tsx:8),来自 `useManagementAgents()` 的
   * `['agents','management']`,而它挂着 5 分钟 staleTime。这两条判据钉的就是那个键。
   */
  const MANAGEMENT_KEY = ['managementAgents', ACCOUNT, null] as const;

  it('装完之后，智能体列表那份缓存也被标脏（否则徽标要等切页面/重启）', async () => {
    queryClient.setQueryData(MANAGEMENT_KEY, [{ id: 'claude', status: 'unavailable' }]);
    expect(queryClient.getQueryState(MANAGEMENT_KEY)?.isInvalidated).toBe(false);

    await act(async () => {
      api?.install({ id: 'claude' as never, method: 'npm', registry: 'npmmirror' });
    });
    await settle();

    expect(queryClient.getQueryState(MANAGEMENT_KEY)?.isInvalidated).toBe(true);
  });

  it('⟳ 重新检测之后同样标脏', async () => {
    queryClient.setQueryData(MANAGEMENT_KEY, [{ id: 'claude', status: 'unavailable' }]);

    await act(async () => {
      api?.probeAll();
    });
    await settle();

    expect(queryClient.getQueryState(MANAGEMENT_KEY)?.isInvalidated).toBe(true);
  });

  /**
   * 这条判的是**整族**:装完 / 重新检测之后,从安装状态派生的每一个读数都重读(`refreshAgentReadings`,
   * agent-replicas.ts)。这里的键覆盖那个模块导出的**每一个** replica(下面先核覆盖):那里新加一个读数,这条先红,
   * 直到它列在这里 —— 它没带 `ofMachine`(标签与机器在前)的话,后半条红。
   */
  it('这一族里每一个都被作废', async () => {
    const keys = [
      agentInstallationStatus.key(null),
      agentsMetadata.key(null),
      agentReplicas.offeredAgents.key(null),
      managementAgents.key(null),
      managementAgent.key(null, 'claude'),
      agentIcons.key(null),
      agentMetadata.key(null, 'claude'),
      harnessModelCatalog.key(null, 'claude', 'acp'),
      harnessModelCredential.key(null, 'claude', 'opus'),
      agentReplicas.targetModelCatalog.key(null, 'claude', 'acp', 'opus'),
      installSourceVersions.key(null, 'claude'),
      agentSettings.key(null, 'claude'),
    ];
    const exported = (Object.values(agentReplicas) as unknown[])
      .filter((value): value is { name: string } => typeof value === 'object' && value !== null
        && typeof (value as { key?: unknown }).key === 'function' && typeof (value as { refresh?: unknown }).refresh === 'function')
      .map((model) => model.name);
    expect(exported.length).toBeGreaterThan(0);
    expect([...new Set(keys.map((key) => key![0]))].sort()).toEqual([...exported].sort());
    for (const key of keys) queryClient.setQueryData(key!, {});
    const updates = keys.map((key) => queryClient.getQueryState(key!)!.dataUpdateCount);

    await act(async () => {
      api?.probeAll();
    });
    await settle();

    // Invalidated, or (one a surface here shows) already read again.
    const left = keys.filter((key, index) => {
      const state = queryClient.getQueryState(key!)!;
      return !state.isInvalidated && state.dataUpdateCount === updates[index];
    }).map((key) => key![0]);
    expect(left).toEqual([]);
  });
});
