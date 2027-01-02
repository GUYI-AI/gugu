/**
 * @@@sidebar-chat-window — the sidebar's conversation lines mount only around the visible part of their scroller. A message
 * moves its conversation to the top; with every line mounted React re-inserted every line above it, so the cost of a
 * message to the k-th conversation grew with k. This pins it: the mounted lines are a window, and a message to a
 * conversation far down the list inserts only the line that arrives on screen.
 */
import { act } from 'react';
import { ModelChangeReview } from '@/components/chat/selection/ModelChangeReview';
import { contactGroupChatsOf } from '@/lib/groups/contactGroupChats';
import { announceRosterCells, bindRosters } from '@/lib/rosterChanges';
import { createClock } from '@/lib/connection/clock';
import { createCellTable } from '@/lib/sync/cells';
import { createRosters, restoredRoster } from '@/lib/sync/rosters';
import { readMyList } from '@/lib/sync/listAnswers';
import { rosterKey } from '@/lib/sync/listEvents';
import { createServer } from '../../../../../../../tests/unit/desktop/lib/sync/server';
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation';
import { chat, contactWithProfile, createNode, createReactHarness, renderWithAppProviders, device } from '../../../../../../../tests/support/testHarness';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { contactCategories } from '@/lib/contactCategories';
import { categoryFilterKey, clearSidebarCategory, publishSidebarChatView, publishSidebarGroupAgents, publishSidebarTasks, setSidebarBirthGroup, toggleSidebarFilter } from '@/lib/sidebarChatsBridge';
import { useRecordRestore } from '@/lib/messages/restoredAgents';
import { publishDirectoryDevices, removeDeviceSessions, updateDeviceSessions } from '@renderer/lib/remote-sessions/session-directory';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@renderer/features/sidebar/sidebar-list-fold.css';
import { until } from '../../../../../../../tests/support/awaitCondition';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));
const followed = vi.hoisted(() => vi.fn((_ids: readonly string[]) => ({})));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatuses: followed }));
const rosters = vi.hoisted(() => ({ 'g-1': ['bulk-79'] }));
vi.mock('@/lib/rosterChanges', async (original) => ({ ...(await original<object>()), useRosters: () => rosters }));
vi.mock('@/components/AddFriendSearch', () => ({ AddFriendSearch: () => null }));

const models = vi.hoisted(() => ({ read: vi.fn(async (_agents: readonly { id: string }[]) => ({ groups: [], unread: [] })) }));
vi.mock('@/components/chat/selection/batchAgentModels', () => ({ readBatchModelMenu: models.read, setBatchModel: vi.fn() }));

const { ChatListPanel } = await import('@/components/ChatListPanel');
// app-state-ref is bound when app-state loads; this import loaded app-state only through remote-hosts-store.
await import('@renderer/lib/stores/app-state');

const base = Date.now() - 60_000;
const groups = Array.from({ length: 150 }, (_, index) => chat({
  id: `g-${index}`, kind: 'group', name: `Group ${index}`, avatar: null,
  last_message_at: new Date(base - index * 60_000).toISOString(), last_message_preview: `line ${index}`,
}));

let harness: ReturnType<typeof createReactHarness>;
beforeAll(async () => { await i18n.changeLanguage('en-US'); });
afterEach(() => harness?.cleanup());

