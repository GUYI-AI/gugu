// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Session as RendererSession } from '@supabase/supabase-js';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import { publishRendererSession } from '@/lib/sessionPublication';
import { clearViewState } from '@/lib/viewStateTable';
import { queryClient as replicaQueries } from '@/lib/replica';
import type { Session } from '@shared/core/sessions/sessions';
import type { SearchItem } from '@shared/core/search';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { registerComposerModelCommand } from '@renderer/lib/commands/composer-model-command';
import { openSessionInSessionWhenReady } from '@renderer/features/sessions/open-session-in-session';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import type { SessionPageStore } from '@renderer/features/sessions/stores/session-store';
import { SidebarStore } from '@renderer/features/sidebar/sidebar-store';
import { COMMANDS } from '@shared/commands';
import { getCommandIcon } from './command-icons';
import { CommandPaletteModal } from './command-palette-modal';
import type { FoundItem } from './palette-chats';

type ProjectManager = ConstructorParameters<typeof SidebarStore>[0];
const fixture = vi.hoisted(() => ({
  projects: null as ProjectManager | null,
  sidebar: null as SidebarStore | null,
  results: [] as SearchItem[],
  opened: vi.fn<(kind: string, state: unknown, options: unknown) => void>(),
  openedIn: vi.fn<(id: string) => void>(),
  focusGroup: vi.fn<(id: string) => void>(),
  focusTab: vi.fn<(id: string) => void>(),
  markOpened: vi.fn(),
  search: vi.fn(),
  named: { conversations: [], people: [] } as { conversations: FoundItem[]; people: FoundItem[] },
  inSidebar: new Set<string>(),
}));

// Keep the actual opener, account publication, task registry, Palette, ranking and
// SidebarStore. Only host IPC, ready workspace surfaces and unrelated UI are fixtures.
vi.mock('@renderer/lib/ipc', () => ({
  events: { on: vi.fn(() => () => {}) },
  onMachineEvent: vi.fn(() => () => {}),
  rpc: {
    search: { commandPalette: fixture.search },
    sessions: { markSessionOpened: fixture.markOpened },
  },
}));
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: {
    get projects() { return fixture.projects; },
    get sidebar() { return fixture.sidebar; },
  },
  get sidebarStore() { return fixture.sidebar; },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }));
vi.mock('@renderer/lib/machine-routing', () => ({
  machineRegistry: { machineOf: () => null },
}));
vi.mock('@renderer/lib/machine-clients', () => ({ onEachMachine: () => () => {} }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: { allListedSessions: () => [], cloudScope: () => null },
}));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({
  sessionAgentBindings: { bindingFor: () => undefined },
}));
vi.mock('@renderer/lib/pty/pty-session', () => ({
  PtySession: class { destroy() {} },
}));
vi.mock('@renderer/features/sessions/stores/workspace-view-model', () => ({
  WorkspaceViewModel: class {},
}));
vi.mock('@renderer/features/sessions/stores/open-file-in-file-editor', () => ({
  makeFileLinkHandlers: () => ({}),
}));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }));
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string) => key }),
}));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } });
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: vi.fn() }) }));
vi.mock('@renderer/lib/components/agent-status-indicator', () => ({ AgentStatusIndicator: () => null }));
vi.mock('@renderer/features/global-search/search-session', () => ({ openGlobalSearch: vi.fn() }));
vi.mock('@/lib/guguLinks', () => ({ followLink: vi.fn() }));
vi.mock('./palette-chats', () => ({ useNamedItems: () => fixture.named, useSidebarConversations: () => fixture.inSidebar }));

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const PROJECT = 'recent-project';
const OLD = 'old-task-outside-rpc-ten';
const freshIds = Array.from({ length: 10 }, (_, index) => `fresh-${index}`);
const allIds = [...freshIds, OLD];
let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let pages: Map<string, SessionPageStore>;
let generation: number;
const paneEntries = new Map<string, Map<string, { tabId: string; kind: string; state: object }>>();

