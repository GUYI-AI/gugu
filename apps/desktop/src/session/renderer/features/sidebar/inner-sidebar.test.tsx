// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { presentAgentStatus } from '@gugu/core/shared/agentStatusPresentation';
import { observable, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { InitialResizeObserver } from '../../../../../../../tests/support/initialResizeObserver';
import { unread } from '../../../../../../../tests/support/testHarness';
import { bindMembers } from '../../../../../../../tests/support/rosterCells';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const running = presentAgentStatus({ reading: { status: 'working', detail: null } });
const waiting = presentAgentStatus({ reading: { status: 'needs_user', detail: 'question' } });
const idle = presentAgentStatus({ reading: { status: 'idle', detail: null } });
type Item = {
  id: string;
  projectId: string;
  parentSessionId?: string | null;
  isPinned: boolean;
  time: number;
  presentation: typeof running | null;
  unseen: boolean;
  title: string;
  /** #2599 the conversation it was created from: where it lives (chat-agents). */
  bornInChatId?: string | null;
};
// A session in the shop's folder (p-shop) was created in the Shop group unless it says otherwise.
const item = (id: string, projectId: string, presentation: Item['presentation'] = idle, time = 0, parentSessionId: string | null = null, bornInChatId: string | null = projectId === 'p-shop' && !parentSessionId ? 'shop-chat' : null): Item => ({
  id,
  projectId,
  parentSessionId,
  bornInChatId,
  isPinned: false,
  time,
  presentation,
  unseen: false,
  title: id,
});

// The column is an observer: what it reads must be observable for a change to redraw it (as in the app).
type Live = {
  currentViewId: string;
  /** The page laid out (NavigationStore.pageViewId): the current view, or what is under a modal one. */
  pageViewId: string | null;
  viewParamsStore: Record<string, unknown>;
  shownMore: Set<string>;
  navigate: (view: string, params: Record<string, unknown>) => void;
  navigateTransient: (view: string, params: Record<string, unknown>) => void;
};
vi.hoisted(() => {
  vi.stubEnv('GUGU_SUPABASE_URL', 'http://127.0.0.1:9');
  vi.stubEnv('GUGU_SUPABASE_ANON_KEY', 'test-anon-key');
});
const state = vi.hoisted(() => ({
  live: null as unknown as Live,
  items: [] as Item[],
  agents: new Map<string, string>(),
  placementReads: 0,
  openChatOnScreen: vi.fn(),
  navigateToGroupRoot: vi.fn(),
  /** Inside `history.step`: the back stack records what moves the window there as the person's own step. */
  inStep: false,
  showGroupOnScreen: vi.fn((..._args: unknown[]) => state.inStep),
  openInfoTab: vi.fn(),
  closeInfoTab: vi.fn(),
  infoShown: false,
  openSessionWhenReady: vi.fn(),
  toggleIdleExpanded: vi.fn(),
  moveSessionUnder: vi.fn(),
  showDropHighlight: vi.fn(),
}));
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${Object.values(params).join(',')}` : key) }),
}));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({
  sessionAgentBindings: { bindingFor: (id: string) => (state.agents.has(id) ? { agentUserId: state.agents.get(id) } : undefined) },
}));
vi.mock('@renderer/features/chats/open-chat', () => ({ openChatOnScreen: (...args: unknown[]) => state.openChatOnScreen(...args) }));
// The group head goes back to the group itself (#2709): whatever was opened from it and parked on its screen goes.
vi.mock('@renderer/app/screen-layout-actions', async (original) => ({ ...(await original<Record<string, unknown>>()), navigateToGroupRoot: (...args: unknown[]) => state.navigateToGroupRoot(...args), showGroupOnScreen: (...args: unknown[]) => state.showGroupOnScreen(...args) }));
vi.mock('@renderer/features/sessions/open-session-in-session', () => ({
  openSessionInSessionWhenReady: (...args: unknown[]) => state.openSessionWhenReady(...args),
}));
vi.mock('@renderer/features/chats/chat-tabs/chat-layouts', () => ({
  openInfoTab: (...args: unknown[]) => state.openInfoTab(...args),
  closeInfoTab: (...args: unknown[]) => state.closeInfoTab(...args),
  infoTabOf: () => (state.infoShown ? { shown: true } : null),
}));
// The sample project's column has its own file (sample-inner-sidebar.test.tsx); here no account shows the sample.
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { get navigation() { return state.live; }, history: { step: (go: () => void) => { state.inStep = true; try { go(); } finally { state.inStep = false; } }, follow: () => {} } },
  sidebarStore: {
    get placement() {
      state.placementReads += 1;
      return { nodeById: new Map(state.items.map((entry) => [entry.id, { item: entry, children: [] }])) };
    },
    remoteSession: () => null,
    expandedSessionIds: new Set<string>(),
    get idleExpandedProjectIds() { return state.live.shownMore; },
    toggleSessionExpanded: vi.fn(),
    expandSessions: vi.fn(),
    toggleIdleExpanded: (key: string) => state.toggleIdleExpanded(key),
    parentOf: (id: string) => state.items.find((entry) => entry.id === id)?.parentSessionId ?? null,
  },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state');
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} };
});
vi.mock('@renderer/lib/drop-highlight', async (original) => ({ ...(await original<object>()), showDropHighlight: (...args: unknown[]) => state.showDropHighlight(...args) }));
vi.mock('@renderer/features/sessions/set-session-parent-flow', () => ({ moveSessionUnder: (...args: unknown[]) => state.moveSessionUnder(...args) }));
vi.mock('./sidebar-session-item', () => ({
  SidebarSessionItem: ({ sessionId, depth, hasChildren, expanded, agentAvatar, joined }: { sessionId: string; depth?: number; hasChildren?: boolean; expanded?: boolean; agentAvatar?: boolean; joined?: { chatId: string; home: { chatId: string; name: string } | null } }) => (
    <div data-session-row={sessionId} data-depth={depth} aria-expanded={hasChildren ? expanded : undefined} data-agent-avatar={agentAvatar === true || undefined} data-stays-in-group={joined ? true : undefined} data-joined-to={joined?.chatId} data-home-group={joined?.home ? `${joined.home.chatId}:${joined.home.name}` : undefined} />
  ),
}));

state.live = observable({
  currentViewId: 'chat',
  pageViewId: 'chat' as string | null,
  viewParamsStore: {} as Record<string, unknown>,
  shownMore: new Set<string>(),
  navigate(view: string, params: Record<string, unknown>) {
    this.currentViewId = view;
    this.pageViewId = view;
    this.viewParamsStore = { [view]: params };
  },
  // The window following the screen: the same arrival (the real one differs only in the back stack).
  navigateTransient(view: string, params: Record<string, unknown>) {
    this.navigate(view, params);
  },
});
// The sessions and their agents are observable too (the sidebar store and the bindings are mobx).
const sessions = observable({ items: [] as Item[], agents: observable.map<string, string>() }, { items: observable.ref });
Object.defineProperty(state, 'items', {
  get: () => sessions.items,
  set: (items: Item[]) => runInAction(() => { sessions.items = items; }),
});
Object.defineProperty(state, 'agents', {
  get: () => sessions.agents,
  set: (agents: Map<string, string>) => runInAction(() => { sessions.agents.replace(agents); }),
});
state.toggleIdleExpanded.mockImplementation((key: string) => runInAction(() => {
  if (state.live.shownMore.has(key)) state.live.shownMore.delete(key);
  else state.live.shownMore.add(key);
}));
const { publishChatSummaries } = await import('@/lib/chatSummariesBridge');
const { readComposerVerb, setComposerVerb } = await import('@/lib/composerVerbBridge');
const { setInnerSidebarTopicsAll, publishInnerSidebarTopicsView, useInnerSidebarPresent } = await import('@/lib/innerSidebarBridge');
// Which chat has every topic expanded, as the bridge holds it (the shell rows read it through useInnerSidebarTopicsAll).
const readInnerSidebarTopicsAll = () => ((window as unknown as Record<string, unknown>).__GUGU_INNER_SIDEBAR_TOPICS_ALL__ as string | undefined) ?? null;
const { installShellSlots, readShellSlots } = await import('@/lib/shellSlots');
const { HomeColumnBody, innerSidebarChat } = await import('./inner-sidebar');
const { ScreenBlockContext } = await import('@renderer/app/screen-block-context');
const { FoldThisColumn } = await import('./inner-sidebar-fold');
const { ScreenHomeColumn, screenColumnRestoreLane, useHomeColumnSwitch } = await import('./home-column');
const { isScreenView } = await import('@renderer/app/screen-views');
const { screenColumnFolded, setScreenColumnFolded } = await import('./inner-sidebar-fold');
const { sidebarFolds } = await import('./sidebar-folds');
const { readPanelToggle } = await import('@/lib/panelToggles');
const { sidebarStore } = await import('@renderer/lib/stores/app-state');
const { clearDraggedScreenContent, setDraggedScreenContent, SCREEN_CONTENT_DRAG_TYPE } = await import('@renderer/lib/drag-screen-content');
const { screenLayout } = await import('@renderer/app/screen-layout');
type ScreenBlockContent = import('@renderer/app/screen-layout').ScreenBlockContent;

let host: HTMLDivElement;
let root: Root;
let unbindRosters = (): void => {};
/** Who sits in these rooms. */
const rosters = (rooms: Record<string, string[]>): void => { unbindRosters(); unbindRosters = bindMembers('me', rooms); };
const sections = () => [...host.querySelectorAll<HTMLElement>('[data-inner-sidebar-section]')].map((section) => section.dataset.innerSidebarSection);
// The rows of 「My agents」 (created here); 「From other groups」 is its own block below them (joinedRows).
const sessionRows = () => [...host.querySelectorAll<HTMLElement>('[data-session-row]')].filter((row) => !row.closest('[data-inner-joined-agents]')).map((row) => row.dataset.sessionRow);
const joinedRows = () => [...host.querySelectorAll<HTMLElement>('[data-inner-joined-agents] [data-session-row]')].map((row) => row.dataset.sessionRow);
const joinedRow = (id: string) => host.querySelector<HTMLElement>(`[data-inner-joined-agents] [data-session-row="${id}"]`)!;
const moreRows = () => [...host.querySelectorAll<HTMLElement>('[data-more-row]')].map((row) => row.textContent);
// The screen's one column, attached to the stable navigation entry.
const FocusedBlock = observer(function FocusedBlock() {
  useHomeColumnSwitch(isScreenView(state.live.pageViewId));
  const id = screenLayout.focusedBlockId;
  return id ? <ScreenHomeColumn>{null}</ScreenHomeColumn> : null;
});
const render = () => act(async () => root.render(<FocusedBlock />));
// Folded = the block's column is away (its slot goes to 0 on the track, its expand button is up).
const folded = () => screenColumnRestoreLane(screenLayout.order[0]);
// The screen's shared fold, as its fold and expand buttons set it.
const foldFocused = (value: boolean) => setScreenColumnFolded(value);
const away = () => screenColumnRestoreLane(screenLayout.order[0]);
const expandButton = () => host.querySelector<HTMLElement>('[data-shell-restore-lane] button');
const agentsCount = () => host.querySelector('[data-inner-sidebar-section="agents"] [data-inner-agents-count]')?.textContent;
const topicsView = (chatId: string, fields: { total: number; calling?: number }) =>
  act(() => publishInnerSidebarTopicsView({ chatId, calling: 0, ...fields }));
let shellColumnPresent = false;
function ShellProbe() {
  shellColumnPresent = useInnerSidebarPresent();
  return null;
}

// jsdom has no Web Animations: a block's column track moving on the spring would call Element.animate. These tests are
// about where each fold lands, so they ask for reduced motion, which the track honours by placing at once.
const reducedMotion = (query: string) => ({
  matches: query.includes('prefers-reduced-motion: reduce'), media: query, onchange: null,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
}) as unknown as MediaQueryList;
beforeEach(() => {
  vi.stubGlobal('matchMedia', reducedMotion);
  vi.stubGlobal('ResizeObserver', InitialResizeObserver);
  installShellSlots();
  runInAction(() => {
    state.live.shownMore.clear();
  });
  state.openChatOnScreen.mockClear();
  state.navigateToGroupRoot.mockClear();
  state.showGroupOnScreen.mockClear();
  state.openInfoTab.mockClear();
  state.closeInfoTab.mockClear();
  state.infoShown = false;
  // #2599 where each lives: `mine-in-group` was created in Planning; `mine-elsewhere` in a DM; `member-only` in a DM too, though
  // it is a member of both groups; the shop sessions and `shop-chat-agent` in the Shop group.
  state.items = [
    item('mine-in-group', 'p-x', running, 0, null, 'group'),
    item('mine-elsewhere', 'p-y', idle, 0, null, 'dm'),
    item('shop-task', 'p-shop', running),
    item('shop-idle', 'p-shop'),
    item('member-only', 'p-y', running, 0, null, 'dm'),
    item('shop-chat-agent', 'p-y', idle, 0, null, 'shop-chat'),
  ];
  state.agents = new Map([['mine-in-group', 'agent-a'], ['mine-elsewhere', 'agent-b'], ['member-only', 'agent-m'], ['shop-chat-agent', 'agent-c']]);
  publishChatSummaries([
    { id: 'group', kind: 'group', name: 'Planning', ...unread(0) },
    { id: 'shop-chat', kind: 'group', name: 'Shop', ...unread(0) },
    { id: 'dm', kind: 'dm', ...unread(0) },
  ]);
  rosters({ 'group': ['agent-a', 'agent-m', 'human', 'someone-elses-agent'], 'shop-chat': ['agent-a', 'agent-m'] });
  topicsView('group', { total: 2 });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  unbindRosters();
  vi.unstubAllGlobals();
  act(() => root.unmount());
  host.remove();
  act(() => setInnerSidebarTopicsAll(null));
  setComposerVerb('group', null);
  sidebarFolds.clear(); // the folds are stored state now: one test's fold must not be the next test's start
  runInAction(() => { for (const content of [...screenLayout.blocks.values(), ...screenLayout.parkedContents]) screenLayout.forgetContent(content); });
});

// Navigation puts what it points at on the screen (screen-layout-actions in the app): the screen's entry is what the column hangs on.
// `fromColumn` = one of the column's rows opened it (sidebar-session-item: inside the screen, which stays the entry's).
const screenContent = (view: string, params: Record<string, unknown>): ScreenBlockContent | undefined => {
  const { chat, session } = params as { chat?: { chatId: string }; session?: { sessionId: string } };
  if (view === 'chat' && chat) return { kind: 'chat', chatId: chat.chatId };
  if (view === 'session' && session) return { kind: 'session', projectId: '', sessionId: session.sessionId };
};
const go = (currentViewId: string, viewParamsStore: Record<string, unknown>, fromColumn = false) =>
  act(() => runInAction(() => {
    const content = screenContent(currentViewId, viewParamsStore);
    if (content && fromColumn) screenLayout.withinEntry(() => screenLayout.show(content));
    else if (content) screenLayout.show(content);
    Object.assign(state.live, { currentViewId, pageViewId: currentViewId, viewParamsStore });
  }));
/** A modal view (the market, an App's page) over the page: the navigation's current view changes, the page under it does not. */
const openModal = (viewId: string) => act(() => runInAction(() => { state.live.currentViewId = viewId; }));
const openChat = (chatId: string) => go('chat', { chat: { chatId } });
const openSession = (sessionId: string, fromColumn = false) => go('session', { session: { sessionId } }, fromColumn);

describe('inner sidebar', () => {
  it('a group: its own head row on top (no spacer above it), then Topics, then Agents with only my agents that live there (#2599: created there, not members) and a plain count', async () => {
    openChat('group');
    await render();
    const column = host.querySelector<HTMLElement>('[data-region="inner-sidebar"]')!;
    expect(column.dataset.innerSidebarKind).toBe('group');
    expect(host.querySelector('[data-inner-head="group"]')?.textContent).toContain('Planning');
    expect(column.querySelector('[data-sidebar-space]'), 'the head row is the column’s top band (proposal v1)').toBeNull();
    expect(sections()).toEqual(['topics', 'agents']);
    // Only my agents are listed in a group too, but the title reads 「智能体」 (owner 11-12).
    expect(host.querySelector('[data-inner-sidebar-section="agents"]')?.textContent).toContain('sidebar.agents');
    expect(sessionRows()).toEqual(['mine-in-group']);
    expect(agentsCount(), 'v16: no count beside Agents').toBeUndefined();
    expect(readShellSlots()!.getSlots().has('inner-topics:group#screen'), 'one topics slot per column').toBe(true);
  });

  it('another group: Topics above Agents (v16) — the agents created in it; members living elsewhere are not listed (#2599)', async () => {
    openChat('shop-chat');
    await render();
    expect(sections()).toEqual(['topics', 'agents']);
    expect(host.textContent).toContain('sidebar.agents');
    expect(sessionRows()).toEqual(['shop-chat-agent', 'shop-idle', 'shop-task']);
  });

  it('「From other groups」: my agents created elsewhere and pulled into this group, in their own block under My agents; not anyone else\'s, not mine that are not members (owner 12-05)', async () => {
    openChat('group');
    await render();
    // member-only was created in a DM and is a member of Planning; mine-elsewhere (agent-b) is not a member; someone-elses-agent is not mine.
    expect(sessionRows()).toEqual(['mine-in-group']);
    expect(joinedRows()).toEqual(['member-only']);
    expect(host.querySelector('[data-inner-joined-agents]')?.textContent).toContain('sidebar.joinedAgents');
    expect(host.querySelector('[data-inner-joined-agents] [data-session-row]')?.getAttribute('data-stays-in-group'), 'its row opens inside this group').toBe('true');
    expect(host.querySelector('[data-session-row="mine-in-group"]')?.getAttribute('data-stays-in-group'), 'the rows created here open as before').toBeNull();
    openChat('shop-chat');
    await render();
    // An agent created in Planning and pulled into Shop is joined in Shop.
    expect(joinedRows().sort()).toEqual(['member-only', 'mine-in-group']);
    // Each row knows the group it is in here and the group it lives in: Planning for mine-in-group; none for member-only
    // (created in a DM, not a group).
    const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-inner-joined-agents] [data-session-row="${id}"]`)!;
    expect(rowOf('mine-in-group').dataset.joinedTo).toBe('shop-chat');
    expect(rowOf('mine-in-group').dataset.homeGroup).toBe('group:Planning');
    expect(rowOf('member-only').dataset.homeGroup).toBeUndefined();
  });

  it('「From other groups」 lists the joined agent alone, not its sub-sessions: they were not added to this group (owner 12-06)', async () => {
    state.items = [...state.items, item('member-only-child', 'p-y', running, 0, 'member-only'), item('member-only-grandchild', 'p-y', idle, 0, 'member-only-child')];
    state.agents = new Map([...state.agents, ['member-only-child', 'agent-m-child'], ['member-only-grandchild', 'agent-m-grandchild']]);
    sidebarStore.expandedSessionIds.add('member-only'); // even with the joined row expanded
    openChat('group');
    await render();
    expect(joinedRows()).toEqual(['member-only']);
    sidebarStore.expandedSessionIds.delete('member-only');
  });

  const memberOnlyChildJoined = () => {
    // member-only's sub-agent was pulled into Planning as well.
    state.items = [...state.items, item('member-only-child', 'p-y', idle, 0, 'member-only')];
    state.agents = new Map([...state.agents, ['member-only-child', 'agent-m-child']]);
    rosters({ 'group': ['agent-a', 'agent-m', 'agent-m-child', 'human'], 'shop-chat': ['agent-a', 'agent-m'] });
  };

  it('「From other groups」 keeps the hierarchy: a sub-agent pulled into this group hangs under its parent that is a member too, folded like My agents (shuxue 12-19)', async () => {
    memberOnlyChildJoined();
    openChat('group');
    await render();
    expect(sessionRows()).toEqual(['mine-in-group']);
    expect(joinedRows(), 'folded: only the parent').toEqual(['member-only']);
    expect(joinedRow('member-only').getAttribute('aria-expanded')).toBe('false');
  });

  it('「From other groups」 opens a parent with the same expanded state as My agents (sidebarStore.expandedSessionIds)', async () => {
    memberOnlyChildJoined();
    sidebarStore.expandedSessionIds.add('member-only');
    openChat('group');
    await render();
    expect(joinedRows()).toEqual(['member-only', 'member-only-child']);
    expect(joinedRow('member-only').getAttribute('aria-expanded')).toBe('true');
    expect(joinedRow('member-only').dataset.depth).toBe('0');
    expect(joinedRow('member-only-child').dataset.depth).toBe('1');
    sidebarStore.expandedSessionIds.delete('member-only');
  });

  it('「From other groups」 opens the parents of the session open in the main area once, as My agents does (#2630)', async () => {
    memberOnlyChildJoined();
    openChat('group');
    await render();
    openSession('member-only-child', true);
    await render();
    expect(sidebarStore.expandSessions).toHaveBeenCalledWith(['member-only']);
    vi.mocked(sidebarStore.expandSessions).mockClear();
  });

  it('「From other groups」 hangs a grandchild under its nearest ancestor that is a member when the generation between is not', async () => {
    state.items = [...state.items, item('member-only-child', 'p-y', running, 0, 'member-only'), item('member-only-grandchild', 'p-y', idle, 0, 'member-only-child')];
    state.agents = new Map([...state.agents, ['member-only-child', 'agent-m-child'], ['member-only-grandchild', 'agent-m-grandchild']]);
    rosters({ 'group': ['agent-a', 'agent-m', 'agent-m-grandchild', 'human'], 'shop-chat': ['agent-a', 'agent-m'] });
    sidebarStore.expandedSessionIds.add('member-only');
    openChat('group');
    await render();
    expect(joinedRows(), 'the child is not a member: not listed').toEqual(['member-only', 'member-only-grandchild']);
    expect(joinedRow('member-only-grandchild').dataset.depth).toBe('1');
    sidebarStore.expandedSessionIds.delete('member-only');
  });

  it('「From other groups」 lists a sub-agent whose parent is not a member on its own row', async () => {
    // mine-elsewhere (agent-b, created in a DM) is not a member; its sub-agent was pulled into Planning.
    state.items = [...state.items, item('elsewhere-child', 'p-y', running, 0, 'mine-elsewhere')];
    state.agents = new Map([...state.agents, ['elsewhere-child', 'agent-e-child']]);
    rosters({ 'group': ['agent-a', 'agent-m', 'agent-e-child', 'human'], 'shop-chat': ['agent-a', 'agent-m'] });
    openChat('group');
    await render();
    expect(joinedRows().sort()).toEqual(['elsewhere-child', 'member-only']);
    expect(joinedRow('elsewhere-child').dataset.depth).toBe('0');
  });

  it('the 「From other groups」 sub-title sits below 「My agents」 in the hierarchy: same left edge, not the section-title type (owner 12-07)', async () => {
    openChat('group');
    await render();
    // jsdom lays nothing out, so the check is which of the column's rules select each title row.
    const css = readFileSync(join(process.cwd(), 'apps/desktop/src/session/renderer/features/sidebar/inner-sidebar-head.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const selectorOf = (declaration: string) => css.split('}').find((rule) => rule.includes(declaration))!.split('{')[0].trim();
    const mine = host.querySelector('[data-inner-sidebar-section="agents"] > :first-child')!;
    const joined = host.querySelector('[data-inner-joined-agents] > :first-child')!;
    for (const declaration of ['padding: 4px 11px 6px 42px', 'font-size: var(--font-body); font-weight: 400']) {
      expect(mine.matches(selectorOf(declaration)), `My agents title: ${declaration}`).toBe(true);
      expect(joined.matches(selectorOf(declaration)), `From other groups sub-title: ${declaration}`).toBe(false);
    }
    expect(joined.matches(selectorOf('padding: 10px 12px 0 42px')), 'From other groups sub-title: same 42px left edge').toBe(true);
  });

  it('no 「From other groups」 block when none of my agents was pulled in', async () => {
    state.agents = new Map([['mine-in-group', 'agent-a'], ['mine-elsewhere', 'agent-b']]);
    openChat('group');
    await render();
    expect(host.querySelector('[data-inner-joined-agents]')).toBeNull();
  });

  it('lists an Agent in its birth group when it works in another group’s folder', async () => {
    state.items = [...state.items, item('borrowed-folder', 'p-shop', idle, 0, null, 'group')];
    openChat('group');
    await render();
    expect(sessionRows()).toContain('borrowed-folder');
    openChat('shop-chat');
    await render();
    expect(sessionRows()).not.toContain('borrowed-folder');
  });

  it('#3367 a sub-session dragged onto the Agents header goes back to the top level; a top-level one is not taken', async () => {
    state.items = [...state.items, item('shop-sub', 'p-shop', idle, 0, 'shop-task')];
    openChat('shop-chat');
    await render();
    const header = host.querySelector<HTMLElement>('[data-inner-sidebar-section="agents"] > div')!;
    const drag = (type: 'dragover' | 'drop', sessionId: string) => {
      const dataTransfer = { types: [SCREEN_CONTENT_DRAG_TYPE], dropEffect: 'none', effectAllowed: 'copyMove', setData: () => undefined, setDragImage: () => undefined, getData: () => '' } as unknown as DataTransfer;
      setDraggedScreenContent(dataTransfer, { kind: 'session', projectId: 'p-shop', sessionId, title: sessionId });
      const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer });
      act(() => { header.dispatchEvent(event); });
      clearDraggedScreenContent();
      return event.defaultPrevented;
    };
    state.showDropHighlight.mockClear();
    expect(drag('dragover', 'shop-task'), 'already at the top level: no drop target').toBe(false);
    expect(state.showDropHighlight).not.toHaveBeenCalled();
    expect(drag('dragover', 'shop-sub')).toBe(true);
    expect(state.showDropHighlight, 'the shared drop highlight moves onto the header').toHaveBeenCalledTimes(1);
    expect(drag('drop', 'shop-sub')).toBe(true);
    expect(state.moveSessionUnder).toHaveBeenCalledWith({ kind: 'session', projectId: 'p-shop', sessionId: 'shop-sub', title: 'shop-sub' }, null, 'shop-task');
  });

  it("agent rows lead with the agent's own avatar: every row asks the session row for it (mock v33)", async () => {
    openChat('shop-chat');
    await render();
    // Both blocks: the three created in Shop and the two pulled in from other groups.
    const rows = [...host.querySelectorAll<HTMLElement>('[data-session-row]')];
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.dataset.agentAvatar === 'true')).toBe(true);
  });

  it('opens the group root and keeps group creation separate; no ⋯ on the head', async () => {
    publishChatSummaries([{ id: 'group', kind: 'group', name: 'Planning', ...unread(5) }, { id: 'shop-chat', kind: 'group', name: 'Shop', ...unread(0) }]);
    rosters({ 'group': ['agent-a'], 'shop-chat': ['agent-a'] });
    openChat('group');
    await render();
    const head = () => host.querySelector<HTMLElement>('[data-inner-head="group"] [data-slot="button"]')!;
    expect(head().getAttribute('aria-current')).toBe('page');
    expect(head().dataset.active).toBeUndefined();
    openSession('mine-in-group', true);
    await render();
    expect(head().getAttribute('aria-current')).toBeNull();
    // From one of its agents: back to the main chat, and only that (owner 11-14: the title is the way home, not the info).
    await act(async () => head().click());
    expect(state.navigateToGroupRoot).toHaveBeenCalledWith('group', false, undefined);
    // With the info shown, the same click still only shows the chat.
    openChat('group');
    state.infoShown = true;
    await render();
    await act(async () => head().click());
    expect(state.navigateToGroupRoot).toHaveBeenCalledTimes(2);
    expect(state.openInfoTab).not.toHaveBeenCalled();
    expect(state.closeInfoTab).not.toHaveBeenCalled();
    state.infoShown = false;
    // v16: the head block is avatar, name and create only; no ⋯ (the group's items live on its details page).
    expect(host.querySelector('[data-inner-head="group"] [data-testid="inner-head-more"]')).toBeNull();
    const trailing = host.querySelector<HTMLElement>('[data-inner-head="group"] [data-inner-head-fold]')!.parentElement!;
    expect(trailing.children).toHaveLength(1);
    const create = host.querySelector<HTMLElement>('[data-inner-head="group"] [data-inner-head-create]')!;
    expect(create, 'the group head has a direct creation entry').not.toBeNull();
    expect(create.parentElement).toBe(head().parentElement);
    await act(async () => create.click());
    expect(readComposerVerb('group')).toBe('task');
    // Creating shows the group without going back to its timeline (that would leave the creation it just opened).
    expect(state.navigateToGroupRoot).toHaveBeenCalledTimes(2);
    expect(state.showGroupOnScreen).toHaveBeenLastCalledWith('group', false, undefined);
    expect(state.showGroupOnScreen, 'a step of its own: Back returns to where the person pressed it').toHaveLastReturnedWith(true);

    openChat('shop-chat');
    await render();
    await act(async () => host.querySelector<HTMLElement>('[data-inner-head="shop-chat"] [data-inner-head-create]')!.click());
    expect(readComposerVerb('shop-chat')).toBe('task');
    expect(state.showGroupOnScreen).toHaveBeenLastCalledWith('shop-chat', false, undefined);
  });

  it('the head row carries the main chat\'s own mark: its calls as a red count, else a grey dot for its news; topics never add to it (shuxue 12-19)', async () => {
    const mark = () => host.querySelector<HTMLElement>('[data-inner-head="group"] .gg-avatar-unread-mark');
    // Opened on a topic: the main chat is not on screen, so its 3 calls are only reachable from the head row.
    publishChatSummaries([
      { id: 'group', kind: 'group', name: 'Planning', ...unread(3) },
      { id: 'topic', kind: 'topic', source_chat_id: 'group', name: 'Notes', ...unread(2) },
      { id: 'quiet-topic', kind: 'topic', source_chat_id: 'group', name: 'Muted', ...unread(4), hidden: true },
      { id: 'other-topic', kind: 'topic', source_chat_id: 'shop-chat', name: 'Elsewhere', ...unread(7) },
    ]);
    openChat('topic');
    openChat('group');
    await render();
    // The main chat's own calls only: the topic's 2 are on the topic row (the group's chat-list line is the one that adds them up).
    expect(mark()?.textContent).toBe('3');
    // News that does not call me in the main chat: the list row's grey dot.
    act(() => publishChatSummaries([{ id: 'group', kind: 'group', name: 'Planning', ...unread(2, 0) }]));
    expect(mark()?.dataset.shape).toBe('dot');
    // Calls only in topics, the main chat read: nothing on the head (the topic rows carry them).
    act(() => publishChatSummaries([{ id: 'group', kind: 'group', name: 'Planning', ...unread(0) }, { id: 'topic', kind: 'topic', source_chat_id: 'group', name: 'Notes', ...unread(2) }]));
    expect(mark()).toBeNull();
    // News only in a topic, not calling me: nothing on the head either.
    act(() => publishChatSummaries([{ id: 'group', kind: 'group', name: 'Planning', ...unread(0) }, { id: 'topic', kind: 'topic', source_chat_id: 'group', name: 'Notes', ...unread(1, 0) }]));
    expect(mark()).toBeNull();
  });

  it('keeps group navigation and Agent creation inside the standalone window', async () => {
    openChat('shop-chat');
    const mainBlock = screenLayout.focusedBlockId;
    await act(async () => root.render(
      <ScreenBlockContext.Provider value={{ blockId: null, focused: true, multi: false, windowId: 'w1' }}>
        <FoldThisColumn.Provider value={() => {}}>
          <HomeColumnBody home={{ kind: 'group', chatId: 'group' }} active={false} place="window:w1" />
        </FoldThisColumn.Provider>
      </ScreenBlockContext.Provider>,
    ));
    const head = host.querySelector<HTMLElement>('[data-inner-head="group"] [data-inner-head-open]')!;
    await act(async () => head.click());
    expect(state.navigateToGroupRoot).toHaveBeenCalledWith('group', false, 'w1');
    await act(async () => host.querySelector<HTMLElement>('[data-inner-head="group"] [data-inner-head-create]')!.click());
    expect(readComposerVerb('group')).toBe('task');
    expect(state.showGroupOnScreen).toHaveBeenCalledWith('group', false, 'w1');
    expect(screenLayout.focusedBlockId).toBe(mainBlock);
    expect(state.live.viewParamsStore).toEqual({ chat: { chatId: 'shop-chat' } });
    expect(readShellSlots()!.getSlots().has('inner-topics:group#window:w1')).toBe(true);
  });

  it.each(['metaKey', 'ctrlKey'])('opens the parent beside a topic when its name is clicked with %s', async modifier => {
    publishChatSummaries([{ id: 'group', kind: 'group', name: 'Planning', ...unread(0) }, { id: 'topic', kind: 'topic', source_chat_id: 'group', name: 'Notes', ...unread(0) }]);
    openChat('topic');
    await render();
    const head = host.querySelector<HTMLElement>('[data-inner-head="group"] [data-inner-head-open]')!;
    await act(async () => { head.dispatchEvent(new MouseEvent('click', { bubbles: true, [modifier]: true })); });
    expect(state.navigateToGroupRoot).toHaveBeenCalledWith('group', true, undefined);
  });

  it('the search icon (no 「All N topics」 row under them) expands the topics in place and hides what sits below; the main area stays; ‹ Back brings it back', async () => {
    topicsView('group', { total: 9 });
    openChat('group');
    await render();
    const drill = () => host.querySelector<HTMLElement>('[data-inner-topics-drill]')!;
    expect(drill().dataset.innerTopicsDrill).toBe('all');
    expect(moreRows()).toEqual([]);
    const navigations = state.navigateToGroupRoot.mock.calls.length;
    await act(async () => drill().click());
    expect(state.navigateToGroupRoot, 'the main area keeps the current conversation').toHaveBeenCalledTimes(navigations);
    expect(readInnerSidebarTopicsAll()).toBe('group');
    expect(sections()).toEqual(['topics']);
    expect(drill().dataset.innerTopicsDrill).toBe('back');
    await act(async () => drill().click());
    expect(readInnerSidebarTopicsAll()).toBeNull();
    expect(sections()).toEqual(['topics', 'agents']);

    // The head row goes back to the group itself, back to level one.
    await act(async () => drill().click());
    await act(async () => host.querySelector<HTMLElement>('[data-inner-head="group"] [data-slot="button"]')!.click());
    expect(readInnerSidebarTopicsAll()).toBeNull();
  });

  it('the search icon shows even with no joined topic: level two also lists the group\'s topics I have not joined', async () => {
    topicsView('group', { total: 0 });
    openChat('group');
    await render();
    expect(host.querySelector<HTMLElement>('[data-inner-topics-drill]')!.dataset.innerTopicsDrill).toBe('all');
  });

  it('one flat list, no 「needs you」 / 「running」 headers, most recent first; needs you past 10 still shows; one 「Show more」 opens to Collapse', async () => {
    state.items = [
      ...Array.from({ length: 5 }, (_, index) => item(`idle-${index}`, 'p-shop', idle, 100 - index)),
      ...Array.from({ length: 7 }, (_, index) => item(`run-${index}`, 'p-shop', running, 90 - index)),
      item('asks', 'p-shop', waiting, 0),
    ];
    openChat('shop-chat');
    await render();
    expect(host.querySelector('[data-agent-group]'), 'no group headers').toBeNull();
    expect(sessionRows()).toEqual([...Array.from({ length: 5 }, (_, index) => `idle-${index}`), ...Array.from({ length: 5 }, (_, index) => `run-${index}`), 'asks']);
    expect(moreRows()).toEqual(['sidebar.showMore:2']);
    await act(async () => host.querySelector<HTMLElement>('[data-more-row="chat:shop-chat"]')!.click());
    expect(sessionRows()).toHaveLength(13);
    expect(moreRows()).toEqual(['sidebar.showLess']);
  });

  it('#2630 the session open in the main area never folds away; an open fork expands its parent once', async () => {
    state.items = [
      ...Array.from({ length: 12 }, (_, index) => item(`idle-${index}`, 'p-shop', idle, 100 - index)),
      item('parent', 'p-shop', idle, 0),
      item('fork', 'p-shop', idle, 0, 'parent'),
    ];
    openChat('shop-chat');
    await render();
    expect(sessionRows()).toEqual(Array.from({ length: 10 }, (_, index) => `idle-${index}`));
    expect(moreRows()).toEqual(['sidebar.showMore:3']);

    openSession('idle-11', true);
    await render();
    expect(sessionRows()).toEqual([...Array.from({ length: 10 }, (_, index) => `idle-${index}`), 'idle-11']);
    expect(moreRows()).toEqual(['sidebar.showMore:2']);
    expect(sidebarStore.expandSessions).not.toHaveBeenCalled();

    openSession('fork', true);
    await render();
    expect(sessionRows()).toContain('parent');
    expect(moreRows()).toEqual(['sidebar.showMore:2']);
    expect(sidebarStore.expandSessions).toHaveBeenCalledWith(['parent']);
  });

  it('a collapsed Agents keeps its count and shows how many need me next to the title', async () => {
    state.items = [item('mine-in-group', 'p-x', waiting, 0, null, 'group'), item('also-mine', 'p-x', running, 0, null, 'group')];
    state.agents = new Map([['mine-in-group', 'agent-a'], ['also-mine', 'agent-a']]);
    openChat('group');
    await render();
    const agents = () => host.querySelector<HTMLElement>('[data-inner-sidebar-section="agents"]')!;
    await act(async () => agents().querySelector<HTMLElement>('button[aria-label="sidebar.collapseAgents"]')!.click());
    expect(sessionRows()).toEqual([]);
    expect(agents().querySelector('[aria-label="sidebar.unreadCount:1"]')?.textContent).toBe('1');
  });

  it('no find box in the column, however much is in it (the top search takes over)', async () => {
    topicsView('group', { total: 40 });
    openChat('group');
    await render();
    expect(host.querySelector('[data-region="inner-sidebar"] input')).toBeNull();
  });

  it('folds from its head row, and the block keeps it for the next home it shows, until expanded from the restore lane', async () => {
    openChat('group');
    await render();
    expect(away()).toBe(false);
    expect(expandButton()).toBeNull();
    const fold = host.querySelector<HTMLElement>('[data-inner-head="group"] [data-inner-head-fold]')!;
    expect(fold.getAttribute('aria-label')).toBe('sidebar.collapseInner');
    // The fold button sits at the row's far end.
    expect([...fold.parentElement!.children].at(-1)).toBe(fold);

    await act(async () => fold.click());
    expect(folded(), 'folded: its slot closes, the content is the card alone').toBe(true);
    expect(screenColumnFolded()).toBe(true);
    // Still the group's block: the list keeps the group lit.
    expect(innerSidebarChat.get()).toEqual({ kind: 'group', chatId: 'group' });
    // The block's leftmost strip leaves the expand button its lane.
    expect(away()).toBe(true);
    const expand = expandButton()!;
    expect(expand.getAttribute('aria-label')).toBe('sidebar.expandInner');
    expect(expand.textContent, 'no number on it').toBe('');

    // Kept by the block: the group it shows next is folded too.
    openChat('shop-chat');
    await render();
    expect(host.querySelector('[data-inner-sidebar-chat="shop-chat"]'), 'mounted, its slot closed').not.toBeNull();
    expect(folded()).toBe(true);
    expect(expandButton()).not.toBeNull();
    // Nothing to fold over (a direct message): no expand button, no lane.
    openChat('dm');
    await render();
    expect(away()).toBe(false);
    expect(expandButton()).toBeNull();

    openChat('group');
    await render();
    expect(readPanelToggle('column:inner')).toMatchObject({ open: false, label: 'sidebar.expandInner' });
    await act(async () => expandButton()!.click());
    expect(folded()).toBe(false);
    expect(expandButton()).toBeNull();
  });

  it('a modal view over the group (the market) keeps the column: it does not change the page behind it', async () => {
    openChat('group');
    await render();
    expect(host.querySelector('[data-inner-sidebar-chat="group"]')).not.toBeNull();
    openModal('apps');
    await render();
    expect(host.querySelector('[data-inner-sidebar-chat="group"]')).not.toBeNull();
    expect(innerSidebarChat.get()).toEqual({ kind: 'group', chatId: 'group' });
  });

  it('opening one of its agents keeps the column; a direct message or another session closes it', async () => {
    const shell = createRoot(document.createElement('div'));
    await act(async () => shell.render(<ShellProbe />));
    openChat('group');
    await render();
    expect(shellColumnPresent).toBe(true);
    openSession('mine-in-group', true);
    await render();
    expect(host.querySelector('[data-inner-sidebar-chat="group"]')).not.toBeNull();
    // The list keeps the group's row selected while one of its agents is open.
    expect(innerSidebarChat.get()).toEqual({ kind: 'group', chatId: 'group' });
    openSession('mine-elsewhere');
    await render();
    expect(host.querySelector('[data-region="inner-sidebar"]')).toBeNull();
    expect(innerSidebarChat.get()).toBeNull();
    // Still there for the window: a click on any group block moves it onto that group.
    expect(shellColumnPresent).toBe(true);
    openChat('dm');
    await render();
    expect(host.querySelector('[data-region="inner-sidebar"]')).toBeNull();
    act(() => shell.unmount());
  });

  it('opens a group-born agent in its own group when it works in another group’s folder', async () => {
    state.items = state.items.map((entry) => entry.id === 'mine-in-group' ? { ...entry, projectId: 'p-shop' } : entry);
    openSession('mine-in-group');
    await render();
    expect(host.querySelector('[data-inner-sidebar-chat="group"]')).not.toBeNull();
    expect(innerSidebarChat.get()).toEqual({ kind: 'group', chatId: 'group' });
  });

  it('back to a group after another group: its agent screen comes back with the group, lit and with its fold button; contacts in between change nothing', async () => {
    const shop = { kind: 'group', chatId: 'shop-chat' };
    const foldButton = expandButton;
    // In the group, one of its agents opened from the column, the column folded.
    openChat('shop-chat');
    await render();
    openSession('shop-task', true);
    act(() => foldFocused(true));
    await render();
    expect(innerSidebarChat.get()).toEqual(shop);
    expect(foldButton()).not.toBeNull();
    // Contacts and back (the screen stays as it was): unchanged.
    go('contacts', {});
    await render();
    openSession('shop-task');
    await render();
    expect(innerSidebarChat.get()).toEqual(shop);
    expect(foldButton()).not.toBeNull();
    // Another group, then this one again: its agent screen comes back (#2709) …
    openChat('group');
    await render();
    openChat('shop-chat');
    expect(screenLayout.focusedSession?.sessionId, 'the agent screen parked under the group comes back').toBe('shop-task');
    openSession('shop-task');
    await render();
    // … and with it the group: its row stays lit, the fold button is there, the column unfolds onto it.
    expect(innerSidebarChat.get()).toEqual(shop);
    expect(foldButton()).not.toBeNull();
    act(() => foldFocused(false));
    await render();
    expect(host.querySelector('[data-inner-sidebar-chat="shop-chat"]')).not.toBeNull();
  });
});