async function render(chats: typeof groups) {
  await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'sidebar' }), { chat: { chats, activeChatId: null } });
}
const mounted = () => [...harness.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map((row) => row.dataset.chatRow)

it('opens an existing group session without creating a DM and narrows namesakes to their creation group', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
  const open = vi.fn();
  const openWindow = vi.fn();
  const removeEntry = installOwnedAgentEntry({ open: () => false, owns: (id) => id === 'agent-1' });
  publishSidebarChatView({ focusedChatId: null, groups: [], oneList: true });
  publishSidebarGroupAgents(['Planning', 'Design'].map((name, i) => ({
    agentId: 'agent-' + i, sessionId: 's-' + i, title: 'Writer', time: 10 - i,
    home: { chatId: 'g-' + i, name }, lit: false, unread: false, open: (beside?: boolean) => open(i, beside), openWindow,
  })));
  toggleSidebarFilter('agent');
  try {
    const agent = contactWithProfile({ type: 'agent', id: 'agent-1', display_name: 'Writer', device_id: 'host' });
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'sidebar' }),
      { chat: { chats: groups.slice(0, 2), activeChatId: null }, contacts: { contacts: [agent] } });
    await until('both sessions rendered', () => mounted().length === 2);
    expect(harness.container.textContent).toContain('Planning');
    await act(async () => setSidebarBirthGroup('g-1'));
    await until('only Design remains', () => mounted().length === 1);
    expect(harness.container.textContent).not.toContain('Planning');
    expect(harness.container.textContent).toContain('Design');
    const row = harness.container.querySelector<HTMLElement>('[data-chat-row]')!;
    row.click();
    expect(open).toHaveBeenCalledWith(1, false);
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    expect(open).toHaveBeenCalledWith(1, true);
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(openWindow).not.toHaveBeenCalled();
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 70, clientY: 90 })); });
    const popout = () => document.querySelector<HTMLElement>('[data-testid="group-agent-open-window"]');
    await until('open in window action', () => !!popout());
    await act(async () => popout()!.click());
    expect(openWindow).toHaveBeenCalledTimes(1);
    await until('row menu closed', () => !popout());
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 70, clientY: 90 })); });
    const select = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent === 'Select');
    await until('select action', () => !!select());
    await act(async () => select()!.click());
    await until('existing multi-select bar', () => !!document.querySelector('[data-conversation-selection-bar]'));
    const button = (action: string) => document.querySelector<HTMLButtonElement>(`[data-testid="conversation-batch-${action}"]`)!;
    expect(button('pin')).toBeNull();
    expect(button('model').disabled).toBe(false);
    await act(async () => button('model').click());
    await until('the agent model menu', () => !!document.querySelector('[data-testid="conversation-batch-model-menu"]'));
    expect(models.read).toHaveBeenCalledWith([expect.objectContaining({ id: 'agent-1', name: 'Writer · Design', deviceId: 'host' })]);
    expect(document.querySelector('[data-testid="conversation-batch-model-menu"]')!.textContent).toBe('');
    const rightClick = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    row.dispatchEvent(rightClick);
    expect(rightClick.defaultPrevented).toBe(true);
    await act(async () => row.click());
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => {
      removeEntry();
      toggleSidebarFilter('agent');
      publishSidebarGroupAgents([]);
      publishSidebarChatView({ focusedChatId: null, groups: [] });
    });
  }
});

it('uses the group session activity and unread mark even when the agent has a quiet DM', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 360px; overflow-y: auto;';
  publishSidebarChatView({ focusedChatId: null, groups: [], oneList: true });
  publishSidebarGroupAgents(['writer', 'editor', 'reader'].map((id, i) => ({
    agentId: id, sessionId: 's-' + id, title: id, time: base - i * 1000,
    home: { chatId: 'g-0', name: 'Planning' }, lit: false, unread: i < 2, open: vi.fn(),
  })));
  toggleSidebarFilter('agent');
  toggleSidebarFilter('unread');
  try {
    const dm = chat({ id: 'writer-dm', peer_user_id: 'writer', created_at: new Date(base - 5000).toISOString() });
    const writer = contactWithProfile({ type: 'agent', id: 'writer', display_name: 'Writer' });
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'sidebar' }),
      { chat: { chats: [groups[0]!, dm], activeChatId: null }, contacts: { contacts: [writer] } });
    await until('the mixed unread rows', () => mounted().length === 2);
    expect(mounted()).toEqual(['writer-dm', 'group-agent:editor']);
  } finally {
    await act(async () => {
      toggleSidebarFilter('unread');
      toggleSidebarFilter('agent');
      publishSidebarGroupAgents([]);
      publishSidebarChatView({ focusedChatId: null, groups: [] });
    });
  }
});

