// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { runInAction } from 'mobx';
import { afterEach, expect, it, vi } from 'vitest';
import { MessageProvider } from '@gugu/session-ui/react/components';
import { LocalizationProvider, setLocalePreference } from '@/i18n';
import { registerSessionLocaleResources, translateSessionMessage } from '@renderer/localization/locale-store';
import { followRendererSession, queryClient as replicaClient } from '@/lib/replica';
import type { AgentPayload } from '@shared/core/agents/agent-payload';

const active = vi.hoisted(() => ({
  store: null as unknown, source: null as unknown, agents: [] as AgentPayload[],
  read: vi.fn(), knownConnection: true, renderComposer: false,
  refreshAuth: vi.fn(async () => ({ success: true, data: { kind: 'authenticated' } })),
}));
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
vi.mock('@renderer/lib/agent-config/runtime-client', async (original) => ({
  ...await original<typeof import('@renderer/lib/agent-config/runtime-client')>(),
  getAgentConfigRuntimeClient: async () => ({
    refreshAuthStatus: active.refreshAuth,
    agents: { state: () => ({ subscribe: () => () => {} }) },
  }),
}));

vi.mock('@renderer/lib/chat/agent-conversation-view', async () => {
  const { ChatComposer } = await import('@gugu/session-ui/react/components');
  return { AgentConversationComposer: (props: React.ComponentProps<typeof ChatComposer>) =>
    active.renderComposer ? <ChatComposer {...props} /> : <div data-testid="fixture-composer" /> };
});
Object.defineProperty(window, 'electronAPI', {
  configurable: true,
  value: {
    // The harness's own model catalog answers "not probed yet" (a catalog answer, ❌ an empty list in its place).
    invoke: async (channel: string, ...args: unknown[]) => channel === 'sessionTimeline.sessionCreateModels' ? active.read(...args)
      : channel === 'agents.modelCatalog' ? { state: { kind: 'unknown' }, refreshing: false } : [],
    eventOn: () => () => {}, eventSend: () => {}, getPathForFile: () => '',
    subscribeAppActive: (listener: (active: boolean) => void) => { listener(true); return () => {}; },
  },
});
const { AcpChatStore } = await import('@renderer/features/sessions/acp/acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');
const { ComposerForStore } = await import('./acp-composer-for-store');
const modeMap = {
  plan: { id: 'plan' }, 'read-only': { id: 'default' }, edit: { id: 'acceptEdits' },
  'ai-review': { id: 'auto' }, 'full-access': { id: 'bypassPermissions' },
};
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let store: InstanceType<typeof AcpChatStore> | null = null;
let client: QueryClient | null = null;
// The permission menu is an account replica: it reads while someone is signed in.
followRendererSession('SIGNED_IN', 'permission-menu-test');

afterEach(() => {
  act(() => root?.unmount()); container?.remove(); store?.dispose(); client?.clear(); replicaClient.clear();
  root = null; container = null; store = null; client = null;
  active.store = null; active.source = null; active.agents = []; active.read.mockReset(); active.knownConnection = true; active.renderComposer = false;
});