describe('one screen owns one conversation list', () => {
  const TOPICS = [{ id: 'group', kind: 'group', name: 'Planning', first_unread: null, calls: 0 }, { id: 'topic', kind: 'topic', source_chat_id: 'group', name: 'Notes', first_unread: null, calls: 0 }, { id: 'topic-2', kind: 'topic', source_chat_id: 'group', name: 'Ideas', first_unread: null, calls: 0 }] as const;

  it('splitting messages into two or three blocks keeps one mounted list outside every block', async () => {
    publishChatSummaries([...TOPICS]);
    openChat('group');
    await render();
    const column = host.querySelector('[data-region="inner-sidebar"]');
    const first = screenLayout.order[0];
    for (const chatId of ['topic', 'topic-2']) {
      act(() => screenLayout.showBeside({ kind: 'chat', chatId }));
      await render();
      expect(host.querySelectorAll('[data-region="inner-sidebar"]')).toHaveLength(1);
      expect(host.querySelector('[data-region="inner-sidebar"]')).toBe(column);
      expect(innerSidebarChat.get()?.chatId).toBe('group');
      act(() => screenLayout.focus(first));
      await render();
      expect(host.querySelector('[data-region="inner-sidebar"]')).toBe(column);
    }
    await act(async () => host.querySelector<HTMLElement>('[data-inner-head-fold]')!.click());
    expect(host.querySelectorAll('[data-shell-restore-lane]')).toHaveLength(1);
    expect(screenColumnRestoreLane(first)).toBe(true);
    for (const id of screenLayout.order.slice(1)) expect(screenColumnRestoreLane(id)).toBe(false);
    await act(async () => expandButton()!.click());
    expect(screenColumnFolded()).toBe(false);
  });

  it('closing the group message block preserves the screen entry and its list beside the remaining topic', async () => {
    publishChatSummaries([...TOPICS]);
    openChat('group');
    await render();
    const first = screenLayout.order[0];
    act(() => screenLayout.showBeside({ kind: 'chat', chatId: 'topic' }));
    await render();
    const column = host.querySelector('[data-region="inner-sidebar"]');
    act(() => screenLayout.close(first));
    await render();
    expect(screenLayout.entry).toBe('chat:group');
    expect(host.querySelector('[data-region="inner-sidebar"]')).toBe(column);
    expect(innerSidebarChat.get()?.chatId).toBe('group');
  });

  it('a standalone group agent uses the same group boundary as its visible column', async () => {
    const { showBesideOnScreen } = await import('@renderer/app/screen-layout-actions');
    openSession('mine-in-group');
    await render();
    expect(innerSidebarChat.get()?.chatId).toBe('group');
    act(() => showBesideOnScreen({ kind: 'chat', chatId: 'shop-chat' }));
    await render();
    expect(screenLayout.order).toHaveLength(1);
    expect(innerSidebarChat.get()?.chatId).toBe('shop-chat');
  });

  it('opening a topic and the View menu use the same persisted screen fold', async () => {
    publishChatSummaries([...TOPICS]);
    openChat('group');
    await render();
    await act(async () => readPanelToggle('column:inner')!.toggle());
    expect(screenColumnFolded()).toBe(true);
    openChat('topic');
    await render();
    expect(screenColumnFolded()).toBe(true);
    expect([...sidebarFolds].filter((fold) => fold.startsWith('block:'))).toEqual([]);
    await act(async () => readPanelToggle('column:inner')!.toggle());
    expect(screenColumnFolded()).toBe(false);
    expect(readPanelToggle('column:inner')).toMatchObject({ open: true, label: 'sidebar.collapseInner' });
  });
});