it('intersects a private group with unread and trims a mixed selection when membership changes', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
  const open = vi.fn();
  const group = { id: 'garden', name: 'Garden', members: ['chat:g-0', 'person:alex', 'person:writer', 'person:editor'] };
  const other = { id: 'other', name: 'Weekend', members: ['person:editor', 'person:guest'] };
  publishSidebarChatView({ focusedChatId: null, groups: [], oneList: true });
  // Simulate the publisher in the other tree (membership is covered in sidebar-one-list.test).
  const publishGroup = (...ids: string[]) => publishSidebarGroupAgents(ids.map((id, i) => ({
    agentId: id, sessionId: 's-' + id, title: id, time: base - i * 1000,
    home: { chatId: 'g-0', name: 'Planning' }, lit: false, unread: id === 'editor', open,
  })));
  try {
    const alice = chat({ id: 'dm', peer_user_id: 'alex', last_message_at: new Date(base).toISOString() });
    const writer = chat({ id: 'writer-dm', peer_user_id: 'writer' });
    const contacts = [contactWithProfile({ id: 'alex' }), contactWithProfile({ id: 'writer', type: 'agent' })];
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'sidebar' }),
      { chat: { chats: [groups[0]!, groups[1]!, alice, writer], activeChatId: null }, contacts: { contacts } });
    await act(async () => {
      contactCategories.set([], [group, other]);
      toggleSidebarFilter(categoryFilterKey(group.id));
      publishGroup('writer', 'editor');
    });
    await until('mixed collection', () => mounted().length === 4);
    expect(mounted().sort()).toEqual(['dm', 'g-0', 'group-agent:editor', 'writer-dm']);
    await act(async () => toggleSidebarFilter('unread'));
    await until('unread group session', () => mounted().length === 1);
    expect(mounted()).toEqual(['group-agent:editor']);
    const row = harness.container.querySelector<HTMLElement>('[data-chat-row]')!;
    await act(async () => row.click());
    expect(open).toHaveBeenCalledWith(false);
    await act(async () => toggleSidebarFilter('unread'));
    await until('all group members', () => mounted().length === 4);
    const editor = harness.container.querySelector<HTMLElement>('[data-chat-row="group-agent:editor"]')!;
    await act(async () => { editor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 70, clientY: 90 })); });
    await act(async () => page.getByRole('menuitem', { name: 'Select', exact: true }).click());
    await act(async () => page.getByRole('button', { name: i18n.t('chatList.selectAll', { ns: 'messaging' }) }).click());
    const heading = () => document.querySelector('[data-testid="conversation-selection-header"]')!.textContent;
    expect(heading()).toContain('4');
    await act(async () => {
      toggleSidebarFilter(categoryFilterKey(other.id));
      publishGroup('editor', 'guest');
    });
    await until('only the shared item is selected', () => heading()!.includes('1'));
    expect(mounted().sort()).toEqual(['group-agent:editor', 'group-agent:guest']);
    await act(async () => {
      contactCategories.set([], [{ ...other, members: ['person:guest'] }]);
      publishGroup('guest');
    });
    await until('removed agent leaves the selection', () => mounted().length === 1 && heading()!.includes('0'));
  } finally {
    await act(async () => {
      clearSidebarCategory();
      publishSidebarGroupAgents([]);
      publishSidebarChatView({ focusedChatId: null, groups: [] });
    });
  }
});

it.each(['agent', 'category'])('follows unmounted group agents and includes their other groups in Select All by %s', async filter => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 360px; overflow-y: auto;';
  const removeEntry = installOwnedAgentEntry({ open: () => false, owns: id => id.startsWith('bulk-') });
  const contacts = Array.from({ length: 80 }, (_, i) =>
    contactWithProfile({ type: 'agent', id: 'bulk-' + i, display_name: 'Writer ' + i, device_id: 'host' }));
  publishSidebarChatView({ focusedChatId: null, groups: [], oneList: true });
  publishSidebarGroupAgents(contacts.map((_, i) => ({
    agentId: 'bulk-' + i, sessionId: 's-' + i, title: 'Writer ' + i, time: 100 - i,
    home: { chatId: 'g-0', name: 'Planning' }, lit: false, unread: false, open: vi.fn(),
  })));
  if (filter === 'agent') toggleSidebarFilter('agent');
  try {
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'sidebar' }),
      { chat: { chats: groups.slice(0, 2), activeChatId: null }, contacts: { contacts } });
    if (filter === 'category') await act(async () => {
      contactCategories.set([], [{ id: 'team', name: 'Team', members: contacts.map(c => 'person:' + c.id) }]);
      toggleSidebarFilter(categoryFilterKey('team'));
    });
    await until('window ready', () => mounted()[0] === 'group-agent:bulk-0');
    expect(mounted()).not.toContain('group-agent:bulk-79');
    expect(followed.mock.lastCall?.[0]).toContain('bulk-79');
    const row = harness.container.querySelector<HTMLElement>('[data-chat-row]')!;
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 70, clientY: 90 })); });
    await act(async () => page.getByRole('menuitem', { name: 'Select', exact: true }).click());
    await act(async () => page.getByRole('button', { name: i18n.t('chatList.selectAll', { ns: 'messaging' }) }).click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="conversation-batch-model"]')!.click());
    await until('model list includes the last agent', () => models.read.mock.calls.at(-1)?.[0]?.length === contacts.length);
    expect(document.body.textContent).toContain(i18n.t('chatList.modelGroupScope', { ns: 'messaging', names: 'Group 1' }));
  } finally {
    await act(async () => {
      removeEntry();
      if (filter === 'agent') toggleSidebarFilter('agent');
      else clearSidebarCategory();
      publishSidebarGroupAgents([]);
      publishSidebarChatView({ focusedChatId: null, groups: [] });
    });
  }
});

