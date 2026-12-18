import { machineRegistry } from '@renderer/lib/machine-routing';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { runInAction } from 'mobx';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { MessageProvider } from '@gugu/session-ui/react/components';
import { LocalizationProvider, setLocalePreference } from '@/i18n';
import { registerSessionLocaleResources, translateSessionMessage } from '@renderer/localization/locale-store';
import { buildSessionPermissionOptions } from '@shared/session-permission-options';
import { followRendererSession, queryClient as replicaClient } from '@/lib/replica';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';

// #3992 owner 2026-11-26「直接省事不问就好了」: a model switch that needs a restart restarts at once, with no confirm
// dialog. The other restarts keep theirs: MCP toggle and permission here; the manual restart in session-actions.test.tsx.
// The panel is the real one; only the host seams are stubbed, and the host reload is a spy.
const active = vi.hoisted(() => ({
  store: null as unknown, source: null as unknown, agents: [] as AgentPayload[],
  reload: vi.fn(), read: vi.fn(), live: vi.fn(), remote: vi.fn(), outdated: vi.fn(),
}));
vi.mock('@renderer/lib/machine-clients', async importOriginal => ({
  ...await importOriginal<typeof import('@renderer/lib/machine-clients')>(),
  machineClient: () => ({
    hello: () => ({ appVersion: '0.0.1' }),
    api: { invoke: active.remote, eventOn: () => () => {}, eventSend: () => {} },
  }),
  machineEventOn: () => () => {},
  reportMachineOutdated: active.outdated,
}));
vi.mock('@renderer/features/sessions/request-session-reload', () => ({ requestSessionReload: active.reload }));
vi.mock('@renderer/features/tabs/pane-context', () => ({
  PaneContext: React.createContext(null),
  PaneProvider: ({ children }: { children: React.ReactNode }) => children,
  usePaneContext: () => ({ pane: { resolvedTabs: [{ isActive: true, kind: 'acp-chat', resource: { store: active.store } }] } }),
}));
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({
  sessionRegistry: { get: () => active.source, allSessions: () => new Map() },
}));
// session-selectors reads the registry through page-sessions-lookup: route it to the stand-in above, as its import did.
vi.mock('@renderer/features/sessions/stores/page-sessions-lookup', async () => {
  const { sessionRegistry } = await import('@renderer/features/sessions/stores/session-registry');
  return { bindPageSessionsLookup: () => {}, lookupPageSessions: (sessionId: string) => sessionRegistry.get(sessionId) };
});
vi.mock('@renderer/lib/chat/use-session-chat-layout', () => ({ useSessionChatLayout: () => ({ preset: 'single', userGutter: 0 }) }));
vi.mock('@renderer/features/integrations/use-connected-issue-providers', () => ({ useConnectedIssueProviders: () => ({ connectedProviders: [], isProviderUsable: () => false }) }));
vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({ usePromptLibrary: () => ({ value: [] }) }));
vi.mock('@renderer/lib/stores/use-agents', () => ({
  AGENTS_METADATA_QUERY_KEY: ['agents', 'metadata'],
  useAgents: () => ({ state: 'value', value: active.agents, stale: false, error: null }), useAgent: () => ({ state: 'unknown' }), useAgentIcon: () => undefined,
}));
vi.mock('@renderer/features/sessions/session-config/platform-model-catalog', async importOriginal => ({
  ...await importOriginal<typeof import('@renderer/features/sessions/session-config/platform-model-catalog')>(),
  usePlatformModelCatalog: () => ({
    models: [], agentDefault: null, sessionSelection: null, catalogError: null, settled: true, retry: () => {}, refresh: () => {},
  }),
}));
Object.defineProperty(window, 'electronAPI', {
  configurable: true,
  value: {
    invoke: async (channel: string, ...args: unknown[]) => channel === 'sessionTimeline.sessionCreateModels' ? active.read(...args)
      : channel === 'agents.modelCatalog' ? { state: { kind: 'unknown' }, refreshing: false }
      : channel === 'mcp.sessionMcpStatus' ? active.live(...args)
      : channel === 'mcp.sessionPanel' ? { success: true, data: {
        providerId: active.agents[0].id, liveStatusSupported: true, skills: [], toggleSupported: true, dialect: active.agents[0].id, granularity: 'per-server',
        servers: [
          { name: 'gugu', wireKey: 'gugu', enabled: true, readOnly: true },
          { name: 'github', wireKey: 'github', enabled: true },
          { name: 'docs', enabled: false },
          { name: 'team-notes', wireKey: 'team_notes', enabled: true, readOnly: true, library: 'delivered' },
          { name: 'gugu', wireKey: 'gugu', enabled: false, readOnly: true, library: 'collides', libraryWith: 'gugu' },
        ],
      } } : [],
    eventOn: () => () => {}, eventSend: () => {}, getPathForFile: () => '',
    subscribeAppActive: (listener: (active: boolean) => void) => { listener(true); return () => {}; },
  },
});
const { AcpChatStore } = await import('@renderer/features/sessions/acp/acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');
const { AcpChatPanel } = await import('@renderer/features/sessions/acp/acp-chat-panel');
const modeMap = {
  plan: { id: 'plan' }, 'read-only': { id: 'default' }, edit: { id: 'acceptEdits' },
  'ai-review': { id: 'auto' }, 'full-access': { id: 'bypassPermissions' },
};
const native = Object.values(modeMap).map(({ id }) => ({ id, name: id }));
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let store: InstanceType<typeof AcpChatStore> | null = null;
let client: QueryClient | null = null;
followRendererSession('SIGNED_IN', 'model-switch-no-confirm-test');