it('opens an own-credential ACP chat without probing sign-in for the cost hint', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  const composerSlot = document.body.appendChild(document.createElement('div'));
  try {
    registerSessionLocaleResources();
    setLocalePreference('en-US');
    const id = 'auth-hint-own';
    active.agents = [{
      id: 'claude', name: 'Claude', status: 'available', reading: 'installed', command: 'claude',
      capabilities: {
        acp: { kind: 'supported', liveSettings: { permission: { channel: 'acp-config-option' } } },
        autoApprove: { kind: 'supported', modes: modeMap }, models: { kind: 'none' }, effort: { kind: 'none' },
        sessions: {}, sessionpage: { acp: { identity: 'addressable', messageTransport: 'router' } },
        auth: { kind: 'none' },
      },
    } as unknown as AgentPayload];
    active.source = { sessions: new Map([[id, {
      status: 'closed', markSeen: async () => {},
      data: { id, providerId: 'claude', model: 'opus', permissionMode: 'edit', platformModel: null },
    }]]) };
    active.read.mockResolvedValue({ ok: true, value: { permissionOptions: null } });
    store = new AcpChatStore(id, 'project');
    active.store = store;
    const current = store;
    runInAction(() => {
      (current as unknown as { _bootstrapped: boolean })._bootstrapped = true;
      current.historyLoading = false;
    });
    container = document.body.appendChild(document.createElement('div'));
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(container);
    const editorApiRef = React.createRef<import('@gugu/session-ui/react/components').PromptEditorRef>();
    await act(async () => root!.render(
      <LocalizationProvider><QueryClientProvider client={client!}><MessageProvider locale="en-US" translate={translateSessionMessage}>
        <ComposerForStore store={current} editorApiRef={editorApiRef} composerSlot={composerSlot} modelMenuRequest={0}
          onModelMenuRequest={() => {}} permissionMenuRequest={0} onMembershipLockChange={() => {}} onViewAttachment={() => {}} />
      </MessageProvider></QueryClientProvider></LocalizationProvider>,
    ));
    expect(composerSlot.querySelector('[data-testid=fixture-composer]')).not.toBeNull();
    expect(active.refreshAuth).not.toHaveBeenCalled();
  } finally {
    act(() => root?.unmount()); root = null; composerSlot.remove();
    if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts);
    else Reflect.deleteProperty(document, 'fonts');
    vi.unstubAllGlobals();
  }
});

it('shows the recorded OpenCode permission while cold metadata catches up, without selecting a native row', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  const composerSlot = document.body.appendChild(document.createElement('div'));
  try {
    registerSessionLocaleResources();
    setLocalePreference('en-US');
    const id = 'opencode-cold-permission';
    active.renderComposer = true;
    active.source = { sessions: new Map([[id, {
      status: 'closed', markSeen: async () => {},
      data: { id, providerId: 'opencode', model: 'synthetic-model', permissionMode: 'edit', platformModel: null },
    }]]) };
    active.read.mockResolvedValue({ ok: true, value: { permissionOptions: {
      selected: null, available: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
    } } });
    store = new AcpChatStore(id, 'project');
    active.store = store;
    const current = store;
    runInAction(() => {
      (current as unknown as { _bootstrapped: boolean })._bootstrapped = true;
      current.historyLoading = false;
    });
    container = document.body.appendChild(document.createElement('div'));
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(container);
    const editorApiRef = React.createRef<import('@gugu/session-ui/react/components').PromptEditorRef>();
    await act(async () => root!.render(
      <LocalizationProvider><QueryClientProvider client={client!}><MessageProvider locale="en-US" translate={translateSessionMessage}>
        <ComposerForStore store={current} editorApiRef={editorApiRef} composerSlot={composerSlot} modelMenuRequest={0}
          onModelMenuRequest={() => {}} permissionMenuRequest={0} onMembershipLockChange={() => {}} onViewAttachment={() => {}} />
      </MessageProvider></QueryClientProvider></LocalizationProvider>,
    ));
    await vi.waitFor(() => expect(composerSlot.querySelector('[data-slot=composer-permission-mode]')).not.toBeNull());
    const triggerLabel = composerSlot.querySelector('[data-slot=composer-permission-mode]')!;
    expect(triggerLabel.textContent).toBe('Edit');
    expect(triggerLabel.getAttribute('title')).toBe('Edit');
    expect(triggerLabel.closest('button')?.getAttribute('aria-label')).toBe('Edit');
    expect(triggerLabel.hasAttribute('data-permission-mode-id')).toBe(false);
    expect(active.refreshAuth).not.toHaveBeenCalled();
  } finally {
    act(() => root?.unmount()); root = null; composerSlot.remove();
    if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts);
    else Reflect.deleteProperty(document, 'fonts');
    vi.unstubAllGlobals();
  }
});
