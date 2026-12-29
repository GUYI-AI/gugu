// @vitest-environment jsdom
// GUYI-AI/gugu#2548 rows of the one list that are not a conversation: tasks with no agent identity are
// drawn as conversation rows after every conversation row.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  /** Top-level standalone tasks whose session has no 咕咕 identity (sidebarStore.tasksWithoutAgent). */
  sessions: [] as { projectId: string; sessionId: string; time?: number; agentUserId?: string | null }[],
}));
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { navigation: { currentViewId: 'session', viewParamsStore: { session: { sessionId: 'writer' } } } },
  sidebarStore: {
    standaloneSessions() { return state.sessions.map((session) => ({ agentUserId: null, time: 0, title: session.sessionId, ...session })); },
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
vi.mock('@renderer/app/screen-layout-actions', () => ({ openInWindow: ({ sessionId }: { sessionId: string }) => walked.opened.push('window:' + sessionId) }));
vi.mock('./sidebar-session-item', () => ({ openSidebarSession: (_projectId: string, sessionId: string) => walked.opened.push(`task:${sessionId}`) }));
vi.mock('./one-list-session-row', () => ({
  OneListSessionRow: ({ sessionId }: { sessionId: string }) => <div data-row={`task:${sessionId}`} />,
  OneListSessionMenu: () => null,
  oneListSessionLit: (sessionId: string) => walked.lit === `task:${sessionId}`,
}));

vi.mock('./inner-sidebar-scope', async (original) => {
  const { agentFamilies } = await import('./chat-agents');
  const entries = ['writer', 'archived', 'removed', 'other', 'pending'].map(id =>
    ({ id, projectId: 'work', time: 0, createdAt: '2026-12-01T12:00:00Z', agentUserId: id, bornInChatId: 'room' }));
  return { ...(await original<object>()), sidebarFamilies: { get: () => agentFamilies(entries) } };
});
vi.mock('@/lib/shellIdentity', () => ({ useShellIdentity: () => ({ ownerId: 'me' }) }));
vi.mock('@/lib/identityDirectoryBridge', () => {
  const owned = { type: 'agent', owner_user_id: 'me', display_name: 'Writer' };
  const identities = { writer: owned, removed: { ...owned, removed_at: 'yesterday' }, archived: owned, other: { ...owned, owner_user_id: 'other' }, pending: owned };
  const profiles = { writer: {}, removed: {}, other: {}, archived: { session_archived_at: 'yesterday' } };
  const directory = { getSnapshot: () => identities, getProfiles: () => profiles, ensure: vi.fn(), subscribe: () => () => {} };
  return { readIdentityDirectoryBridge: () => directory };
});

const { SidebarOneList } = await import('./sidebar-one-list');
const { publishSidebarPinnedAgents, readSidebarGroupAgents, readOneListEnds, readSidebarFreshAgents, toggleSidebarFilter } = await import('@/lib/sidebarChatsBridge');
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
  it('publishes only a verified active agent of mine, with its own session and only during the filter', async () => {
    publishChats([{ id: 'room', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    await render();
    expect(readSidebarGroupAgents()).toEqual([]);
    await act(async () => toggleSidebarFilter('groupAgent'));
    try {
      expect(readSidebarGroupAgents().map(row => row.agentId)).toEqual(['writer']);
      const writer = readSidebarGroupAgents()[0]!;
      expect(writer.lit).toBe(true);
      expect(writer.time).toBe(Date.parse('2026-12-01T12:00:00Z'));
      writer.open();
      writer.openWindow?.();
      expect(walked.opened).toEqual(['task:writer', 'window:writer']);
    } finally {
      await act(async () => toggleSidebarFilter('groupAgent'));
    }
    expect(readSidebarGroupAgents()).toEqual([]);
  });

  it('does not append a bundled sample group after real conversations', async () => {
    await render();
    expect(order()).toEqual(['conversations']);
  });

  // A standalone task is its agent's conversation row; one whose session has no identity has no conversation to be.
  it('a top-level task with no agent identity is a row of its own, after the conversations', async () => {
    state.sessions = [{ projectId: 'workspace', sessionId: 'pty-new' }, { projectId: 'workspace', sessionId: 'pty-old' }];
    await render();
    expect(order()).toEqual(['conversations', 'task:pty-new', 'task:pty-old']);
    // ⌘↑/⌘↓ walk the order drawn: these rows go after the chat list's, each opening and lighting itself as its click does.
    const ends = readOneListEnds();
    expect(ends.head).toEqual([]);
    expect(ends.tail.map((row) => row.id)).toEqual(['task:pty-new', 'task:pty-old']);
    walked.lit = 'task:pty-old';
    expect(ends.tail.map((row) => row.lit())).toEqual([false, true]);
    ends.tail.forEach((row) => row.open());
    expect(walked.opened).toEqual(['task:pty-new', 'task:pty-old']);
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
    expect(order()).toEqual(['conversations', 'task:older']);
    expect(readSidebarFreshAgents().map((agent) => agent.sessionId)).toEqual(['just-created']);
    const ends = readOneListEnds();
    // Walked by the chat list where it draws it, so it is neither end of the list.
    expect(ends.head.map((row) => row.id)).toEqual([]);
    expect(ends.tail.map((row) => row.id)).toEqual(['task:older']);
  });

  it.each(['group', 'mentions'] as const)('applies the %s filter to pinned, fresh, and older agents and their keyboard order', async (filter) => {
    publishChats([{ id: 'group', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    publishSidebarPinnedAgents([{ projectId: 'workspace', sessionId: 'pinned', agentUserId: 'agent-pin', home: null }]);
    state.sessions = [
      { projectId: 'workspace', sessionId: 'fresh', time: Date.parse('2026-12-05T11:00:00.000Z') },
      { projectId: 'workspace', sessionId: 'older', time: Date.parse('2026-12-05T09:00:00.000Z') },
    ];
    await render();
    expect(order()).toEqual(['task:pinned', 'conversations', 'task:older']);
    expect(readSidebarFreshAgents().map((agent) => agent.sessionId)).toEqual(['fresh']);
    await act(async () => toggleSidebarFilter(filter));
    const remaining: string[] = [];
    expect(order()).toEqual(['conversations', ...remaining]);
    expect(readSidebarFreshAgents()).toEqual([]);
    expect(readOneListEnds().head).toEqual([]);
    expect(readOneListEnds().tail.map((row) => row.id)).toEqual(remaining);
    await act(async () => toggleSidebarFilter(filter));
    expect(order()).toEqual(['task:pinned', 'conversations', 'task:older']);
  });

  it('the handed-over task carries when it was created, and the open its row needs', async () => {
    const created = Date.parse('2026-12-05T10:00:05.000Z');
    state.sessions = [{ projectId: 'workspace', sessionId: 'just-created', time: created, agentUserId: null }];
    await render();
    // No identity yet: the row draws a placeholder in its face's place until the host mints one (AgentFace).
    expect(readSidebarFreshAgents()).toMatchObject([{ sessionId: 'just-created', agentUserId: null, time: created, lit: false }]);
    readSidebarFreshAgents()[0]!.open();
    expect(walked.opened).toEqual(['task:just-created']);
    expect(readSidebarFreshAgents()[0]!.menu({ x: 1, y: 2 }, () => {})).toMatchObject({ props: { projectId: 'workspace', sessionId: 'just-created' } });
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
    expect(order()).toEqual(['conversations']);
    expect(readSidebarFreshAgents()).toEqual([]);
    expect(readOneListEnds().head).toEqual([]);
  });

  it('an empty tail does not create another row', async () => {
    await render();
    expect(order()).toEqual(['conversations']);
  });
});
