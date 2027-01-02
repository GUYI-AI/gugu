// @vitest-environment jsdom
// GUYI-AI/gugu#2548 rows of the one list that are not a conversation: tasks whose agent has no conversation in the chat
// list (yet, or ever) are handed to it, and it places them by time among its conversations.
import { contactCategories } from '@/lib/contactCategories';
import * as userSettings from '@gugu/core/cloud/userSettings';
import { freshReplicaAccount } from '../../../../../../../tests/support/replicaAccount';
import { act } from 'react';
import { displayStatusOf } from '@gugu/core/shared/ui/agentConversationStatusModels';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  /** Top-level standalone tasks whose session has no 咕咕 identity (sidebarStore.tasksWithoutAgent). */
  sessions: [] as { projectId: string; sessionId: string; time?: number; agentUserId?: string | null; presentation?: { tone: string } }[],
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
const { publishSidebarPinnedAgents, readSidebarGroupAgents, readOneListHead, readSidebarTasks, categoryFilterKey, toggleSidebarFilter } = await import('@/lib/sidebarChatsBridge');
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
  it('scopes pins, standalone rows, keyboard order and group sessions together, then resets on account change', async () => {
    const { followRendererSession } = await freshReplicaAccount('owner');
    const group = { id: 'garden', name: 'Garden', members: ['person:writer', 'person:older'] };
    const settings = vi.spyOn(userSettings, 'readUserSettingsConfig').mockResolvedValue({ items: [group] });
    contactCategories.set([], [group]);
    publishChats([{ id: 'room', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    publishSidebarPinnedAgents([{ projectId: 'work', sessionId: 'pin', agentUserId: 'pin', home: null }]);
    state.sessions = ['fresh', 'older'].map((id, i) => ({
      projectId: 'work', sessionId: id, agentUserId: id, time: Date.parse('2026-12-05T11:00:00Z') - i * 7200000,
    }));
    try {
      toggleSidebarFilter(categoryFilterKey('garden'));
      await render();
      expect(readSidebarGroupAgents().map(row => row.agentId)).toEqual(['writer']);
      expect(readOneListHead()).toEqual([]);
      expect(readSidebarTasks().map(row => row.sessionId)).toEqual(['older']);
      await act(async () => toggleSidebarFilter('agent'));
      try {
        await act(async () => contactCategories.set([], [{ ...group, members: ['person:older'] }]));
        expect(readSidebarGroupAgents()).toEqual([]);
        await act(async () => contactCategories.set([], [group]));
        expect(readSidebarGroupAgents().map(row => row.agentId)).toEqual(['writer']);
      } finally {
        await act(async () => toggleSidebarFilter('agent'));
      }
      await act(async () => followRendererSession('SIGNED_IN', 'another'));
      await act(async () => contactCategories.set([], [group]));
      expect(readSidebarGroupAgents()).toEqual([]);
      expect(order()).toEqual(['task:pin', 'conversations']);
      expect(readSidebarTasks().map(row => row.sessionId)).toEqual(['fresh', 'older']);
    } finally {
      settings.mockRestore();
      await act(async () => followRendererSession('SIGNED_OUT', null));
    }
  });

  it('publishes only a verified active agent of mine, with its own session and only during the filter', async () => {
    publishChats([{ id: 'room', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    await render();
    expect(readSidebarGroupAgents()).toEqual([]);
    await act(async () => toggleSidebarFilter('agent'));
    try {
      expect(readSidebarGroupAgents().map(row => row.agentId)).toEqual(['writer']);
      const writer = readSidebarGroupAgents()[0]!;
      expect(writer.lit).toBe(true);
      expect(writer.time).toBe(Date.parse('2026-12-01T12:00:00Z'));
      writer.open();
      writer.openWindow?.();
      expect(walked.opened).toEqual(['task:writer', 'window:writer']);
    } finally {
      await act(async () => toggleSidebarFilter('agent'));
    }
    expect(readSidebarGroupAgents()).toEqual([]);
  });

  it('does not append a bundled sample group after real conversations', async () => {
    await render();
    expect(order()).toEqual(['conversations']);
  });

  // Whatever its time, a task without a conversation goes to the chat list, the one place rows are ordered: ❌ a second
  // end of the list it would drop to as soon as any conversation became newer than it.
  it('every task without a conversation is handed to the chat list with its time; one with no identity draws its own row', async () => {
    publishChats([{ id: 'group', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    state.sessions = [
      { projectId: 'workspace', sessionId: 'newer', time: Date.parse('2026-12-05T10:00:05.000Z'), agentUserId: 'agent-new' },
      { projectId: 'workspace', sessionId: 'older', time: Date.parse('2026-12-05T09:00:00.000Z') },
    ];
    await render();
    expect(order()).toEqual(['conversations']);
    expect(readSidebarTasks().map((task) => [task.sessionId, task.time])).toEqual([
      ['newer', Date.parse('2026-12-05T10:00:05.000Z')], ['older', Date.parse('2026-12-05T09:00:00.000Z')],
    ]);
    expect(readSidebarTasks()[0]!.draw).toBeUndefined();
    expect(readSidebarTasks()[1]!.draw!()).toMatchObject({ props: { projectId: 'workspace', sessionId: 'older' } });
    // Walked by the chat list where it draws them.
    expect(readOneListHead()).toEqual([]);
  });

  it.each(['group', 'mentions'] as const)('applies the %s filter to pinned agents, tasks, and their keyboard order', async (filter) => {
    publishSidebarPinnedAgents([{ projectId: 'workspace', sessionId: 'pinned', agentUserId: 'agent-pin', home: null }]);
    state.sessions = [{ projectId: 'workspace', sessionId: 'task', time: Date.parse('2026-12-05T09:00:00.000Z') }];
    await render();
    expect(order()).toEqual(['task:pinned', 'conversations']);
    expect(readSidebarTasks().map((task) => task.sessionId)).toEqual(['task']);
    const [pinned] = readOneListHead();
    walked.lit = 'task:pinned';
    expect(pinned!.lit()).toBe(true);
    pinned!.open();
    expect(walked.opened).toEqual(['task:pinned']);
    await act(async () => toggleSidebarFilter(filter));
    expect(order()).toEqual(['conversations']);
    expect(readSidebarTasks()).toEqual([]);
    expect(readOneListHead()).toEqual([]);
    await act(async () => toggleSidebarFilter(filter));
    expect(order()).toEqual(['task:pinned', 'conversations']);
  });

  it('the handed-over task carries when it was created, and the open its row needs', async () => {
    const created = Date.parse('2026-12-05T10:00:05.000Z');
    state.sessions = [{ projectId: 'workspace', sessionId: 'just-created', time: created, agentUserId: null }];
    await render();
    // No identity yet: the row draws a placeholder in its face's place until the host mints one (AgentFace).
    expect(readSidebarTasks()).toMatchObject([{ sessionId: 'just-created', agentUserId: null, time: created, lit: false }]);
    readSidebarTasks()[0]!.open();
    expect(walked.opened).toEqual(['task:just-created']);
    expect(readSidebarTasks()[0]!.menu({ x: 1, y: 2 }, () => {})).toMatchObject({ props: { projectId: 'workspace', sessionId: 'just-created' } });
  });

  it('once the host mints its agent, the row has a face to draw; its page open lights it', async () => {
    walked.lit = 'task:just-created';
    state.sessions = [{ projectId: 'workspace', sessionId: 'just-created', time: Date.parse('2026-12-05T10:00:05.000Z'), agentUserId: 'agent-new' }];
    await render();
    expect(readSidebarTasks()).toMatchObject([{ agentUserId: 'agent-new', lit: true }]);
  });

  it('once its conversation is in the chat list, the task is that row only: handed over no more', async () => {
    const created = Date.parse('2026-12-05T10:00:05.000Z');
    state.sessions = [{ projectId: 'workspace', sessionId: 'just-created', time: created, agentUserId: 'agent-new' }];
    publishChats([{ id: 'group', kind: 'group', at: '2026-12-05T10:00:00.000Z' }]);
    await render();
    expect(readSidebarTasks().map((agent) => agent.sessionId)).toEqual(['just-created']);
    publishChats([{ id: 'group', kind: 'group', at: '2026-12-05T10:00:00.000Z' }, { id: 'dm', kind: 'dm', peer: 'agent-new', at: '2026-12-05T10:00:06.000Z' }]);
    await render();
    expect(order()).toEqual(['conversations']);
    expect(readSidebarTasks()).toEqual([]);
    expect(readOneListHead()).toEqual([]);
  });

  it('a handed-over task carries the status its face is marked with', async () => {
    state.sessions = [{ projectId: 'workspace', sessionId: 'busy', agentUserId: 'agent-busy', presentation: { tone: 'running' } }];
    await render();
    expect(readSidebarTasks()[0]!.status).toBe(displayStatusOf('running' as never));
    expect(readSidebarTasks()[0]!.status).toBeTruthy();
  });

  it('no tasks create no rows of their own', async () => {
    await render();
    expect(order()).toEqual(['conversations']);
  });
});