function reviewGroupModel() {
  const apply = vi.fn(async () => {});
  const onClose = vi.fn();
  const refreshChats = vi.fn(async () => {});
  const target = { id: 'writer', name: 'Writer', deviceId: 'host', via: 'machine' as const };
  const scope = new Map([['writer', {
    agentId: 'writer', title: 'Writer', sessionId: 'session', time: 1, lit: false, unread: false,
    home: { chatId: 'g-0', name: 'Group 0' }, otherGroups: [], open: vi.fn(),
  }]]);
  const choice = { id: 'original', name: 'Original', selection: { source: 'default' as const } };
  const draw = (groupChatsStatus: 'ready' | 'loading' | 'error', selected = true, groupCount = 3) =>
    renderWithAppProviders(harness, <ModelChangeReview change={{ targets: [target], choice, apply }}
      available={selected ? [target] : []} scope={scope} onClose={onClose} />, {
      chat: { refreshChats }, contacts: { groupChats: contactGroupChatsOf(groups.slice(0, groupCount)), groupChatsStatus },
    });
  const review = () => document.querySelector<HTMLElement>('[data-testid="group-model-review"]')!;
  const confirm = () => [...review().querySelectorAll('button')].find(button => button.textContent === 'Apply to 1')!;
  const retry = () => review().querySelector<HTMLButtonElement>('[data-read-failed] button')!;
  return { draw, review, confirm, retry, apply, onClose, refreshChats };
}

function listGroups(table: ReturnType<typeof createCellTable>, count: number) {
  const server = createServer();
  for (let i = 0; i < count; i++) server.add('g-' + i, 'group');
  table.write([{ kind: 'read', asked: null, rows: readMyList(server.myList(null)).rows, sent: table.send() }]);
}

function rosterSource(table: ReturnType<typeof createCellTable>, read: (ids: readonly string[]) => Promise<unknown>) {
  const clock = createClock(() => true, [60_000]);
  const off = () => () => {};
  const rosters = createRosters({
    table, clock, read, lined: () => true,
    connection: { onAnswered: off, settled: () => true, answering: () => false },
    link: { onLook: off, onReturn: off }, changed: ids => announceRosterCells('user-1', ids),
    people: async () => {}, heard: async () => {}, store: async () => {}, moved: vi.fn(), unnamed: vi.fn(),
  });
  const unbind = bindRosters('user-1', rosters);
  return { rosters, dispose: async () => {
    await act(async () => unbind());
    rosters.stop();
    clock.clear();
  } };
}