function signIn(id: string) {
  // Synthetic identity only: no token, network, real account or profile.
  publishRendererSession('SIGNED_IN', { user: { id } } as RendererSession);
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.localStorage.clear();
  signIn('recent-account-a');
  for (const account of ['recent-account-a', 'recent-account-b']) clearViewState({ conversation: '', panel: 'recent-tasks', account });
  replicaQueries.removeQueries({ queryKey: ['commandPaletteSearch'] });
  fixture.opened.mockClear();
  fixture.openedIn.mockClear();
  fixture.focusGroup.mockClear();
  fixture.focusTab.mockClear();
  paneEntries.clear();
  fixture.markOpened.mockClear();
  fixture.named = { conversations: [], people: [] };
  fixture.inSidebar = new Set();
  fixture.search.mockReset().mockImplementation(async () => fixture.results);
  generation = 0;
  pages = new Map();
  for (const [index, id] of allIds.entries()) {
    const at = id === OLD ? '2020-01-01T00:00:00.000Z' : `2026-11-03T00:00:${String(20 - index).padStart(2, '0')}.000Z`;
    const session = { id, projectId: PROJECT, title: id, runtime: 'acp', providerId: 'codex',
      createdAt: at, lastInteractedAt: at, isPinned: false, agentStatus: null } as Session;
    const manager = sessionRegistry.acquire(id, PROJECT, [session]);
    const entries = new Map([['existing-tab', { tabId: 'existing-tab', kind: 'file', state: {} }]]);
    paneEntries.set(id, entries);
    pages.set(id, {
      id, state: 'provisioned', workspaceId: `workspace-${id}`,
      get data() { return manager.sessions.get(id)!.data; },
      get displayName() { return manager.sessions.get(id)!.data.title; },
      viewModel: { paneLayout: {
        groups: [{ paneId: `pane-${id}`, pane: { tabOrder: ['existing-tab'], entries, setActiveTab: fixture.focusTab } }],
        setActiveGroup: fixture.focusGroup,
        open(kind: string, state: unknown, options: unknown) {
          fixture.openedIn(id);
          return fixture.opened(kind, state, options);
        },
      } },
    } as unknown as SessionPageStore);
  }
  fixture.projects = {
    projects: new Map([[PROJECT, { id: PROJECT, name: 'Tasks', state: 'mounted', createdAt: '2020-01-01T00:00:00.000Z',
      mountedProject: { sessionManager: { sessions: pages, provisionSession: vi.fn(async () => {}) } } }]]),
    mountProject: vi.fn(async () => {}),
  } as unknown as ProjectManager;
  fixture.sidebar = new SidebarStore(fixture.projects);
  fixture.results = freshIds.map(id => ({ kind: 'session', id, projectId: PROJECT, title: id,
    subtitle: '', score: 0, lastInteractedAt: pages.get(id)!.data.lastInteractedAt }));
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  publishChatSummaries([]);
  queryClient.clear();
  host.remove();
  for (const id of allIds) sessionRegistry.release(id);
  publishRendererSession('SIGNED_OUT', null);
  window.localStorage.clear();
});

const sessionRows = () => [...host.querySelectorAll('[data-testid="go-to-row"][data-id^="task:"]')]
  .map(row => row.getAttribute('data-id')!.slice('task:'.length));

async function emptyPalette() {
  await act(async () => {
    root.render(<QueryClientProvider client={queryClient}>
      <CommandPaletteModal {...commandRegistry.palette(document)} key={++generation} onClose={() => {}} onSuccess={() => {}} />
    </QueryClientProvider>);
  });
  // Wait for the real query consumer's ten rows, not elapsed wall-clock time.
  await vi.waitFor(() => expect(sessionRows()).toHaveLength(10));
}

function openOld(onlyIfNoTabs = false) {
  const dispose = openSessionInSessionWhenReady({ projectId: PROJECT, sessionId: OLD, onlyIfNoTabs });
  dispose();
}

function sharedTimes() {
  return allIds.map(id => {
    const data = sessionRegistry.get(id)!.sessions.get(id)!.data;
    return [id, data.lastInteractedAt, data.createdAt];
  });
}