afterEach(() => {
  root?.unmount(); container?.remove(); store?.dispose(); client?.clear(); replicaClient.clear();
  root = null; container = null; store = null; client = null;
  active.store = null; active.source = null; active.agents = []; active.reload.mockReset(); active.read.mockReset(); active.live.mockReset();
});

/** A running session with restart-only model changes and either restart-only or live permissions. */
async function mountRunningSession(id: string, { providerId = 'claude', livePermission = false, forkId = '' } = {}) {
  registerSessionLocaleResources();
  setLocalePreference('zh-CN');
  await page.viewport(1100, 740);
  active.agents = [{
    id: providerId, name: providerId === 'codex' ? 'Codex' : 'Claude', status: 'available', reading: 'installed', command: providerId,
    capabilities: {
      acp: { kind: 'supported', liveSettings: { model: { channel: 'reload-session' }, permission: { channel: livePermission ? 'acp-config-option' : 'reload-session' } } },
      autoApprove: { kind: 'supported', modes: modeMap }, models: { kind: 'none' }, effort: { kind: 'none' },
      sessions: {}, sessionpage: { acp: { identity: 'addressable', messageTransport: 'router' } },
      auth: { kind: 'none' },
    },
  } as unknown as AgentPayload];
  active.source = { sessions: new Map([[id, {
    status: 'idle', markSeen: async () => {},
    data: { id, providerId, providerSessionId: `provider-${id}`, model: 'opus', permissionMode: livePermission ? 'edit' : 'full-access', platformModel: null },
  }]]) };
  active.read.mockResolvedValue({
    ok: true, value: { permissionOptions: buildSessionPermissionOptions({ modeMap, native, review: { allowed: true, reason: 'taskConfig.reviewNativeUnavailable' } }) },
  });
  active.reload.mockResolvedValue({ ok: true });
  store = new AcpChatStore(id, 'project', forkId ? { id: forkId, forkFromProviderSessionId: 'provider-' + id } : undefined);
  active.store = store;
  const current = store;
  runInAction(() => {
    (current as unknown as { _bootstrapped: boolean })._bootstrapped = true;
    current.historyLoading = false;
    current.session = {
      config: { current: () => ({
        modelOptions: { selected: 'opus', available: [{ id: 'opus', name: 'Opus 5.5' }, { id: 'sonnet', name: 'Sonnet 5.5' }] },
        modeOptions: { selected: livePermission ? 'acceptEdits' : 'bypassPermissions', available: native }, efforts: null, fastMode: null,
        availableCommands: [], acceptsImagePrompts: false,
      }) },
      sessionState: { current: () => ({
        lifecycle: 'ready', activeTurnId: null, pendingPermissions: [], queuedPrompts: [],
        isGenerating: false, canSubmit: true, canCancel: false,
      }) },
      activeTurn: { current: () => null }, canSyncDraft: () => false,
      usage: { current: () => null }, dispose: () => {},
    } as never;
  });
  container = document.body.appendChild(document.createElement('div'));
  container.className = 'emlight gugu-skin';
  container.style.height = '700px';
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  root.render(<LocalizationProvider><QueryClientProvider client={client}><MessageProvider locale="zh-CN" translate={translateSessionMessage}><AcpChatPanel /></MessageProvider></QueryClientProvider></LocalizationProvider>);
  return current;
}
const visibleRows = () => [...document.querySelectorAll('[role=option]')].filter(row => row.getBoundingClientRect().width > 0) as HTMLElement[];
// The restart confirm is `SessionReloadConfirm` → `ConfirmationDialog`; its confirm button is the one marker it owns.
const confirmDialog = () => document.querySelector('[data-testid=confirmation-dialog-confirm]');