it('waits for other groups, retries failed rosters together and requires an explicit confirmation after recovery', async () => {
  harness = createReactHarness();
  const first = Promise.withResolvers<unknown>();
  const retry = Promise.withResolvers<unknown>();
  const read = vi.fn<(ids: readonly string[]) => Promise<unknown>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  const table = createCellTable('user-1');
  table.write([{ kind: 'stood', channel: 'user:user-1' }]);
  listGroups(table, 3);
  const source = rosterSource(table, read);
  const ui = reviewGroupModel();
  try {
    await ui.draw('ready');
    expect(ui.confirm().disabled).toBe(true);
    expect(ui.review().textContent).toContain('Checking which other groups');
    await until('first batch of group rosters', () => read.mock.calls.length === 1);
    await act(async () => first.reject(new Error('unavailable rosters')));
    await until('review shows roster retry', () => !!ui.retry());
    expect(ui.review().textContent).toContain('incomplete');
    await act(async () => ui.confirm().click());
    expect(ui.apply).not.toHaveBeenCalled();
    expect(ui.onClose).not.toHaveBeenCalled();
    await act(async () => ui.retry().click());
    await until('one new batch after retry', () => read.mock.calls.length === 2);
    expect(read.mock.calls[1]![0]).toEqual(['g-0', 'g-1', 'g-2']);
    expect(ui.refreshChats).not.toHaveBeenCalled();
    expect(ui.confirm().disabled).toBe(true);
    expect(ui.review().textContent).toContain('Checking which other groups');
    // The third room is answered without a seat. It is not a pending read.
    const rooms = ['g-0', 'g-1'].map(chat_id => ({ complete: true, chat_id, roster_v: 1, seats: [['writer', null, 'agent', null, null, 0, 0]] }));
    await act(async () => retry.resolve({ complete: true, rooms, people: [] }));
    await until('recovered membership drawn', () => !!ui.review().textContent?.includes('Also in Group 1'));
    expect(ui.review().textContent).not.toContain('Group 2');
    expect(ui.confirm().disabled).toBe(false);
    expect(ui.apply).not.toHaveBeenCalled();
    await ui.draw('ready', false);
    expect(ui.confirm().disabled).toBe(true);
    await ui.draw('ready');
    await act(async () => ui.confirm().click());
    expect(ui.apply).toHaveBeenCalledTimes(1);
    expect(ui.onClose).toHaveBeenCalledTimes(1);
  } finally { await source.dispose(); }
});

it('requires a whole list after disk restore and rechecks a held roster at click time', async () => {
  harness = createReactHarness();
  const old = createCellTable('user-1');
  listGroups(old, 1);
  const table = createCellTable('user-1');
  table.restore(old.all(), new Map(['g-0', 'g-1'].map(id =>
    [rosterKey(id), restoredRoster({ chat_id: id, v: 1, seats: [] })])));
  table.write([{ kind: 'stood', channel: 'user:user-1' }]);
  const answer = (ids: readonly string[], v: number) => ({ complete: true, people: [],
    rooms: ids.map(chat_id => ({ complete: true, chat_id, roster_v: v,
      seats: v === 1 ? [] : [['writer', null, 'agent', null, null, 0, 0]] })) });
  const newer = Promise.withResolvers<unknown>();
  const read = vi.fn(async (ids: readonly string[]): Promise<unknown> => answer(ids, 1));
  const source = rosterSource(table, read);
  const ui = reviewGroupModel();
  try {
    await ui.draw('ready', true, 1);
    await until('cached A refreshed', () => read.mock.calls.length > 0 && source.rosters.get('g-0')?.v === 1);
    expect(ui.confirm().disabled).toBe(true);
    await act(async () => listGroups(table, 2));
    expect(ui.confirm().disabled).toBe(true); // the view still only has A
    await ui.draw('ready', true, 2);
    await until('whole list and both rooms have replied', () => !ui.confirm().disabled);
    read.mockReturnValueOnce(newer.promise);
    const click = ui.confirm();
    await act(async () => {
      table.write([{ kind: 'fact-owed', key: rosterKey('g-1'), v: '2' }]);
      click.click(); // no React paint between the debt and the click
    });
    expect(ui.apply).not.toHaveBeenCalled();
    expect(ui.confirm().disabled).toBe(true);
    await until('read newer B', () => read.mock.calls.at(-1)?.[0]?.length === 1 && read.mock.calls.at(-1)?.[0]?.[0] === 'g-1');
    await act(async () => newer.reject(new Error('B refresh failed')));
    await until('cached B offers retry', () => !!ui.retry());
    expect(source.rosters.get('g-1')?.v).toBe(1);
    expect(ui.confirm().disabled).toBe(true);
    // A reply older than the announced version is still incomplete.
    const attempts = read.mock.calls.length;
    await act(async () => ui.retry().click());
    await until('stale successful read still offers retry', () => read.mock.calls.length > attempts && !!ui.retry());
    expect(ui.confirm().disabled).toBe(true);
    read.mockResolvedValueOnce(answer(['g-1'], 2));
    await act(async () => ui.retry().click());
    await until('new B visible', () => !!ui.review().textContent?.includes('Also in Group 1'));
    expect(read.mock.calls.at(-1)?.[0]).toEqual(['g-1']);
    const review = [...ui.review().querySelectorAll('button')].find(button => button.textContent === 'Review changes')!;
    await act(async () => review.click());
    expect(ui.apply).not.toHaveBeenCalled();
    const current = ui.confirm();
    current.addEventListener('click', () => {
      source.rosters.seated('g-1', 3, []);
    }, { capture: true, once: true });
    await act(async () => current.click());
    expect(source.rosters.get('g-1')?.v).toBe(3);
    expect(ui.apply).not.toHaveBeenCalled();
    const updated = [...ui.review().querySelectorAll('button')].find(button => button.textContent === 'Review changes')!;
    await act(async () => updated.click());
    expect(ui.apply).not.toHaveBeenCalled();
    await act(async () => ui.confirm().click());
    expect(ui.apply).toHaveBeenCalledTimes(1);
  } finally { await source.dispose(); }
});

