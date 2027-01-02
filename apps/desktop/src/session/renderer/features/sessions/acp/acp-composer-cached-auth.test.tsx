// @vitest-environment jsdom
import { SessionViewContext } from '../session-view-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { runInAction } from 'mobx';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { MessageProvider } from '@gugu/session-ui/react/components';
import { LocalizationProvider, setLocalePreference } from '@/i18n';
import { registerSessionLocaleResources, translateSessionMessage } from '@renderer/localization/locale-store';
import { followRendererSession, queryClient as replicaClient } from '@/lib/replica';
import type { AgentPayload } from '@shared/core/agents/agent-payload';

type AddAttachment = ReturnType<typeof import('./use-composer-attachments').useComposerAttachments>['fileUploads']['add'];

const active = vi.hoisted(() => ({
  store: null as unknown, source: null as unknown, agents: [] as AgentPayload[],
  read: vi.fn(), knownConnection: true, renderComposer: false, observeComposer: vi.fn(),
  panel: vi.fn(async (_id: string) => ({ success: true, data: { servers: [], skills: [], toggleSupported: false, dialect: null, granularity: 'per-server' } })),
  addAttachment: null as AddAttachment | null,
  refreshAuth: vi.fn(async () => ({ success: true, data: { kind: 'authenticated' } })),
}));
const openModal = vi.hoisted(() => vi.fn());
vi.mock('@renderer/lib/modal/modal-provider', async importOriginal => ({
  ...await importOriginal<typeof import('@renderer/lib/modal/modal-provider')>(),
  showModal: openModal,
}));
vi.mock('./use-composer-attachments', async importOriginal => {
  const actual = await importOriginal<typeof import('./use-composer-attachments')>();
  return {
    ...actual,
    useComposerAttachments: (...args: Parameters<typeof actual.useComposerAttachments>) => {
      const result = actual.useComposerAttachments(...args);
      active.addAttachment = result.fileUploads.add;
      return result;
    },
  };
});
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
    listCustomModels: async () => ({ success: true, data: [] }),
    agents: { state: () => ({ subscribe: () => () => {} }) },
  }),
}));

vi.mock('@renderer/lib/chat/agent-conversation-view', async () => {
  const { ChatComposer } = await import('@gugu/session-ui/react/components');
  return { AgentConversationComposer: (props: React.ComponentProps<typeof ChatComposer>) => {
    active.observeComposer(props);
    return active.renderComposer ? <ChatComposer {...props} /> : <div data-testid="fixture-composer" />;
  } };
});
const previousElectronAPI = Object.getOwnPropertyDescriptor(window, 'electronAPI');
Object.defineProperty(window, 'electronAPI', {
  configurable: true,
  value: {
    // The harness's own model catalog answers "not probed yet" (a catalog answer, ❌ an empty list in its place).
    invoke: async (channel: string, ...args: unknown[]) => channel === 'sessionTimeline.sessionCreateModels' ? active.read(...args)
      : channel === 'sessions.lifeView' && args[0] === 'opencode-cold-permission'
        ? { sessionId: args[0], version: 1, kind: 'dormant', pending: { count: 0, items: [] }, failure: null, stage: null, hold: null }
      : channel === 'agents.modelCatalog' ? { state: { kind: 'unknown' }, refreshing: false }
      : channel === 'mcp.sessionPanel' ? active.panel(String(args[0])) : [],
    eventOn: () => () => {}, eventSend: () => {}, getPathForFile: () => '',
    subscribeAppActive: (listener: (active: boolean) => void) => { listener(true); return () => {}; },
  },
});
// The shared jsdom worker outlives this file. Keep Electron's bridge local to this fixture.
afterAll(() => {
  if (previousElectronAPI) Object.defineProperty(window, 'electronAPI', previousElectronAPI);
  else Reflect.deleteProperty(window, 'electronAPI');
});
const { AcpChatStore } = await import('@renderer/features/sessions/acp/acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
const { appState } = await import('@renderer/lib/stores/app-state');
const { machineRegistry } = await import('@renderer/lib/machine-routing');
const clients = await import('@renderer/lib/machine-clients');
const { remoteHostsStore } = await import('@renderer/features/remote-hosts/remote-hosts-store');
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
  active.store = null; active.source = null; active.agents = []; active.read.mockReset(); active.knownConnection = true; active.renderComposer = false; active.addAttachment = null;
});

it('opens an own-credential ACP chat without probing sign-in for the cost hint', async () => {
  await checkComposer('claude');
});