it('an idle model switch that needs a restart restarts at once, with no confirm dialog', async () => {
  const id = 'model-switch-no-confirm-3992';
  await mountRunningSession(id);
  await page.getByTestId('composer-model-trigger').click();
  await until('model menu lists the other model', () => visibleRows().some(row => row.textContent?.includes('Sonnet 5.5')));
  visibleRows().find(row => row.textContent?.includes('Sonnet 5.5'))!.click();
  await until('the restart is requested', () => active.reload.mock.calls.length > 0);
  expect(active.reload.mock.calls[0][0]).toMatchObject({ sessionId: id, model: 'sonnet' });
  expect(confirmDialog()).toBeNull();
});

it('a permission change that needs a restart still asks first', async () => {
  const current = await mountRunningSession('permission-still-asks-3992');
  vi.spyOn(current, 'setMode').mockResolvedValue({ kind: 'restart-required', requestedValue: 'acceptEdits' } as never);
  await until('native qualification read', () => active.read.mock.calls.length > 0);
  await page.getByText('完全访问', { exact: true }).click();
  await until('permission menu appears', () => visibleRows().some(row => row.textContent === '自动接受编辑'));
  visibleRows().find(row => row.textContent === '自动接受编辑')!.click();
  await until('the restart confirm opens', () => confirmDialog() !== null);
  expect(document.body.textContent).toContain('将权限切换为「自动接受编辑」');
  expect(active.reload).not.toHaveBeenCalled();
});

it('asks before reloading a normally live tier when the running process needs fresh permissions', async () => {
  const id = 'permission-launch-constraints';
  const current = await mountRunningSession(id, { livePermission: true });
  const setMode = vi.fn().mockResolvedValue({ success: true,
    data: { status: 'restart_required', channel: 'reload-session', requestedValue: 'bypassPermissions', launchPermissions: true } });
  Object.assign(current.session!, { setModeOption: setMode });
  await until('native qualification read', () => active.read.mock.calls.length > 0);
  await page.getByText('自动接受编辑', { exact: true }).click();
  await until('permission menu appears', () => visibleRows().some(row => row.textContent === '完全访问'));
  visibleRows().find(row => row.textContent === '完全访问')!.click();
  await until('permission reply', () => setMode.mock.calls.length === 1);
  await until('the restart confirm opens', () => confirmDialog() !== null);
  expect(active.reload).not.toHaveBeenCalled();
  await page.getByTestId('confirmation-dialog-confirm').click();
  await until('the restart is requested', () => active.reload.mock.calls.length === 1);
  expect(active.reload.mock.calls[0][0]).toMatchObject({ sessionId: id, permissionMode: 'full-access' });
});

