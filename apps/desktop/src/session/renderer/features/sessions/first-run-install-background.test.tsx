// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { AgentInstallHost } from '@/components/firstRun/AgentInstallHost';
import { NoticeHost } from '@/components/NoticeHost';
import { installAgents } from '@/components/firstRun/agent-installer';
import { queryClient } from '@/lib/replica';
import { dismissNotice, persistentNotices } from '@/lib/notices';
import { InitialResizeObserver } from '../../../../../../../tests/support/initialResizeObserver';

const f = vi.hoisted(() => ({ install: vi.fn(), status: vi.fn(), probe: vi.fn(), list: vi.fn(), cancel: vi.fn(), progress: vi.fn((): unknown => null) }));
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/lib/stores/use-agent-installation-statuses', () => ({
  useAgentInstallationStatuses: () => ({ installAsync: f.install }), useAgentInstallProgress: f.progress,
}));
vi.mock('@renderer/lib/stores/use-agents', () => ({ useAgents: () => ({ state: 'value', value: [{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude Code' }], stale: false, error: null }) }));
// This computer's saved record: it outlives the mounted provider, as the settings store outlives a quit.
const record = vi.hoisted(() => ({ wanted: [] as string[], listeners: new Set<() => void>() }));
vi.mock('@renderer/features/settings/app-settings-client', () => ({
  getAppSettingValueSnapshot: () => ({ wanted: record.wanted }), fetchAppSettingValue: async () => ({ wanted: record.wanted }),
}));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => {
  const { useSyncExternalStore } = await import('react');
  return { useAppSettingsKey: () => {
    const wanted = useSyncExternalStore((on) => { record.listeners.add(on); return () => record.listeners.delete(on); }, () => record.wanted);
    return { settings: { state: 'value', value: { value: { wanted } } },
      updateAsync: async (next: { wanted: string[] }) => { record.wanted = next.wanted; record.listeners.forEach((on) => on()); } };
  } };
});
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: { agents: { probe: f.probe, getAgentInstallationStatus: f.status, cancelInstall: f.cancel } } }));
// The shared installation status the agent store and Settings read; here a device entry over `f.list`.
vi.mock('@renderer/lib/stores/agent-replicas', async () => {
  const { replica } = await import('@/lib/replica');
  return { agentInstallationStatus: replica({ name: 'testAgentInstallationStatus', scope: 'device', read: (_device: string, _machine: null) => f.list() }) };
});

function Flow() {
  const [page, setPage] = useState('choose');
  return page === 'choose' ? <button onClick={() => { installAgents(['codex', 'claude']); setPage('next'); }}>Continue</button> : <p>Next setup step</p>;
}
let host: HTMLDivElement; let root: Root;
const deferred = () => { let resolve!: (x: { success: boolean }) => void; const promise = new Promise<{ success: boolean }>(r => { resolve = r; }); return { promise, resolve }; };
beforeEach(() => {
  // The notice host follows the composer's box (notice-host-position.ts); jsdom has no ResizeObserver.
  vi.stubGlobal('ResizeObserver', InitialResizeObserver);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  record.wanted = []; f.cancel.mockReset().mockResolvedValue(true);
  f.progress.mockReset().mockReturnValue(null); f.install.mockReset(); f.probe.mockReset().mockResolvedValue(undefined); f.list.mockReset().mockResolvedValue([]); f.status.mockReset().mockResolvedValue({ used: { kind: 'auto' }, installations: [{ isActive: true, provenance: { ours: true, kind: 'mise' }, status: 'available' }] });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); queryClient.clear(); });

describe('managed installations survive leaving the selection step (#7582)', () => {
  it('tracks both concurrent installs independently after continuing', async () => {
    const codex = deferred(), claude = deferred();
    f.install.mockImplementation(({ id }) => id === 'codex' ? codex.promise : claude.promise);
    await act(async () => root.render(<><NoticeHost /><AgentInstallHost /><Flow /></>));
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Next setup step');
    expect(f.install.mock.calls.map(([x]) => x)).toEqual([{ id: 'codex', method: 'mise' }, { id: 'claude', method: 'mise' }]);
    await act(async () => claude.resolve({ success: true }));
    expect(host.querySelectorAll('[data-testid="install-progress-track"]')).toHaveLength(1);
    await act(async () => codex.resolve({ success: true }));
    expect(host.querySelectorAll('[data-testid="install-progress-track"]')).toHaveLength(0);
    expect(host.querySelector('[data-testid="first-run-install-notification"]')).toBeNull();
    expect(record.wanted).toEqual([]);
    expect(f.status).toHaveBeenCalledWith('codex'); expect(f.status).toHaveBeenCalledWith('claude');
  });
  it.each([
    ['with a total', { bytesDone: 6_300_000, bytesTotal: 168_600_000 }, '6.0 MB / 160.8 MB'],
    ['without one', { bytesDone: 6_300_000 }, '6.0 MB'],
  ])('says how much has arrived, %s', async (_, bytes, amount) => {
    f.install.mockReturnValue(new Promise(() => {}));
    f.progress.mockReturnValue({ phase: 'downloading', elapsedMs: 1000, ...bytes });
    record.wanted = ['claude'];
    await act(async () => root.render(<><NoticeHost /><AgentInstallHost /></>));
    expect(host.querySelector('[data-testid="install-progress-detail"]')?.textContent).toBe(amount);
  });
  it('Cancel can be pressed again on a retry, when the first one lost the race to a failure', async () => {
    const first = Promise.withResolvers<unknown>();
    f.install.mockReturnValueOnce(first.promise).mockReturnValue(new Promise(() => {}));
    record.wanted = ['codex'];
    await act(async () => root.render(<><NoticeHost /><AgentInstallHost /></>));
    const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.first-run-install-task button')].find((item) => item.textContent === label);
    await act(async () => button('agentsPage.installCancel')!.click());
    expect(button('agentsPage.installCancel')!.disabled).toBe(true);
    await act(async () => first.resolve({ success: false, error: { type: 'command-failed', message: 'network', output: '' } }));
    await act(async () => button('firstRun.retry')!.click());
    expect(button('agentsPage.installCancel')!.disabled).toBe(false);
  });
  it('does not report an external installed copy as a successful managed install', async () => {
    f.install.mockResolvedValue({ success: true });
    f.status.mockResolvedValue({ used: { kind: 'auto' }, installations: [{ isActive: true, provenance: { ours: false, kind: 'path' }, status: 'available' }] });
    await act(async () => root.render(<><NoticeHost /><AgentInstallHost /><Flow /></>));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="alert"]')!.getAttribute('data-tier')).toBe('error');
    expect(host.querySelectorAll('[role="alert"] .first-run-install-task-line')).toHaveLength(2);
    expect(record.wanted).toEqual(['codex', 'claude']);
  });
  it('does not queue an agent again when someone goes back and continues while it is installing', async () => {
    const codex = deferred();
    f.install.mockImplementation(() => codex.promise);
    function BackAndForth() {
      return <><button data-k="a" onClick={() => installAgents(['codex'])}>Continue</button><button data-k="b" onClick={() => installAgents(['codex', 'claude'])}>Continue again</button></>;
    }
    await act(async () => root.render(<><NoticeHost /><AgentInstallHost /><BackAndForth /></>));
    await act(async () => host.querySelector<HTMLButtonElement>('[data-k="a"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-k="b"]')!.click());
    expect(f.install.mock.calls.map(([x]) => x.id)).toEqual(['codex', 'claude']);
    await act(async () => codex.resolve({ success: true }));
  });
});

describe('the product is another React root than the install host (embedded.tsx)', () => {
  it('installs an agent asked for from that root', async () => {
    f.install.mockReturnValue(new Promise(() => {}));
    await act(async () => root.render(<><NoticeHost /><AgentInstallHost /></>));
    const product = document.createElement('div'); document.body.append(product);
    const productRoot = createRoot(product);
    await act(async () => productRoot.render(<Flow />));
    await act(async () => product.querySelector('button')!.click());
    expect(f.install.mock.calls.map(([x]) => x.id)).toEqual(['codex', 'claude']);
    expect(host.querySelector('[data-testid="first-run-install-notification"]')).not.toBeNull();
    await act(async () => productRoot.unmount()); product.remove();
  });
});

describe('the record of wanted agents decides what is installed', () => {
  const mount = (children: React.ReactNode = null) => act(async () => root.render(<><NoticeHost /><AgentInstallHost />{children}</>));
  it('installs what is still wanted when the app opens again, with nothing pressed', async () => {
    f.install.mockReturnValue(new Promise(() => {}));
    await mount(<Flow />);
    await act(async () => host.querySelector('button')!.click());
    await act(async () => root.unmount());
    f.install.mockClear();
    root = createRoot(host);
    await mount();
    expect(f.install.mock.calls.map(([x]) => x.id)).toEqual(['codex', 'claude']);
  });
  it('a closed card is forgotten once the record asks for nothing, even if no card was up when that happened', async () => {
    const card = () => persistentNotices.read().find((notice) => notice.key === 'first-run-install');
    f.install.mockReturnValue(new Promise(() => {}));
    record.wanted = ['codex'];
    await mount();
    await act(async () => persistentNotices.close('first-run-install'));
    expect(card()?.deferred).toBe(true);
    await act(async () => root.unmount());
    // Finished by another run of the app: nothing is left to install.
    record.wanted = [];
    root = createRoot(host);
    await mount(<Flow />);
    await act(async () => host.querySelector('button')!.click());
    expect(card()?.deferred).toBe(false);
    await act(async () => dismissNotice('first-run-install'));
  });
  it('keeps an agent whose install a quit stopped, and drops one the person cancelled', async () => {
    record.wanted = ['codex', 'claude'];
    const codex = deferred(), claude = deferred();
    f.install.mockImplementation(({ id }) => id === 'codex' ? codex.promise : claude.promise);
    await mount();
    const cancelled = { success: false, error: { type: 'cancelled' } } as never;
    f.cancel.mockImplementation(async () => { claude.resolve(cancelled); return true; });
    const row = [...host.querySelectorAll('.first-run-install-task')].find((item) => item.textContent?.includes('Claude Code'))!;
    await act(async () => row.querySelector('button')!.click());
    await act(async () => codex.resolve(cancelled));
    expect(f.cancel).toHaveBeenCalledWith('claude');
    expect(record.wanted).toEqual(['codex']);
  });
});

describe('first run uses a copy already on this computer when it is new enough', () => {
  const copy = (reading: string, version: string | null, supported: boolean | null) => ({ id: 'codex', reading, version, versionSupported: supported,
    used: { kind: 'auto' }, installations: [] });
  function One() { return <button onClick={() => installAgents(['codex'])}>Continue</button>; }
  it('does not install when session start would accept the local copy', async () => {
    f.list.mockResolvedValue([copy('installed', '0.160.0', true)]);
    await act(async () => root.render(<><NoticeHost /><AgentInstallHost /><One /></>));
    await act(async () => host.querySelector('button')!.click());
    expect(f.probe).toHaveBeenCalledWith('codex');
    expect(f.install).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="first-run-install-notification"]')).toBeNull();
    expect(record.wanted).toEqual([]);
  });
  it.each([
    ['too old', [copy('installed', '0.145.0', false)], 'firstRun.installLocalOutdated'],
    ['failing to run', [copy('detected-but-broken', null, null)], 'firstRun.installLocalBroken'],
    ['running without a readable version', [copy('installed', null, null)], 'firstRun.installLocalBroken'],
    ['not found', [copy('not-detected', null, null)], 'firstRun.installLocalMissing'],
    ['absent from the list', [], 'firstRun.installLocalMissing'],
  ] as const)('installs its own copy without asking when the local one is %s, and says why', async (_label, statuses, reason) => {
    f.install.mockReturnValue(new Promise(() => {}));
    f.list.mockResolvedValue(statuses);
    await act(async () => root.render(<><NoticeHost /><AgentInstallHost /><One /></>));
    await act(async () => host.querySelector('button')!.click());
    expect(f.install.mock.calls.map(([x]) => x)).toEqual([{ id: 'codex', method: 'mise' }]);
    expect(host.querySelector('[data-testid="install-progress-heading"]')?.textContent).toBe(reason);
  });
});