it('shows the session host’s Codex subscription when the viewing computer has none', async () => {
  const host = 'remote-codex';
  const invoke = vi.fn(async (channel: string) => channel === 'agents.modelCatalog' ? {
    state: { kind: 'ready', models: [], selected: null, efforts: [], selectedEffort: null, subscriptionGroups: [{
      connectionId: 'native', name: 'Codex', current: true, plan: 'ChatGPT Plus',
      models: [{ id: 'remote-model', name: 'Remote GPT' }],
    }] }, refreshing: false,
  } : []);
  const client = vi.spyOn(clients, 'machineClient').mockImplementation(machine => machine === host
    ? { api: { invoke, eventOn: () => () => {} } } as unknown as ReturnType<typeof clients.machineClient> : null);
  const events = vi.spyOn(clients, 'machineEventOn').mockImplementation(machine => machine === host ? () => {} : null);
  machineRegistry.register(host, ['auth-hint-own', 'auth-hint-project']);
  try {
    await checkComposer('codex', async () => {
      await vi.waitFor(() => expect(Object.values(active.observeComposer.mock.lastCall?.[0].modelOptions ?? {}))
        .toContainEqual(expect.objectContaining({ name: 'Remote GPT', tag: 'ChatGPT Plus' })));
      expect(invoke).toHaveBeenCalledWith('agents.modelCatalog', 'codex', 'acp');
    });
  } finally {
    client.mockRestore();
    events.mockRestore();
    machineRegistry.forgetMachine(host);
  }
});

it('wakes a sleeping cloud computer when you type, not when a saved draft is put back', async () => {
  const host = 'asleep-host';
  const state = vi.spyOn(remoteHostsStore, 'connectionState').mockReturnValue('asleep');
  const wake = vi.spyOn(remoteHostsStore, 'wakeCloudComputer').mockResolvedValue(true);
  machineRegistry.register(host, ['auth-hint-own', 'auth-hint-project']);
  try {
    await checkComposer('claude', async () => {
      await act(async () => store!.setDraftText('saved'));
      const props = active.observeComposer.mock.lastCall![0] as { onInputChange: (text: string) => void };
      await act(async () => props.onInputChange('saved'));
      expect(wake).not.toHaveBeenCalled();
      await act(async () => props.onInputChange('saved!'));
      expect(wake).toHaveBeenCalledExactlyOnceWith(host);
    });
  } finally {
    state.mockRestore();
    wake.mockRestore();
    machineRegistry.forgetMachine(host);
  }
});

async function checkComposer(providerId: string, check?: () => Promise<void>) {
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
      id: providerId, name: providerId, status: 'available', reading: 'installed', command: providerId,
      capabilities: {
        acp: { kind: 'supported', liveSettings: { permission: { channel: 'acp-config-option' } } },
        autoApprove: { kind: 'supported', modes: modeMap }, models: { kind: 'none' }, effort: { kind: 'none' },
        sessions: {}, sessionpage: { acp: { identity: 'addressable', messageTransport: 'router' } },
        auth: { kind: 'none' },
      },
    } as unknown as AgentPayload];
    active.source = { sessions: new Map([[id, {
      status: 'closed', markSeen: async () => {},
      data: { id, providerId, model: providerId === 'codex' ? 'remote-model' : 'opus', permissionMode: 'edit', platformModel: null },
    }]]) };
    active.read.mockResolvedValue({ ok: true, value: { permissionOptions: null } });
    store = new AcpChatStore(id, 'auth-hint-project');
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
    await check?.();
    expect(active.refreshAuth).not.toHaveBeenCalled();
  } finally {
    act(() => root?.unmount()); root = null; composerSlot.remove();
    if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts);
    else Reflect.deleteProperty(document, 'fonts');
    vi.unstubAllGlobals();
  }
}