it('rejects HTTP-only coverage while the user channel is down, then waits for a new whole read', async () => {
  harness = createReactHarness();
  const table = createCellTable('user-1');
  const channel = 'user:user-1';
  table.write([{ kind: 'stood', channel }]);
  listGroups(table, 3);
  const source = rosterSource(table, async () => ({ complete: true, rooms: [], people: [] }));
  const ui = reviewGroupModel();
  try {
    await ui.draw('ready');
    await until('ready before user channel falls', () => !ui.confirm().disabled);
    const click = ui.confirm();
    await act(async () => {
      table.write([{ kind: 'dropped', channel }]);
      click.click();
    });
    expect(ui.apply).not.toHaveBeenCalled();
    expect(ui.confirm().disabled).toBe(true);
    await act(async () => listGroups(table, 3));
    expect(ui.confirm().disabled).toBe(true);
    await act(async () => { table.write([{ kind: 'stood', channel }]); });
    expect(ui.confirm().disabled).toBe(true);
    await act(async () => listGroups(table, 3));
    await until('whole read after reconnect', () => !ui.confirm().disabled);
    expect(ui.apply).not.toHaveBeenCalled();
  } finally { await source.dispose(); }
});

it('also blocks on the group list itself and retries that list when it failed', async () => {
  harness = createReactHarness();
  const ui = reviewGroupModel();
  await ui.draw('loading');
  expect(ui.confirm().disabled).toBe(true);
  await ui.draw('error');
  expect(ui.confirm().disabled).toBe(true);
  await act(async () => ui.retry().click());
  expect(ui.refreshChats).toHaveBeenCalledTimes(1);
  expect(ui.apply).not.toHaveBeenCalled();
});

it('mounts a window of the sidebar lines and moves only the arriving line to the top', async () => {
  await page.viewport(1000, 800);
  harness = createReactHarness();
  // the sidebar's one scroller (@@@sidebar-single-scroller)
  harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
  await render(groups);
  await until('the first lines rendered', () => mounted()[0] === 'g-0');
  expect(mounted().length, 'only the lines around the visible part are mounted').toBeLessThan(40);

  const inserted: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node instanceof HTMLElement) for (const row of [node, ...node.querySelectorAll<HTMLElement>('[data-chat-row]')]) if (row.dataset.chatRow) inserted.push(row.dataset.chatRow);
    }
  });
  observer.observe(harness.container, { childList: true, subtree: true });
  // a message to the 120th conversation: it becomes the most recent one
  await render(groups.map((group) => group.id === 'g-120' ? { ...group, last_message_at: new Date().toISOString(), last_message_preview: 'new' } : group));
  await until('the conversation moved to the top', () => mounted()[0] === 'g-120');
  observer.disconnect();
  expect(inserted.length, `inserted lines: ${inserted.join(', ')}`).toBeLessThanOrEqual(2);
  expect(inserted).toContain('g-120');
});