describe('renderer task opening and empty Recent', () => {
  it('recalls an opened local task outside the RPC ten for its account only', async () => {
    expect(fixture.results.map(row => row.id)).not.toContain(OLD);
    expect(sessionRegistry.get(OLD)?.sessions.has(OLD)).toBe(true);
    await emptyPalette();
    expect(sessionRows()).toEqual(freshIds);
    expect(fixture.search).toHaveBeenCalledWith({ query: '' });

    // Restoring an already populated pane must not count as an explicit open.
    openOld(true);
    expect(fixture.opened).not.toHaveBeenCalled();
    await emptyPalette();
    expect(sessionRows()).toEqual(freshIds);

    openOld();
    expect(fixture.opened).toHaveBeenCalledWith('acp-chat', { sessionId: OLD }, { from: null, intent: 'newTab' });
    await emptyPalette();
    expect(sessionRows()).toEqual([OLD, ...freshIds.slice(0, 9)]);
    expect(fixture.results.map(row => row.id)).toEqual(freshIds);

    signIn('recent-account-b');
    await emptyPalette();
    expect(sessionRows()).toEqual(freshIds);
    signIn('recent-account-a');
    await emptyPalette();
    expect(sessionRows()).toEqual([OLD, ...freshIds.slice(0, 9)]);
  });

  it('adds the requested conversation to the host session before committing navigation', () => {
    const hostId = 'fresh-0';
    const onReady = vi.fn();
    const dispose = openSessionInSessionWhenReady({
      projectId: PROJECT, sessionId: OLD, host: { projectId: PROJECT, sessionId: hostId }, onReady,
    });
    try {
      expect(fixture.openedIn).toHaveBeenCalledExactlyOnceWith(hostId);
      expect(fixture.opened).toHaveBeenCalledExactlyOnceWith(
        'acp-chat', { sessionId: OLD, projectId: PROJECT, ownerSessionId: OLD }, { from: null, intent: 'newTab' },
      );
      expect(fixture.opened).toHaveBeenCalledBefore(onReady);
      expect(onReady).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it('focuses the already-open conversation in the host pane without adding a second tab', () => {
    const hostId = 'fresh-0';
    paneEntries.get(hostId)?.set('existing-tab', { tabId: 'existing-tab', kind: 'acp-chat', state: { sessionId: OLD } });
    const onReady = vi.fn();
    const dispose = openSessionInSessionWhenReady({
      projectId: PROJECT, sessionId: OLD, host: { projectId: PROJECT, sessionId: hostId }, onReady,
    });
    try {
      expect(fixture.focusGroup).toHaveBeenCalledExactlyOnceWith(`pane-${hostId}`);
      expect(fixture.focusTab).toHaveBeenCalledExactlyOnceWith('existing-tab');
      expect(fixture.focusTab).toHaveBeenCalledBefore(onReady);
      expect(onReady).toHaveBeenCalledOnce();
      expect(fixture.opened).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('keeps the real sidebar ordering and shared interaction timestamps unchanged', async () => {
    const sidebarIds = () => fixture.sidebar!.placement.entries.filter(row => row.projectId === PROJECT).map(row => row.id);
    expect(sidebarIds()).toEqual(allIds);
    const beforeTimes = sharedTimes();
    openOld();
    expect(fixture.opened).toHaveBeenCalledOnce();
    await emptyPalette();
    expect(sidebarIds()).toEqual(allIds);
    expect(sharedTimes()).toEqual(beforeTimes);
    expect(allIds.map(id => pages.get(id)!.data.lastInteractedAt)).toEqual(beforeTimes.map(row => row[1]));
    expect(fixture.markOpened).not.toHaveBeenCalled();
  });
});

describe('palette search reading', () => {
  async function typed(query: string) {
    await act(async () => {
      root.render(<QueryClientProvider client={queryClient}>
        <CommandPaletteModal {...commandRegistry.palette(document)} key={++generation} initialQuery={query} onClose={() => {}} onSuccess={() => {}} />
      </QueryClientProvider>);
    });
  }

  it('assigns an icon to every visible built-in command', () => {
    for (const command of Object.values(COMMANDS)) {
      if (!command.hideFromPalette) expect(getCommandIcon(command.iconKey), command.id).toBeDefined();
    }
  });

  it('groups by purpose while browsing and keeps matches in rank order when searching', async () => {
    const commands = [
      { id: 'app.settings', label: 'Tea room' },
      { id: 'app.newGroupChat', label: 'Tea' },
      { id: 'app.addContact', label: 'Invite for tea' },
      { id: 'chat.newDirect' }, { id: 'app.goContacts' }, { id: 'app.sessionHistory' },
      { id: 'app.resourceMonitor' }, { id: 'extension:custom', label: 'A custom action' },
    ] as const;
    const show = (query: string) => act(async () => {
      root.render(<CommandPaletteModal key={++generation} doc={document} commands={commands}
        initialQuery={query} onClose={() => {}} onSuccess={() => {}} />);
    });
    const items = () => [...host.querySelectorAll('[cmdk-item]')];
    await show('>');
    expect(items()).toHaveLength(commands.length - 1);
    expect(items().every(item => item.firstElementChild?.matches('svg'))).toBe(true);
    expect(host.querySelector('[data-value="chat.newDirect"]')).toBeNull();
    expect([...host.querySelectorAll('[cmdk-group-heading]')].map(node => node.textContent)).toEqual([
      'keyboard.categoryCreate', 'keyboard.categoryNavigation', 'palette.tasks', 'appSettings.settings', 'keyboard.categoryDiagnostics', 'palette.commands',
    ]);
    await show('>tea');
    expect(items().map(item => item.getAttribute('data-value'))).toEqual(['app.newGroupChat', 'app.settings', 'app.addContact']);
    expect(items()[0]?.getAttribute('aria-selected')).toBe('true');
    const dispatch = vi.spyOn(commandRegistry, 'dispatch').mockReturnValue(true);
    try {
      const input = host.querySelector('input')!;
      await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
      expect(dispatch).not.toHaveBeenCalled();
      await show('>missing-result-1234');
      expect(dispatch).toHaveBeenCalledExactlyOnceWith('app.newGroupChat', undefined, document);
    } finally { dispatch.mockRestore(); }
    expect(items()).toHaveLength(0);
    expect(host.querySelector('[cmdk-empty]')).not.toBeNull();
  });

  it('offers the composer model command without native Map.groupBy or checkVisibility', async () => {
    const groupBy = Object.getOwnPropertyDescriptor(Map, 'groupBy')!;
    const checkVisibility = Object.getOwnPropertyDescriptor(Element.prototype, 'checkVisibility');
    const trigger = document.body.appendChild(document.createElement('button'));
    const unregister = registerComposerModelCommand(trigger, vi.fn());
    Reflect.deleteProperty(Map, 'groupBy');
    Reflect.deleteProperty(Element.prototype, 'checkVisibility');
    try {
      await import('@/lib/engine-polyfills');
      await typed('');
      const input = host.querySelector('input')!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => { setValue.call(input, '>'); input.dispatchEvent(new Event('input', { bubbles: true })); });
      expect(host.querySelector('input')?.value).toBe('>');
      expect(host.querySelector('[role="option"][data-value="session.switchModel"]')).not.toBeNull();
    } finally {
      Object.defineProperty(Map, 'groupBy', groupBy);
      if (checkVisibility) Object.defineProperty(Element.prototype, 'checkVisibility', checkVisibility);
      unregister();
      trigger.remove();
    }
  });

  it('opens with separate three-row topic and group lists, then agents and remaining DMs', async () => {
    const found = (id: string, over: Partial<FoundItem> = {}): FoundItem => ({ id, name: `fresh ${id}`, face: () => null, open: vi.fn(), ...over });
    const groups = Array.from({ length: 22 }, (_, index) => found(`g${index}`));
    const topics = Array.from({ length: 5 }, (_, index) => found(`topic${index}`, { parentId: 'g0' }));
    const excluded = [found('archived', { parentId: 'g0' }), found('hidden', { parentId: 'g0' }), found('unlisted', { parentId: 'quiet' })];
    publishChatSummaries([
      ...groups.map(({ id }) => ({ id, kind: 'group', first_unread: null, calls: 0 })),
      ...[...topics, ...excluded].map(({ id, parentId }) => ({ id, kind: 'topic', source_chat_id: parentId, first_unread: null, calls: 0,
        status: id === 'archived' ? 'archived' as const : 'active' as const, hidden: id === 'hidden' })),
    ]);
    const listed = [...groups, found('dm', { sameAs: 'someone' })];
    fixture.named = { conversations: [...listed, ...topics, ...excluded, found('quiet')], people: [found('lin')] };
    fixture.inSidebar = new Set(listed.map(item => item.id));
    const sections = () => [...host.querySelectorAll('[data-pick-section]')].map(el => [el.getAttribute('data-pick-section'), el.querySelectorAll('[data-testid="go-to-row"]').length]);
    const expand = (id: string) => act(async () => { host.querySelector<HTMLButtonElement>(`[data-pick-more="${id}"]`)!.click(); });
    await emptyPalette();
    expect(sections()).toEqual([['recent-topics', 3], ['recent-groups', 3], ['tasks', 10], ['chats', 1]]);
    expect(host.querySelector('[data-pick-disclosure]')).toBeNull();
    await expand('recent-groups');
    expect(sections()).toEqual([['recent-topics', 3], ['recent-groups', 22], ['tasks', 10], ['chats', 1]]);
    await expand('recent-topics');
    expect(sections()).toEqual([['recent-topics', 5], ['recent-groups', 22], ['tasks', 10], ['chats', 1]]);
    await typed('fresh');
    await vi.waitFor(() => expect(sections()).toEqual([['tasks', 10], ['chats', 20], ['topics', 8], ['contacts', 1], ['search', 1]]));
  });

  it('selects the first topic by default and moves directly from topics to groups by keyboard', async () => {
    const openTopic = vi.fn(), openGroup = vi.fn();
    publishChatSummaries([
      { id: 'group', kind: 'group', first_unread: null, calls: 0 },
      { id: 'topic', kind: 'topic', source_chat_id: 'group', first_unread: null, calls: 0 },
    ]);
    fixture.named.conversations = [
      { id: 'group', name: 'Group', face: () => null, open: openGroup },
      { id: 'topic', name: 'Topic', parentId: 'group', face: () => null, open: openTopic },
    ];
    fixture.inSidebar = new Set(['group']);
    const press = (key: string) => act(async () => {
      host.querySelector('[data-testid="go-to-input"]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    await emptyPalette();
    await press('Enter');
    expect(openTopic).toHaveBeenCalledTimes(1);
    await press('ArrowDown');
    await press('Enter');
    expect(openGroup).toHaveBeenCalledTimes(1);
  });

  it('holds the result rows while the words are being searched, never "no results" first', async () => {
    let answer!: (items: SearchItem[]) => void;
    fixture.search.mockReset().mockImplementation(() => new Promise<SearchItem[]>((resolve) => { answer = resolve; }));
    await typed('fresh-1');
    await vi.waitFor(() => expect(fixture.search).toHaveBeenCalledWith({ query: 'fresh-1' }));
    expect(host.textContent).not.toContain('palette.noResults');
    expect(host.querySelector('[data-testid="go-to-pending"] [data-unknown]')).not.toBeNull();
    await act(async () => answer(fixture.results.slice(1, 2)));
    await vi.waitFor(() => expect(sessionRows()).toEqual(['fresh-1']));
    expect(host.querySelector('[data-testid="go-to-pending"]')).toBeNull();
  });

  it('keeps a completed empty reading while typing instead of inserting unknown task rows', async () => {
    const answers: ((items: SearchItem[]) => void)[] = [];
    fixture.search.mockReset().mockImplementation(() => new Promise<SearchItem[]>((resolve) => { answers.push(resolve); }));
    await typed('w');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    expect(host.querySelector('[data-testid="go-to-pending"] [data-unknown]')).not.toBeNull();
    await act(async () => answers[0]!([]));
    await vi.waitFor(() => expect(host.querySelector('[data-testid="go-to-pending"]')).toBeNull());
    const rows = () => host.querySelector('[data-testid=go-to] [role=listbox]')!.childElementCount;
    const emptyReadingRows = rows();

    const input = host.querySelector('input')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const [index, words] of ['we', 'wee'].entries()) {
      await act(async () => { setValue.call(input, words); input.dispatchEvent(new Event('input', { bubbles: true })); });
      expect(rows()).toBe(emptyReadingRows);
      expect(host.querySelector('[data-testid="go-to-pending"]')).toBeNull();
      expect(host.querySelector('[data-testid=go-to] [role=listbox][data-stale]')).not.toBeNull();
      expect(host.textContent).not.toContain('palette.noResults');
      expect(host.querySelector('[data-testid=go-to] [role=listbox]')!.className).not.toContain('gg-stale');
      expect(host.querySelector('[data-id="search-messages"]')?.closest('.gg-stale')).toBeNull();
      await vi.waitFor(() => expect(answers).toHaveLength(index + 2));
      await act(async () => answers[index + 1]!([]));
      await vi.waitFor(() => expect(host.querySelector('[data-testid=go-to] [role=listbox][data-stale]')).toBeNull());
      expect(rows()).toBe(emptyReadingRows);
    }

  });

  it('says a failed search and reads again on retry, ❌ an empty list', async () => {
    fixture.search.mockReset().mockRejectedValueOnce(new Error('index gone')).mockImplementation(async () => fixture.results.slice(2, 3));
    await typed('fresh-2');
    await vi.waitFor(() => expect(host.querySelector('[role=alert]')).not.toBeNull());
    expect(host.textContent).not.toContain('palette.noResults');
    await act(async () => { (host.querySelector('[role=alert] button') as HTMLButtonElement).click(); });
    await vi.waitFor(() => expect(sessionRows()).toEqual(['fresh-2']));
  });

  it('a search read before whose read again fails says so with a retry, its rows staying', async () => {
    fixture.search.mockReset().mockImplementation(async () => fixture.results.slice(3, 4));
    await typed('fresh-3');
    await vi.waitFor(() => expect(sessionRows()).toEqual(['fresh-3']));
    fixture.search.mockReset().mockRejectedValue(new Error('index gone'));
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 6_000);
    try {
      await typed('fresh-3');
      await vi.waitFor(() => expect(host.querySelector('[role=alert]')).not.toBeNull());
      expect(sessionRows()).toEqual(['fresh-3']);
    } finally { clock.mockRestore(); }
  });

  /**
   * Typing three characters, the result area never goes rows → none → rows (each new key is unknown
   * until its read lands). The previous words' rows stay, dimmed, until the next words' arrive.
   */
  it('typing keeps the previous words\' rows (dimmed) until the next words\' land: never rows → none → rows', async () => {
    const answers: ((items: SearchItem[]) => void)[] = [];
    fixture.search.mockReset().mockImplementation(() => new Promise<SearchItem[]>((resolve) => { answers.push(resolve); }));
    await typed('f');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0]!(fixture.results.slice(0, 3)));
    await vi.waitFor(() => expect(sessionRows()).toHaveLength(3));
    // The typed words are marked in a row's name, as in the search panel's rows (one panel, one Highlighted).
    expect([...host.querySelectorAll('[data-testid="go-to-row"][data-id^="task:"] mark')].map((mark) => mark.textContent.toLowerCase())).toContain('f');

    const counts: number[] = [];
    const watch = new MutationObserver(() => { counts.push(sessionRows().length); });
    watch.observe(host, { subtree: true, childList: true, attributes: true });
    const input = host.querySelector('input')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const [index, words] of ['fr', 'fre', 'fres'].entries()) {
      await act(async () => { setValue.call(input, words); input.dispatchEvent(new Event('input', { bubbles: true })); });
      expect(sessionRows().length).toBeGreaterThan(0);
      expect(host.querySelector('[data-testid=go-to] [role=listbox][data-stale]')).not.toBeNull();
      // Dimmed only by `.gg-stale` (after 150 ms, styles/staleResultsDelay.test.ts): nothing changes at once.
      const retainedGroup = host.querySelector('[data-testid="go-to-row"][data-id^="task:"]')!.closest('.gg-stale')!;
      expect(retainedGroup.className).toContain('gg-stale');
      expect(retainedGroup.className).not.toMatch(/opacity-/);
      expect(host.querySelector('[data-testid=go-to] [role=listbox]')!.className).not.toContain('gg-stale');
      expect(host.querySelector('[data-id="search-messages"]')?.closest('.gg-stale')).toBeNull();
      await vi.waitFor(() => expect(answers).toHaveLength(index + 2));
      await act(async () => answers[index + 1]!(fixture.results.slice(0, 2)));
      await vi.waitFor(() => expect(host.querySelector('[data-testid=go-to] [role=listbox][data-stale]')).toBeNull());
    }
    watch.disconnect();
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.every((count) => count > 0)).toBe(true);
    expect(fixture.search.mock.calls.map(([input]) => input)).toEqual([{ query: 'f' }, { query: 'fr' }, { query: 'fre' }, { query: 'fres' }]);
  });
});
