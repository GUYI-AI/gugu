// @vitest-environment jsdom
// GUYI-AI/gugu#2548 rows of the one list that are not a conversation: a task with no agent identity and the sample are
// drawn as conversation rows after every conversation row.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  /** Top-level standalone tasks whose session has no 咕咕 identity (sidebarStore.tasksWithoutAgent). */
  sessions: [] as { projectId: string; sessionId: string; time?: number; agentUserId?: string | null }[],
  sampleShown: false,
}));
vi.mock('@renderer/features/sample-project/use-sample-project', () => ({
  useSampleProject: () => ({ shown: state.sampleShown, settled: true, owner: { id: 'me', name: 'Me', avatarUrl: null } }),
}));
vi.mock('@renderer/lib/stores/app-state', () => ({
  sidebarStore: {
    get standaloneSessions() { return state.sessions.map((session) => ({ agentUserId: null, time: 0, ...session })); },
  },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ sidebarStore: (await import('@renderer/lib/stores/app-state')).sidebarStore, bindAppState: () => {} }));
// The chat list is drawn into this slot by the shell's tree (ChatListPanel, its own tests); here it stands for every
// activity-sorted conversation row.
vi.mock('./sidebar-chats-section', () => ({
  SidebarChatsSection: () => <div data-region="sidebar-chat-list" />,
}));
// Opening and lighting a row are the rows' own (their files' tests); here only what the walk is handed is recorded.
const walked = vi.hoisted(() => ({ opened: [] as string[], lit: null as string | null }));
vi.mock('./sample-project-row', () => ({
  SampleProjectSidebar: () => <div data-row="sample" />,
  openSampleProject: () => walked.opened.push('sample'),
}));
vi.mock('@renderer/features/sample-project/sample-project-view', () => ({ sampleProjectInView: () => walked.lit === 'sample' }));
vi.mock('./sidebar-session-item', () => ({ openSidebarSession: (_projectId: string, sessionId: string) => walked.opened.push(`task:${sessionId}`) }));
vi.mock('./one-list-session-row', () => ({
  OneListSessionRow: ({ sessionId }: { sessionId: string }) => <div data-row={`task:${sessionId}`} />,
  oneListSessionLit: (sessionId: string) => walked.lit === `task:${sessionId}`,
}));