it.each([
  ['opencode', 'edit', 'Ask for approval'],
  ['opencode', 'read-only', 'Ask for approval'],
  ['opencode', 'full-access', 'Full access'],
  ['kilocode', 'edit', 'Ask for approval'],
])('shows the effective %s tier for %s while metadata is cold, without selecting a native row', async (providerId, permissionMode, label) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  const composerSlot = document.body.appendChild(document.createElement('div'));
  try {
    registerSessionLocaleResources();
    setLocalePreference('en-US');
    const id = `${providerId}-cold-permission`;
    active.renderComposer = true;
    active.source = { sessions: new Map([[id, {
      status: providerId === 'opencode' ? 'idle' : 'closed', markSeen: async () => {},
      data: { id, providerId, model: 'synthetic-model', permissionMode, platformModel: null },
    }]]) };
    active.read.mockResolvedValue({ ok: true, value: { permissionOptions: {
      selected: null, available: providerId === 'kilocode' ? [{ id: 'ask', name: 'Ask' }, { id: 'full-access', name: 'Full' }] : [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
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
    const settings = document.createElement('div');
    const page = { projectId: 'project', sessionId: id, workspaceId: null, settingsHosts: new Map([[id, settings]]) };
    await act(async () => root!.render(
      <LocalizationProvider><QueryClientProvider client={client!}><MessageProvider locale="en-US" translate={translateSessionMessage}>
        <SessionViewContext.Provider value={page}>
          <ComposerForStore store={current} editorApiRef={editorApiRef} composerSlot={composerSlot} modelMenuRequest={0}
            onModelMenuRequest={() => {}} permissionMenuRequest={0} onMembershipLockChange={() => {}} onViewAttachment={() => {}} />
        </SessionViewContext.Provider>
      </MessageProvider></QueryClientProvider></LocalizationProvider>,
    ));
    await vi.waitFor(() => expect(settings.querySelector('[data-slot=composer-permission-mode]')).not.toBeNull());
    expect(composerSlot.querySelector('[data-slot=composer-permission-mode], [data-testid=composer-model-trigger], [data-composer-locked-agent]')).toBeNull();
    expect(settings.textContent).toContain('Agent engine');
    const triggerLabel = settings.querySelector('[data-slot=composer-permission-mode]')!;
    expect(triggerLabel.textContent).toBe(label);
    expect(triggerLabel.getAttribute('title')).toBe(label);
    expect(triggerLabel.closest('button')?.getAttribute('aria-label')).toBe(label);
    expect(triggerLabel.hasAttribute('data-permission-mode-id')).toBe(false);
    expect(active.refreshAuth).not.toHaveBeenCalled();
  } finally {
    act(() => root?.unmount()); root = null; composerSlot.remove();
    if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts);
    else Reflect.deleteProperty(document, 'fonts');
    vi.unstubAllGlobals();
  }
});

it('runs four exact client commands locally without sending, and keeps provider text unchanged', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  const composerSlot = document.body.appendChild(document.createElement('div'));
  const requestModel = vi.fn();
  const navigate = vi.spyOn(appState.navigation, 'navigate').mockImplementation(() => undefined);
  const id = 'typed-local-commands';
  active.observeComposer.mockClear();
  active.panel.mockClear();
  try {
    registerSessionLocaleResources();
    setLocalePreference('en-US');
    active.agents = [{
      id: 'claude', name: 'Claude', status: 'available', reading: 'installed', command: 'claude',
      capabilities: {
        acp: { kind: 'supported', liveSettings: { effort: { channel: 'acp-config-option' } } },
        autoApprove: { kind: 'supported', modes: modeMap }, models: { kind: 'none' },
        effort: { kind: 'selectable', effortOptions: { low: { name: 'Low' }, high: { name: 'High' } } },
        sessions: {}, sessionpage: { acp: { identity: 'addressable', messageTransport: 'router' } },
        auth: { kind: 'none' },
      },
    } as unknown as AgentPayload];
    active.source = { sessions: new Map([[id, {
      status: 'closed', markSeen: async () => {},
      data: { id, providerId: 'claude', model: 'opus', permissionMode: 'edit', platformModel: null },
    }]]) };
    store = new AcpChatStore(id, 'project');
    active.store = store;
    const current = store;
    const deliver = vi.spyOn(current, 'submitPrompt').mockResolvedValue(undefined);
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
          onModelMenuRequest={requestModel} permissionMenuRequest={0} onMembershipLockChange={() => {}} onViewAttachment={() => {}} />
      </MessageProvider></QueryClientProvider></LocalizationProvider>,
    ));
    type Props = React.ComponentProps<typeof import('@gugu/session-ui/react/components').ChatComposer>;
    const props = () => active.observeComposer.mock.calls.at(-1)![0] as Props;
    await act(async () => {
      current.setDraftText(' /model ');
      await props().onSubmit(' /model ');
    });
    expect(requestModel).toHaveBeenCalledOnce();
    expect(current.draftText).toBe('');
    expect(deliver).not.toHaveBeenCalled();

    await act(async () => { await props().onSubmitWhileWorking?.('/effort', 'enter'); });
    expect(requestModel).toHaveBeenCalledTimes(2);
    expect(props().effortMenuOpenRequest).toBe(1);
    expect(deliver).not.toHaveBeenCalled();

    await act(async () => { await props().onSubmit('/mcp'); });
    expect(active.panel).toHaveBeenCalledExactlyOnceWith(id);
    await act(async () => {
      current.setDraftText('/mcp');
      await props().onSubmit('/mcp', 'client-command-menu');
    });
    expect(active.panel).toHaveBeenCalledTimes(2);
    expect(current.draftText).toBe('/mcp');
    await act(async () => { await props().onSubmit('/resume'); });
    expect(openModal).toHaveBeenCalledExactlyOnceWith('restoreImportModal', {});
    expect(navigate).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();

    const result = await props().queryCommands?.('mcp');
    if (!result || Array.isArray(result)) throw new Error('Expected a settled session slash-menu result');
    const { items } = result;
    expect(items.filter(item => item.token === '/mcp')).toMatchObject([{ behavior: 'execute', kind: 'client-command', token: '/mcp' }]);
    props().onCommand?.(items[0]!);
    expect(active.panel).toHaveBeenCalledTimes(2);
    for (const text of ['/model with-args', '/modeling', 'word /mcp']) {
      await act(async () => { await props().onSubmit(text); });
    }
    expect(deliver.mock.calls.map(call => call[0])).toEqual(['/model with-args', '/modeling', 'word /mcp']);
  } finally {
    act(() => root?.unmount());
    root = null;
    navigate.mockRestore();
    composerSlot.remove();
    if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts);
    else Reflect.deleteProperty(document, 'fonts');
    vi.unstubAllGlobals();
  }
});