it('places existing rows and the list spacer immediately when a new row arrives with reduced motion', async () => {
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    harness = createReactHarness();
    harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
    await render(groups.slice(1, 2));
    await until('the existing row is mounted', () => mounted()[0] === 'g-1');
    const agent = contactWithProfile({ type: 'agent', id: 'agent-1', display_name: 'Writer', device_id: 'host' });
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'sidebar' }),
      { chat: { chats: groups.slice(0, 2), activeChatId: null }, contacts: { contacts: [agent] } });
    await until('the new row is first', () => mounted().join() === 'g-0,g-1');

    const first = harness.container.querySelector<HTMLElement>('[data-chat-row="g-0"]')!;
    const second = harness.container.querySelector<HTMLElement>('[data-chat-row="g-1"]')!;
    const movedLine = second.closest<HTMLElement>('[data-index]')!;
    expect(getComputedStyle(movedLine).transitionProperty).toBe('none');
    expect(getComputedStyle(movedLine.parentElement!).transitionProperty).toBe('none');
    expect(second.getBoundingClientRect().top).toBeGreaterThanOrEqual(first.getBoundingClientRect().bottom);
  } finally {
    await cdp().send('Emulation.setEmulatedMedia', { features: [] });
  }
});

it('one tray spans the pinned rows even when its last row is outside the mounted window', async () => {
  harness = createReactHarness();
  const host = harness.container;
  host.dataset.region = 'sidebar-scroll';
  host.style.cssText = 'width: 320px; height: 360px; overflow-y: auto; padding-top: 5px;';
  const tray = () => host.querySelector<HTMLElement>('[data-pinned-tray]');
  const pin = (count: number) => render(groups.map((group, index) => ({ ...group, is_pinned: index < count })));
  await pin(100);
  await until('the tray extends beyond the viewport', () => (tray()?.offsetHeight ?? 0) > host.clientHeight);
  expect(mounted().length).toBeLessThan(100);
  await pin(1);
  const line = () => host.querySelector<HTMLElement>('[data-tray-line="last"]');
  await until('the tray follows the one remaining pin', () => !!line() && tray()?.getBoundingClientRect().bottom === line()?.getBoundingClientRect().bottom);
  expect(tray()!.getBoundingClientRect().top).toBeCloseTo(host.getBoundingClientRect().top);
  expect(getComputedStyle(tray()!).pointerEvents).toBe('none');
  await pin(0);
  expect(tray()).toBeNull();
});

it('orders a restored agent by the time its task carries, flashes it, and keeps the place without this window remembering', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width:320px;height:600px;overflow-y:auto';
  const dm = (id: string) => chat({ id, kind: 'dm', peer_user_id: id, last_message_at: new Date(base - 10000000).toISOString(), last_message_preview: id });
  const chats = [{ ...groups[0], is_pinned: true }, ...groups.slice(1, 8), { ...groups[8], marked_unread: true }, dm('first'), dm('second')];
  publishSidebarChatView({ focusedChatId: null, groups: [], oneList: true });
  publishDirectoryDevices([device('host', [], { is_online: true })]);
  // What a restore is in data: the task's own row says it was touched just now.
  const restored: SessionpageSessionSummary[] = [];
  const bringBack = (sessionId: string, agentUserId: string) => {
    restored.push({ conversationId: sessionId, projectId: 'p', title: agentUserId, agent: { userId: agentUserId },
      lastInteractedAt: new Date(Date.now()).toISOString() } as SessionpageSessionSummary);
    updateDeviceSessions('host', { projects: [], sessions: [...restored], cached: false, loading: false, error: null });
  };
  try {
    await render(chats);
    await until('initial chat rows', () => mounted().includes('first'));
    const dialog = createReactHarness();
    let restore!: ReturnType<typeof useRecordRestore>;
    const ArchiveDialog = () => {
      restore = useRecordRestore();
      return null;
    };
    try {
      await dialog.render(createNode(ArchiveDialog));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      await act(async () => { bringBack('s1', 'first'); restore({ sessionId: 's1', agentUserId: 'first' }); });
      await until('first row rises with dialog still open', () => mounted()[1] === 'first');
      const flash = harness.container.querySelector('[data-chat-row="first"]')?.closest('[data-restored-agent]');
      expect(flash?.classList.contains('msg-src-flash')).toBe(true);
      expect(getComputedStyle(flash!).animationDuration).toBe('1.5s');
      await act(async () => {
        vi.advanceTimersByTime(500);
        bringBack('s2', 'second');
        restore({ sessionId: 's2', agentUserId: 'second' });
      });
      await until('second row rises before closing', () => mounted()[1] === 'second');
      expect(mounted().slice(0, 5)).toEqual(['g-0', 'second', 'first', 'g-1', 'g-2']);
      expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(2);
    } finally {
      dialog.cleanup({ keepReads: true });
    }
    expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(2);
    expect(mounted().slice(0, 5)).toEqual(['g-0', 'second', 'first', 'g-1', 'g-2']);
    await act(async () => { vi.advanceTimersByTime(999); });
    expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(2);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(0);
    vi.useRealTimers();
    await render(chats.map(row => row.id === 'g-4' ? { ...row, last_message_at: new Date(Date.now() + 1000).toISOString() } : row));
    await until('new activity above restored', () => mounted()[1] === 'g-4');
    expect(mounted().slice(2, 4)).toEqual(['second', 'first']);
  } finally {
    vi.useRealTimers();
    await act(async () => { publishSidebarChatView({ focusedChatId: null, groups: [] }); removeDeviceSessions('host'); publishDirectoryDevices([]); });
  }
});