const { SidebarOneList } = await import('./sidebar-one-list');
const { publishSidebarPinnedAgents, readOneListEnds, readSidebarFreshAgents, toggleSidebarFilter } = await import('@/lib/sidebarChatsBridge');
const { publishChatSummaries } = await import('@/lib/chatSummariesBridge');
/** The chat list's rows, as the shell publishes them (only what the one list reads). */
const publishChats = (chats: { id: string; kind: string; peer?: string; at: string }[]) => publishChatSummaries(chats.map((chat) =>
  ({ id: chat.id, kind: chat.kind, peer_user_id: chat.peer ?? null, first_unread: null, calls: 0, last_message_at: chat.at, created_at: chat.at })));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  state.sessions = [];
  walked.opened = [];
  walked.lit = null;
  state.sampleShown = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  publishChatSummaries([]);
  publishSidebarPinnedAgents([]);
});
const render = () => act(async () => root.render(<SidebarOneList />));
/** Everything the list draws, top to bottom: the conversation rows' slot, then each row of its own. */
const order = () => [...host.querySelectorAll<HTMLElement>('[data-region="sidebar-chat-list"], [data-row]')].map((node) => node.dataset.row ?? 'conversations');
describe('rows that are not a conversation yet', () => {
  it('the sample comes after every conversation row', async () => {
    await render();
    expect(order()).toEqual(['conversations', 'sample']);
  });

  // A standalone task is its agent's conversation row; one whose session has no identity has no conversation to be.
  it('a top-level task with no agent identity is a row of its own, after the conversations and before the sample', async () => {
    state.sessions = [{ projectId: 'workspace', sessionId: 'pty-new' }, { projectId: 'workspace', sessionId: 'pty-old' }];
    await render();
    expect(order()).toEqual(['conversations', 'task:pty-new', 'task:pty-old', 'sample']);
    // ⌘↑/⌘↓ walk the order drawn: these rows go after the chat list's, each opening and lighting itself as its click does.
    const ends = readOneListEnds();
    expect(ends.head).toEqual([]);
    expect(ends.tail.map((row) => row.id)).toEqual(['task:pty-new', 'task:pty-old', 'sample']);
    walked.lit = 'task:pty-old';
    expect(ends.tail.map((row) => row.lit())).toEqual([false, true, false]);
    ends.tail.forEach((row) => row.open());
    expect(walked.opened).toEqual(['task:pty-new', 'task:pty-old', 'sample']);
  });

  // #2304 A just-created agent's task is not drawn here: it belongs among the conversations, where its agent's
  // conversation will land, and the chat list draws that place (it is handed over instead). An older one keeps the tail.
  it('a task newer than every conversation row is handed to the chat list; an older one keeps the tail', async () => {
    publishChats([{ id: 'group', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    state.sessions = [
      { projectId: 'workspace', sessionId: 'just-created', time: Date.parse('2026-12-05T10:00:05.000Z'), agentUserId: 'agent-new' },
      { projectId: 'workspace', sessionId: 'older', time: Date.parse('2026-12-05T09:00:00.000Z') },
    ];
    await render();
    expect(order()).toEqual(['conversations', 'task:older', 'sample']);
    expect(readSidebarFreshAgents().map((agent) => agent.sessionId)).toEqual(['just-created']);
    const ends = readOneListEnds();
    // Walked by the chat list where it draws it, so it is neither end of the list.
    expect(ends.head.map((row) => row.id)).toEqual([]);
    expect(ends.tail.map((row) => row.id)).toEqual(['task:older', 'sample']);
  });

  it.each(['group', 'mentions'] as const)('applies the %s filter to pinned, fresh, and older agents and their keyboard order', async (filter) => {
    publishChats([{ id: 'group', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    publishSidebarPinnedAgents([{ projectId: 'workspace', sessionId: 'pinned', agentUserId: 'agent-pin', home: null }]);
    state.sessions = [
      { projectId: 'workspace', sessionId: 'fresh', time: Date.parse('2026-12-05T11:00:00.000Z') },
      { projectId: 'workspace', sessionId: 'older', time: Date.parse('2026-12-05T09:00:00.000Z') },
    ];
    await render();
    expect(order()).toEqual(['task:pinned', 'conversations', 'task:older', 'sample']);
    expect(readSidebarFreshAgents().map((agent) => agent.sessionId)).toEqual(['fresh']);
    await act(async () => toggleSidebarFilter(filter));
    const sample = filter === 'group' ? ['sample'] : [];
    expect(order()).toEqual(['conversations', ...sample]);
    expect(readSidebarFreshAgents()).toEqual([]);
    expect(readOneListEnds().head).toEqual([]);
    expect(readOneListEnds().tail.map((row) => row.id)).toEqual(sample);
    await act(async () => toggleSidebarFilter(filter));
    expect(order()).toEqual(['task:pinned', 'conversations', 'task:older', 'sample']);
  });

  it('the handed-over task carries when it was created, and the open its row needs', async () => {
    const created = Date.parse('2026-12-05T10:00:05.000Z');
    state.sessions = [{ projectId: 'workspace', sessionId: 'just-created', time: created, agentUserId: null }];
    await render();
    // No identity yet: the row draws a placeholder in its face's place until the host mints one (AgentFace).
    expect(readSidebarFreshAgents()).toMatchObject([{ sessionId: 'just-created', agentUserId: null, time: created, lit: false }]);
    readSidebarFreshAgents()[0]!.open();
    expect(walked.opened).toEqual(['task:just-created']);
  });

  it('once the host mints its agent, the row has a face to draw; its page open lights it', async () => {
    walked.lit = 'task:just-created';
    state.sessions = [{ projectId: 'workspace', sessionId: 'just-created', time: Date.parse('2026-12-05T10:00:05.000Z'), agentUserId: 'agent-new' }];
    await render();
    expect(readSidebarFreshAgents()).toMatchObject([{ agentUserId: 'agent-new', lit: true }]);
  });

  it('once its conversation is in the chat list, the task is that row only: handed over no more', async () => {
    const created = Date.parse('2026-12-05T10:00:05.000Z');
    state.sessions = [{ projectId: 'workspace', sessionId: 'just-created', time: created, agentUserId: 'agent-new' }];
    publishChats([{ id: 'group', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    await render();
    expect(readSidebarFreshAgents().map((agent) => agent.sessionId)).toEqual(['just-created']);
    publishChats([{ id: 'group', kind: 'group', at: '2026-12-05T10:00:00.000Z' }, { id: 'dm', kind: 'dm', peer: 'agent-new', at: '2026-12-05T10:00:06.000Z' }]);
    await render();
    expect(order()).toEqual(['conversations', 'sample']);
    expect(readSidebarFreshAgents()).toEqual([]);
    expect(readOneListEnds().head).toEqual([]);
  });

  it('no sample when it is not shown', async () => {
    state.sampleShown = false;
    await render();
    expect(order()).toEqual(['conversations']);
  });
});

describe('the sample is drawn as a group\'s conversation row is (ListRow + group face)', () => {
  it('cover, name, no time (界面减法 #66), then the chip and the preview in the list row\'s slots; a click opens, so does a ⌘ click (no split from the one list)', async () => {
    const { OneListProjectRow } = await import('./project-row-parts');
    const open = vi.fn();
    await act(async () => root.render(<OneListProjectRow name="Weekend" faceId="sample-project" tag="Sample" preview="Codex 6: Three files" selected onOpen={open} />));
    const row = host.querySelector<HTMLElement>('[data-slot="list-row"]')!;
    expect(row.className).toContain('gg-list-row');
    expect(row.dataset.selected).toBe('true');
    expect(row.querySelector('.gg-list-row-leading [data-group-face]'), 'a project wears the face a group does').not.toBeNull();
    expect(row.querySelector('.gg-list-row-title')!.textContent).toBe('Weekend');
    expect(row.querySelector('.gg-list-row-meta')).toBeNull();
    const subtitle = row.querySelector('.gg-list-row-subtitle')!;
    expect(subtitle.querySelector('.gg-chip')!.textContent).toBe('Sample');
    expect(subtitle.textContent).toBe('Sample Codex 6: Three files');
    await act(async () => row.click());
    await act(async () => { row.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })); });
    expect(open.mock.calls).toEqual([[false], [true]]);
  });

  it('a project with no group chat yet: nothing said, so an empty preview line, same two lines', async () => {
    const { OneListProjectRow } = await import('./project-row-parts');
    await act(async () => root.render(<OneListProjectRow name="App" faceId="project-app" preview="" selected={false} onOpen={vi.fn()} />));
    const row = host.querySelector<HTMLElement>('[data-slot="list-row"]')!;
    expect(row.querySelector('.gg-list-row-leading [data-group-face]'), 'a project wears the face a group does').not.toBeNull();
    expect(row.querySelector('.gg-chip')).toBeNull();
    expect(row.querySelector('.gg-list-row-meta')).toBeNull();
    expect(row.querySelectorAll('.gg-list-row-line')).toHaveLength(2);
    expect(row.querySelector('.gg-list-row-subtitle')!.textContent).toBe('');
  });
});