it('clears the upload warning when the last failed annotation attachment is removed', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const ranges = { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() };
  const methods = Object.entries(ranges).map(([key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(Range.prototype, key);
    Object.defineProperty(Range.prototype, key, { configurable: true, value });
    return [key, descriptor] as const;
  });
  const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  const composerSlot = document.body.appendChild(document.createElement('div'));
  const { sessionAnnotations } = await import('../annotations/session-annotations');
  const { annotationImageId } = await import('../annotations/annotation-images');
  const id = 'failed-annotation-attachment';
  const draft = sessionAnnotations.forSession(id);
  try {
    registerSessionLocaleResources();
    setLocalePreference('en-US');
    active.renderComposer = true;
    active.source = { sessions: new Map([[id, {
      status: 'closed', markSeen: async () => {},
      data: { id, providerId: 'opencode', model: 'synthetic-model', permissionMode: 'edit', platformModel: null },
    }]]) };
    active.read.mockResolvedValue({ ok: true, value: { permissionOptions: null } });
    store = new AcpChatStore(id, 'project');
    active.store = store;
    const current = store;
    runInAction(() => {
      (current as unknown as { _bootstrapped: boolean })._bootstrapped = true;
      current.historyLoading = false;
    });
    const submit = vi.spyOn(current, 'submitPrompt').mockResolvedValue(undefined);
    const annotation = draft.add({
      kind: 'browser', browserId: 'fixture-page', url: 'https://example.invalid', selector: '#target', targetPath: '#target',
      rect: { x: 0, y: 0, width: 1, height: 1 }, viewport: { width: 100, height: 100, scrollX: 0, scrollY: 0 },
      text: 'Evidence', annotation: 'Read this', screenshot: new File(['fixture'], 'fixture.png', { type: 'image/png' }),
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
    expect(draft.canSend).toBe(true);
    // The real upload is rejected before transport: the renderer has no signed-in session.
    await act(async () => {
      expect(await active.addAttachment!({ id: annotationImageId(annotation.id), kind: 'image', name: 'fixture.png' },
        annotation.screenshot)).toBe(false);
    });
    await vi.waitFor(() => expect(composerSlot.querySelector('[data-slot="composer-attachment"][data-state="error"]')?.getAttribute('title'), composerSlot.textContent ?? '').toContain('fixture.png'));
    submit.mockClear();
    await act(async () => draft.send());
    expect(submit).not.toHaveBeenCalled();
    const liveNotice = () => composerSlot.querySelector('[data-slot="composer-attachment-error"]');
    expect(liveNotice()?.textContent).toContain('fixture.png');
    const clear = composerSlot.querySelector<HTMLButtonElement>('[data-composer-annotations] button[title]')!;
    expect(clear).not.toBeNull();
    await act(async () => clear.click());
    expect(composerSlot.querySelector('[data-slot="composer-attachment"][data-state="error"]')).toBeNull();
    expect(liveNotice()).toBeNull();
  } finally {
    act(() => root?.unmount()); root = null; composerSlot.remove(); draft.clear();
    if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts);
    else Reflect.deleteProperty(document, 'fonts');
    for (const [key, descriptor] of methods) {
      if (descriptor) Object.defineProperty(Range.prototype, key, descriptor);
      else Reflect.deleteProperty(Range.prototype, key);
    }
    vi.unstubAllGlobals();
  }
});