it('/plan is Gugu\'s own command: picked, it enters plan mode and sends nothing to the agent', async () => {
  const current = await mountRunningSession('plan-command');
  const setMode = vi.spyOn(current, 'setMode').mockResolvedValue(null);
  const submit = vi.spyOn(current, 'submitPrompt');
  await page.getByTestId('prompt-editor').click();
  await userEvent.keyboard('/plan');
  await until('the /plan command is offered', () => visibleRows().some(row => /\/plan/.test(row.textContent ?? '')));
  await userEvent.click(visibleRows().find(row => /\/plan/.test(row.textContent ?? ''))!);
  await until('plan mode is asked for', () => setMode.mock.calls.length > 0);
  expect(setMode).toHaveBeenCalledWith('plan');
  expect(submit).not.toHaveBeenCalled();
});

async function openMcpPanel() {
  await page.getByTestId('prompt-editor').click();
  await userEvent.keyboard('/mcp');
  await until('the /mcp command is offered', () => visibleRows().some(row => /\/mcp/.test(row.textContent ?? '')));
  await userEvent.click(visibleRows().find(row => /\/mcp/.test(row.textContent ?? ''))!);
  await until('the MCP panel opens', () => document.querySelector('[data-testid=mcp-session-switch-github]') !== null);
}

it('an MCP toggle still asks before restarting', async () => {
  await mountRunningSession('mcp-still-asks-3992');
  await openMcpPanel();
  expect(active.live).not.toHaveBeenCalled();
  await page.getByTestId('mcp-session-switch-github').click();
  await page.getByTestId('mcp-session-apply').click();
  await until('the restart confirm opens', () => confirmDialog() !== null);
  expect(active.reload).not.toHaveBeenCalled();
});

const panel = () => document.querySelector('[data-testid=mcp-session-popover]')!;
const note = (name: string) => panel().querySelector('[data-testid=mcp-session-row-' + name + ']')?.textContent;
const liveServers = {
  kind: 'ready', truncated: false,
  servers: [
    { name: 'gugu', runtimeStatus: 'connected', authStatus: 'bearerToken' },
    { name: 'github', runtimeStatus: 'failed', authStatus: 'notLoggedIn' },
    { name: 'team_notes', runtimeStatus: 'starting', authStatus: null },
  ],
};

it('opens Codex MCP before the live reply and keeps the draft and source rows when it arrives', async () => {
  const read = Promise.withResolvers<typeof liveServers>();
  active.live.mockReturnValueOnce(read.promise);
  await mountRunningSession('mcp-live', { providerId: 'codex' });
  await openMcpPanel();
  expect(panel().textContent).toContain('正在读取连接状态');
  expect(panel().textContent).not.toContain('始终连接');
  await page.getByTestId('mcp-session-switch-github').click();
  read.resolve(liveServers);
  await until('server status arrives', () => !!note('github')?.includes('连接失败'));
  expect(note('github')).toContain('未登录');
  expect(note('gugu')).toContain('已连接');
  expect(panel().querySelectorAll('[data-testid=mcp-session-row-gugu]')[1].textContent).not.toContain('已连接');
  expect(note('docs')).toBe('未启用');
  expect(note('team-notes')).toContain('启动中');
  expect(active.live).toHaveBeenCalledExactlyOnceWith('mcp-live');
  await page.getByTestId('mcp-session-apply').click();
  await until('draft still applies', () => confirmDialog() !== null);
  expect(active.reload).not.toHaveBeenCalled();
});

