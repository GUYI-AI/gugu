// @vitest-environment jsdom
// GUYI-AI/gugu#2548 rows of the one list that are not a conversation: a pinned agent of mine the chat list has no DM row
// for stands above the conversations as its pinned session's row; a task with no agent identity and the sample are
// drawn as conversation rows after every conversation row.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSummary } from '@/lib/chatSummariesBridge';
import type { ChatAgentEntry } from './chat-agents';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  /** Top-level standalone tasks whose session has no 咕咕 identity (sidebarStore.tasksWithoutAgent). */
  tasks: [] as { projectId: string; sessionId: string }[],
  sampleShown: false,
  /** My sessions in the sidebar (mySidebarAgents). */
  agents: [] as ChatAgentEntry[],
  /** Sessions pinned to the sidebar (固定到左侧栏). */
  pinned: new Set<string>(),
  /** The chat list's conversations, as the task page reads them. */
  summaries: new Map<string, ChatSummary>(),
}));
vi.mock('@renderer/features/sample-project/use-sample-project', () => ({
  useSampleProject: () => ({ shown: state.sampleShown, settled: true, owner: { id: 'me', name: 'Me', avatarUrl: null } }),
}));
vi.mock('@renderer/lib/stores/app-state', () => ({
  sidebarStore: {
    get tasksWithoutAgent() { return state.tasks; },
  },
}));
vi.mock('@/lib/chatSummariesBridge', () => ({ useChatSummaries: () => state.summaries }));
vi.mock('./inner-sidebar-scope', () => ({
  mySidebarAgents: () => state.agents,
  chatScope: (anchor: { chatId: string }) => ({ bornHere: (chatId: string) => chatId === anchor.chatId }),
}));
vi.mock('./sidebar-pin-actions', () => ({
  sidebarSessionFacts: (_projectId: string, sessionId: string) => ({ isPinnedToSidebar: state.pinned.has(sessionId), archivedAt: null, lastInteractedAt: null }),
}));
// The chat list is drawn into this slot by the shell's tree (ChatListPanel, its own tests); here it stands for every
// activity-sorted conversation row, the DM rows of pinned agents that have one among them.
vi.mock('./sidebar-chats-section', () => ({
  SidebarChatsSection: () => <div data-region="sidebar-chat-list" />,
}));
vi.mock('./sample-project-row', () => ({ SampleProjectSidebar: () => <div data-row="sample" /> }));
vi.mock('./one-list-task-row', () => ({
  OneListTaskRow: ({ sessionId }: { sessionId: string }) => <div data-row={`task:${sessionId}`} />,
}));

const { SidebarOneList } = await import('./sidebar-one-list');

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  state.tasks = [];
  state.sampleShown = true;
  state.agents = [];
  state.pinned = new Set();
  state.summaries = new Map();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = () => act(async () => root.render(<SidebarOneList />));
/** Everything the list draws, top to bottom: the conversation rows' slot, then each row of its own. */
const order = () => [...host.querySelectorAll<HTMLElement>('[data-region="sidebar-chat-list"], [data-row]')].map((node) => node.dataset.row ?? 'conversations');
const summary = (kind: string, peerUserId: string | null, name: string | null = null) =>
  ({ kind, peerUserId, name, unreadCount: 0, isMarkedUnread: false, hasMessages: false, lastMessagePreview: null, sourceChatId: null, memberUserIds: [], avatar: null, notificationLevel: 'all' }) as unknown as ChatSummary;
const agent = (id: string, agentUserId: string, extra: Partial<ChatAgentEntry> = {}): ChatAgentEntry => ({ id, projectId: 'p', time: 0, agentUserId, ...extra });

describe('rows that are not a conversation', () => {
  it('the sample comes after every conversation row', async () => {
    await render();
    expect(order()).toEqual(['conversations', 'sample']);
  });

  // A standalone task is its agent's conversation row; one whose session has no identity has no conversation to be.
  it('a top-level task with no agent identity is a row of its own, after the conversations and before the sample', async () => {
    state.tasks = [{ projectId: 'workspace', sessionId: 'pty-new' }, { projectId: 'workspace', sessionId: 'pty-old' }];
    await render();
    expect(order()).toEqual(['conversations', 'task:pty-new', 'task:pty-old', 'sample']);
  });

  it('no sample when it is not shown', async () => {
    state.sampleShown = false;
    await render();
    expect(order()).toEqual(['conversations']);
  });
});

// Every owned agent is reachable: pinned (固定到左侧栏), it gets a row although no DM with it exists.
describe('a pinned agent the chat list has no DM row for', () => {
  it('an agent that only shares a group with me: its pinned session is a row above the conversations', async () => {
    state.summaries = new Map([['group-b', summary('group', null, 'B')]]);
    state.agents = [agent('a-session', 'agent-a', { bornInChatId: 'elsewhere' })];
    state.pinned = new Set(['a-session']);
    await render();
    expect(order()).toEqual(['task:a-session', 'conversations', 'sample']);
  });

  it('once a DM with it exists, the chat list draws its row and this one goes', async () => {
    state.summaries = new Map([['dm-a', summary('dm', 'agent-a')]]);
    state.agents = [agent('a-session', 'agent-a')];
    state.pinned = new Set(['a-session']);
    await render();
    expect(order()).toEqual(['conversations', 'sample']);
  });

  it('a child agent (moved under another session): pinned, it gets a row of its own too', async () => {
    state.agents = [agent('parent', 'agent-p'), agent('child', 'agent-c', { parentSessionId: 'parent' })];
    state.pinned = new Set(['child']);
    await render();
    expect(order()).toEqual(['task:child', 'conversations', 'sample']);
  });

  it('not pinned: no row here (it stays under its parent or its group)', async () => {
    state.agents = [agent('parent', 'agent-p'), agent('child', 'agent-c', { parentSessionId: 'parent' })];
    await render();
    expect(order()).toEqual(['conversations', 'sample']);
  });
});

describe('they are drawn as a project group\'s conversation row is (ListRow + project cover), not as the old folder row', () => {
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
    expect(open.mock.calls).toEqual([[], []]);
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
