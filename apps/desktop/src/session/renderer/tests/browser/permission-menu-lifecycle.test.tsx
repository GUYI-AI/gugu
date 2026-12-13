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

const active = vi.hoisted(() => ({
  store: null as unknown, source: null as unknown, agents: [] as AgentPayload[],
  read: vi.fn(), reload: vi.fn(), knownConnection: true,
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
    models: [], agentDefault: null, sessionSelection: active.knownConnection ? null : undefined,
    catalogError: null, settled: true, retry: () => {}, refresh: () => {},
  }),
}));
Object.defineProperty(window, 'electronAPI', {
  configurable: true,
  value: {
    // The harness's own model catalog answers "not probed yet" (a catalog answer, ❌ an empty list in its place).
    invoke: async (channel: string, ...args: unknown[]) => channel === 'sessionTimeline.sessionCreateModels' ? active.read(...args)
      : channel === 'sessions.lifeView' && String(args[0]).startsWith('permission-menu-stopped-')
        ? { sessionId: args[0], version: 1, kind: 'dormant', pending: { count: 0, items: [] }, failure: null, stage: null, hold: null }
      : channel === 'agents.modelCatalog' ? { state: { kind: 'unknown' }, refreshing: false } : [],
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
// The permission menu is an account replica: it reads while someone is signed in.
followRendererSession('SIGNED_IN', 'permission-menu-test');

afterEach(() => {
  root?.unmount(); container?.remove(); store?.dispose(); client?.clear(); replicaClient.clear();
  root = null; container = null; store = null; client = null;
  active.store = null; active.source = null; active.agents = []; active.read.mockReset(); active.reload.mockReset(); active.knownConnection = true;
});

async function mountPanel(lifecycle: string, qualification: string, reported?: string[]) {
  const legacy = qualification === 'legacy' || qualification === 'missing';
  const providerId = legacy ? 'codex' : reported ? 'opencode' : 'claude';
  const modes = legacy ? {
    'read-only': { id: ':read-only' }, 'ai-review': { id: 'auto-review' }, 'full-access': { id: ':danger-full-access' },
  } : reported ? { 'read-only': { id: 'build' }, 'full-access': { id: 'full-access' } } : modeMap;
  registerSessionLocaleResources();
  setLocalePreference('zh-CN');
  await page.viewport(1100, 740);
  const id = 'permission-menu-' + lifecycle + '-' + qualification;
  active.knownConnection = qualification !== 'connection-unknown';
  active.agents = [{
    id: providerId, name: legacy ? 'Codex' : reported ? 'OpenCode' : 'Claude', status: 'available', reading: 'installed', command: providerId,
    capabilities: {
      acp: { kind: 'supported', liveSettings: { permission: { channel: 'acp-config-option' } } },
      autoApprove: { kind: 'supported', modes }, models: { kind: 'none' }, effort: { kind: 'none' },
      sessions: {}, sessionpage: { acp: { identity: 'addressable', messageTransport: 'router' } },
      auth: { kind: 'none' },
    },
  } as unknown as AgentPayload];
  active.source = { sessions: new Map([[id, {
    status: 'idle', markSeen: async () => {},
    data: { id, providerId, model: 'opus', permissionMode: legacy ? (qualification === 'legacy' ? 'edit' : undefined) : 'full-access', platformModel: null },
  }]]) };
  if (qualification === 'unreadable') active.read.mockRejectedValue(new Error('Native catalog unavailable'));
  else if (qualification === 'failed') active.read.mockResolvedValue({ ok: false, error: { code: 'create_models_failed', message: 'Secure secret storage is unavailable on this system.' } });
  else active.read.mockResolvedValue({
    ok: true, value: { permissionOptions: buildSessionPermissionOptions({ modeMap: modes, native: reported || legacy ? undefined : native, review: { allowed: qualification === 'allowed', reason: 'taskConfig.reviewNativeUnavailable' } }) },
  });
  store = new AcpChatStore(id, 'project');
  active.store = store;
  const current = store;
  const internals = current as unknown as { _bootstrapped: boolean };
  runInAction(() => {
    internals._bootstrapped = true;
    current.historyLoading = false;
    if (lifecycle === 'running') current.session = {
      permissionReady: true,
      config: { current: () => ({
        modelOptions: { selected: 'opus', available: [{ id: 'opus', name: 'Opus 5.5' }] },
        modeOptions: reported ? { selected: 'build', available: reported.map(id => ({ id, name: id })) }
          : { selected: 'bypassPermissions', available: native }, efforts: null, fastMode: null,
        availableCommands: [], acceptsImagePrompts: false,
      }) },
      sessionState: { current: () => ({
        lifecycle: 'ready', activeTurnId: null, pendingPermissions: [], queuedPrompts: [],
        isGenerating: false, canSubmit: true, canCancel: false,
      }) },
      usage: { current: () => null }, dispose: () => {},
    } as never;
    if (lifecycle === 'disconnected') current.reconcileAwaitingLink = true;
  });
  const submit = vi.spyOn(current, 'submitPrompt').mockResolvedValue();
  container = document.body.appendChild(document.createElement('div'));
  container.className = 'emlight gugu-skin';
  container.style.height = '700px';
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  root.render(<LocalizationProvider><QueryClientProvider client={client}><MessageProvider locale="zh-CN" translate={translateSessionMessage}><AcpChatPanel /></MessageProvider></QueryClientProvider></LocalizationProvider>);
  return { current, submit };
}

it.each(['running', 'stopped', 'disconnected'].flatMap(lifecycle =>
  ['allowed', 'native-denied', 'unreadable', 'failed', 'connection-unknown'].map(qualification => ({ lifecycle, qualification }))
))('the real ACP panel keeps the complete menu for $lifecycle / $qualification', async ({ lifecycle, qualification }) => {
  const { current, submit } = await mountPanel(lifecycle, qualification);
  if (active.knownConnection) await until('native qualification read', () => active.read.mock.calls.length > 0);
  await page.getByText('完全访问', { exact: true }).click();
  await until('permission menu appears', () => document.querySelector('[data-slot=combobox-content]') !== null);
  const rows = () => [...document.querySelectorAll('[role=option]')].filter(row => row.getBoundingClientRect().width > 0);
  expect(rows().map(row => row.textContent)).toEqual(['每次询问', '自动接受编辑', '替我批准', '完全访问']);
  await until('Auto reflects qualification', () => {
    const review = rows().find(row => row.textContent === '替我批准');
    return !!review && (review.getAttribute('aria-disabled') !== 'true') === (qualification === 'allowed');
  });
  // A read that failed is said as one, never as an eligibility question (#4043).
  if (qualification === 'unreadable' || qualification === 'failed') {
    await page.getByRole('option', { name: '替我批准', exact: true }).hover();
    await until('failed read explained', () => document.querySelector('[data-slot="permission-mode-detail"]')?.textContent === '读不到智能体的选项');
  }
  if (active.knownConnection) expect(active.read.mock.calls[0][0]).toEqual({ harness: 'claude', sessionView: 'general', model: 'opus' });
  else expect(active.read).not.toHaveBeenCalled();
  expect(current.session !== null).toBe(lifecycle === 'running');
  expect(submit).not.toHaveBeenCalled();
});

// Real OpenCode ACP session/new, configOptions[category=mode]: clean homes vs Gugu's full-access primary agent.
it.each([
  { version: '1.19.6', modes: ['build', 'plan'] },
  { version: '2.4.3', modes: ['build', 'plan'] },
  { version: '1.19.6', modes: ['build', 'full-access', 'plan'] },
  { version: '2.4.3', modes: ['build', 'plan', 'full-access'] },
])('OpenCode $version offers Full only when reported by this session: $modes', async ({ modes }) => {
  await mountPanel('running', 'allowed', modes);
  await page.getByText('每次询问', { exact: true }).click();
  await until('permission menu appears', () => document.querySelector('[role=option]') !== null);
  const rows = Array.from(document.querySelectorAll('[role=option] [data-permission-mode-id]'));
  expect(rows.map(row => row.getAttribute('data-permission-mode-id'))).toEqual(modes.filter(id => id !== 'plan'));
  expect(rows.map(row => row.textContent)).toEqual(modes.includes('full-access') ? ['每次询问', '完全访问'] : ['每次询问']);
});

it('OpenCode waits through reload and disconnect, then follows the new report in both directions', async () => {
  const { current } = await mountPanel('running', 'allowed', ['build', 'plan', 'full-access']);
  const old = current.session!;
  const show = async (full: boolean) => {
    await page.getByText('每次询问', { exact: true }).click();
    await until('permission menu visible', () => !!document.querySelector('[role=option]'));
    expect(!!document.querySelector('[role=option] [data-permission-mode-id=full-access]')).toBe(full);
    await userEvent.keyboard('{Escape}');
    await until('permission menu closed', () => !document.querySelector('[role=option]'));
  };
  await show(true);
  active.reload.mockResolvedValue({ ok: true });
  Object.assign(old, { setModeOption: vi.fn().mockResolvedValue({ success: true,
    data: { status: 'restart_required', channel: 'reload-session', requestedValue: 'full-access', launchPermissions: true } }) });
  for (const action of ['cancel', 'confirm']) {
    await page.getByText('每次询问', { exact: true }).click();
    await page.getByRole('option', { name: '完全访问', exact: true }).click();
    await page.getByTestId('confirmation-dialog-' + action).click();
    if (action === 'cancel') expect(active.reload).not.toHaveBeenCalled();
  }
  await until('confirmed restart', () => active.reload.mock.calls.length === 1);
  expect(active.reload.mock.calls[0][0]).toMatchObject({ permissionMode: 'full-access' });
  runInAction(() => { current.session = null; });
  await until('no stale permission while reloading', () => !document.querySelector('[data-slot=composer-permission-mode]'));
  expect(active.read).not.toHaveBeenCalled();
  const previous = old.config.current();
  const clean = { ...old, config: { current: () => ({ ...previous, modeOptions: {
    selected: 'build', available: [{ id: 'build', name: 'Build' }],
  } }) } } as typeof old;
  runInAction(() => { current.session = clean; });
  await show(false);
  runInAction(() => { current.session = { ...old, permissionReady: false } as typeof old; });
  await until('no stale permission while reconnecting', () => !document.querySelector('[data-slot=composer-permission-mode]'));
  runInAction(() => { current.session = { ...old, config: { current: () => ({ ...previous, modeOptions: {
    ...previous.modeOptions!, selected: 'full-access',
  } }) } } as typeof old; });
  await until('Full selected after the replacement confirms it',
    () => document.querySelector('[data-slot=composer-permission-mode]')?.textContent === '完全访问');
  expect(active.read).not.toHaveBeenCalled();
});

it('keeps the OpenCode picker when the host confirms it is stopped', async () => {
  await mountPanel('stopped', 'dormant', ['build', 'plan']);
  await until('stopped catalog read', () => active.read.mock.calls.length > 0);
  await page.getByText('完全访问', { exact: true }).click();
  await until('stopped tier choices', () => !!document.querySelector('[role=option] [data-permission-mode-id=build]'));
});

it.each([
  { record: 'legacy', label: '每次询问', checked: ['每次询问'] },
  { record: 'missing', label: '加载中…', checked: [] },
])('shows the same Codex tier on the trigger and in the menu on first open: $record', async ({ record, label, checked }) => {
  await mountPanel('stopped', record);
  await until('permission trigger visible', () => !!document.querySelector('[data-slot=composer-permission-mode]'));
  const trigger = document.querySelector('[data-slot=composer-permission-mode]')!;
  await userEvent.click(trigger);
  await until('three Codex rows', () => document.querySelectorAll('[role=option]').length === 3);
  expect(trigger.getAttribute('title')).toBe(label);
  expect(trigger.textContent).toBe(label);
  expect(Array.from(document.querySelectorAll('[role=option][aria-selected=true]'), row => row.textContent)).toEqual(checked);
});