const task = (sessionId: string, time: number) => ({ sessionId, agentUserId: null, title: sessionId, time, lit: false, open: () => {}, menu: () => null });
const lines = () => [...harness.container.querySelectorAll<HTMLElement>('[data-chat-row]')]
  .sort((left, right) => left.getBoundingClientRect().top - right.getBoundingClientRect().top).map((row) => row.dataset.chatRow);

it('puts a task among the conversations without breaking joined rows apart, and holds it still under the pointer', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
  publishSidebarChatView({ focusedChatId: null, oneList: true, groups: [{ members: ['chat:g-0', 'chat:g-2'], onScreen: true }] });
  publishSidebarTasks([task('t', base - 30_000)]);
  try {
    await render(groups.slice(0, 3));
    await until('the rows', () => mounted().length === 4);
    expect(lines()).toEqual(['g-0', 'g-2', 'task:t', 'g-1']);
    const list = harness.container.querySelector<HTMLElement>('[data-chat-row]')!;
    await act(async () => { list.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })); });
    await render([groups[0]!, { ...groups[1]!, last_message_at: new Date(base + 1000).toISOString() }, groups[2]!]);
    expect(lines()).toEqual(['g-0', 'g-2', 'task:t', 'g-1']);
  } finally {
    await act(async () => { publishSidebarTasks([]); publishSidebarChatView({ focusedChatId: null, groups: [], oneList: false }); });
  }
});

it('draws my tasks while the chat list is still loading', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
  publishSidebarChatView({ focusedChatId: null, oneList: true, groups: [] });
  publishSidebarTasks([task('t', base)]);
  try {
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'sidebar' }),
      { chat: { chats: [], activeChatId: null, loadingChats: true } });
    await until('the task row', () => mounted().length === 1);
  } finally {
    await act(async () => { publishSidebarTasks([]); publishSidebarChatView({ focusedChatId: null, groups: [], oneList: false }); });
  }
});

it.each([['with no task', false], ['with a task', true]])('keeps joined rows together when rows are joined while the pointer holds the list: %s', async (_name, withTask) => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
  publishSidebarChatView({ focusedChatId: null, oneList: true, groups: [] });
  publishSidebarTasks(withTask ? [task('t', base - 30_000)] : []);
  const boxed = () => [...harness.container.querySelectorAll<HTMLElement>('[data-chat-row]')]
    .sort((left, right) => left.getBoundingClientRect().top - right.getBoundingClientRect().top).map((row) => `${row.dataset.chatRow}${row.dataset.join ? ':' + row.dataset.join : ''}`);
  try {
    await render(groups.slice(0, 4));
    await until('the rows', () => mounted().length === (withTask ? 5 : 4));
    const row = harness.container.querySelector<HTMLElement>('[data-chat-row]')!;
    await act(async () => { row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })); });
    await act(async () => publishSidebarChatView({ focusedChatId: null, oneList: true, groups: [{ members: ['chat:g-0', 'chat:g-2'], onScreen: true }] }));
    expect(boxed()).toEqual(['g-0:first', 'g-2:last', ...(withTask ? ['task:t'] : []), 'g-1', 'g-3']);
  } finally {
    await act(async () => { publishSidebarTasks([]); publishSidebarChatView({ focusedChatId: null, groups: [], oneList: false }); });
  }
});