it('does not replace an empty new reading with a late reply from the last opening', async () => {
  const read = Promise.withResolvers<typeof liveServers>();
  active.live.mockReturnValueOnce(read.promise).mockResolvedValueOnce({ kind: 'ready', servers: [], truncated: false });
  await mountRunningSession('mcp-reopen', { providerId: 'codex' });
  await openMcpPanel();
  expect(active.live).toHaveBeenCalledOnce();
  await page.getByText('取消', { exact: true }).click();
  await until('panel closes', () => !panel());
  await openMcpPanel();
  expect(panel().textContent).toContain('没有可显示的连接状态');
  read.resolve(liveServers);
  await read.promise;
  await page.getByTestId('mcp-session-switch-github').click();
  expect(active.live).toHaveBeenCalledTimes(2);
  expect(panel().textContent).toContain('没有可显示的连接状态');
  expect(note('github')).not.toContain('连接失败');
});

it('does not display the parent’s working connection in a Codex fork with a failed server', async () => {
  active.live.mockImplementation(async id => ({
    ...liveServers, servers: [{ name: 'github', runtimeStatus: id === 'mcp-parent' ? 'connected' : 'failed', authStatus: null }],
  }));
  const current = await mountRunningSession('mcp-parent', { providerId: 'codex', forkId: 'mcp-fork' });
  expect(current.runtimeSessionId).toBe('mcp-fork');
  await openMcpPanel();
  expect(note('github')).not.toContain('已连接');
  expect(panel().textContent).toContain('不支持读取连接状态');
  expect(active.live).not.toHaveBeenCalled();
});

it('does not request a machine update when a remote host lacks the optional live method', async () => {
  const id = 'mcp-remote';
  await mountRunningSession(id, { providerId: 'codex' });
  active.remote.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel === 'mcp.sessionMcpStatus') throw new Error("No handler registered for 'mcp.sessionMcpStatus'");
    if (channel !== 'mcp.sessionPanel') return window.electronAPI!.invoke(channel, ...args);
    return { success: true, data: {
      providerId: 'codex', skills: [], toggleSupported: true, dialect: 'codex', granularity: 'per-server',
      servers: [{ name: 'github', wireKey: 'github', enabled: true }],
    } };
  });
  machineRegistry.register('older-machine', [id]);
  try {
    await openMcpPanel();
    expect(active.remote).toHaveBeenCalledWith('mcp.sessionPanel', id);
    expect(active.outdated).not.toHaveBeenCalled();
    expect(active.remote).not.toHaveBeenCalledWith('mcp.sessionMcpStatus', id);
    expect(panel().textContent).toContain('不支持读取连接状态');
    await page.getByTestId('mcp-session-switch-github').click();
    await page.getByTestId('mcp-session-apply').click();
    await until('the old host can still apply configuration', () => confirmDialog() !== null);
  } finally {
    machineRegistry.forgetMachine('older-machine');
    active.remote.mockReset();
    active.outdated.mockReset();
  }
});

it('a host advertising live support can still show and change MCP settings after a failed read', async () => {
  active.live.mockRejectedValueOnce(new Error('No handler registered'));
  await mountRunningSession('mcp-old', { providerId: 'codex' });
  await openMcpPanel();
  expect(panel().textContent).toContain('无法读取连接状态');
  expect(panel().textContent).not.toContain('No handler');
  await page.getByTestId('mcp-session-switch-github').click();
  await page.getByTestId('mcp-session-apply').click();
  await until('draft still applies', () => confirmDialog() !== null);
});

it('does not invent connections for ambiguous, unknown or omitted results', async () => {
  active.live.mockResolvedValueOnce({ kind: 'ready', truncated: true, servers: [
    liveServers.servers[0], liveServers.servers[0], { name: 'github', runtimeStatus: null, authStatus: 'unknown' },
    { name: 'outside', runtimeStatus: 'connected', authStatus: null },
  ] });
  await mountRunningSession('mcp-partial', { providerId: 'codex' });
  await openMcpPanel();
  expect(panel().textContent).toContain('仅显示部分连接状态');
  expect(note('gugu')).toContain('状态未知');
  expect(note('github')).toContain('状态未知');
  expect(note('team-notes')).toContain('状态未知');
  expect(panel().textContent).not.toContain('outside');
});