// A private chat has no inner column on the desktop, even with an agent that spawned sub-agents (overrides #2574).
describe('a standalone agent with sub-agents', () => {
  beforeEach(() => {
    state.items = [
      ...state.items,
      item('solo-task', 'p-y', idle, 9),
      item('sub-quiet', 'p-y', idle, 8, 'solo-task'),
      item('sub-busy', 'p-y', running, 1, 'solo-task'),
      item('sub-asks', 'p-y', waiting, 0, 'solo-task'),
      item('grandchild', 'p-y', waiting, 0, 'sub-quiet'),
    ];
    for (const [session, agent] of [['solo-task', 'agent-solo'], ['sub-quiet', 'agent-s1'], ['sub-busy', 'agent-s2'], ['sub-asks', 'agent-s3'], ['grandchild', 'agent-s4']]) {
      state.agents.set(session!, agent!);
    }
    publishChatSummaries([
      { id: 'group', kind: 'group', name: 'Planning', ...unread(0) },
      { id: 'shop-chat', kind: 'group', name: 'Shop', ...unread(0) },
      { id: 'dm-solo', kind: 'dm', name: 'Solo', peer_user_id: 'agent-solo', ...unread(0) },
      // A sub-agent can have a DM with me too (it wrote to me); that does not make it a row of the list.
      { id: 'dm-s1', kind: 'dm', name: 'Sub one', peer_user_id: 'agent-s1', ...unread(0) },
      { id: 'dm-b', kind: 'dm', name: 'Bee', peer_user_id: 'agent-b', ...unread(0) },
      { id: 'dm-a', kind: 'dm', name: 'Ace', peer_user_id: 'agent-a', ...unread(0) },
    ]);
    rosters({ 'group': ['agent-a', 'human'], 'shop-chat': ['agent-a'] });
  });

  it('opening it, or one of its sub-agents, shows no column', async () => {
    openSession('solo-task');
    await render();
    expect(host.querySelector('[data-region="inner-sidebar"]')).toBeNull();
    expect(innerSidebarChat.get()).toBeNull();
    openSession('sub-busy', true);
    await render();
    expect(host.querySelector('[data-region="inner-sidebar"]')).toBeNull();
    expect(innerSidebarChat.get()).toBeNull();
  });
});
