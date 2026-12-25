// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentDisplayStatus, GroupChatSettings } from '@gugu/core/shared/types/chat'
import { chatService } from '../../../apps/desktop/src/lib/chat'
// The task workspace's stores import each other in a cycle that only resolves when app-state loads first, as the app's
// own entry does; importing ChatListPanel alone would enter it through sidebar-store.
import '@renderer/lib/stores/app-state'
import { ChatListPanel } from '../../../apps/desktop/src/components/ChatListPanel'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { chat, clickElement, createNode, createReactHarness, displayIdentity, renderWithAppProviders, typeInto, unread } from '../../support/testHarness'
import { bindTestRosters, rosterOf } from '../../support/rosterCells'

const state = vi.hoisted(() => ({ canDissolve: true, sessions: [] as SessionpageSessionSummary[], statuses: {} as Record<string, AgentDisplayStatus>, read: vi.fn(async (_input: { chats: { id: string }[] }) => ({ failedChats: 0 })), select: vi.fn(), open: vi.fn(async () => {}) }))
vi.mock('../../../apps/desktop/src/lib/chatUnreadLocator', async original => ({ ...await original<typeof import('../../../apps/desktop/src/lib/chatUnreadLocator')>(), markChatsRead: state.read }))
vi.mock('../../../apps/desktop/src/platform', () => import('../../support/capacitorPlatformTestDouble'))
vi.mock('../../../apps/desktop/src/hooks/useAgentDisplayStatus', async () => ({
  ...await import('../../support/agentDisplayStatusTestDouble'),
  useAgentDisplayStatuses: () => state.statuses,
}))
vi.mock('../../../apps/desktop/src/store/devicesContext', () => ({
  useDevicesStore: () => ({ devices: [{ device_id: 'mac', is_online: true }] }),
}))
vi.mock('../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory', async original => ({
  ...await original<typeof import('../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory')>(),
  useLiveDeviceSessions: () => ({ mac: { projects: [], sessions: state.sessions, cached: false, loading: false, error: null } }),
}))
vi.mock('@renderer/lib/ipc', () => ({ events: { on: vi.fn() }, rpc: {}, onMachineEvent: () => () => undefined }))

// jsdom has no layout: give the document (the sidebar list's scroller here) a window's height, so the sidebar's
// virtualized conversation lines (@@@sidebar-chat-window) mount the lines that would fit, as on screen.
beforeEach(() => {
  for (const [key, value] of [['offsetHeight', 900], ['offsetWidth', 1024]] as const) Object.defineProperty(document.documentElement, key, { configurable: true, get: () => value })
})

let h: ReturnType<typeof createReactHarness>
beforeEach(() => {
  h = createReactHarness(); state.statuses = {}; state.sessions = []; state.canDissolve = true; vi.clearAllMocks()
  vi.spyOn(chatService, 'getGroupChatSettings').mockImplementation(async id => ({
    id, creator_user_id: 'user-1', name: 'Planning', status: 'active', group_prompt: null,
    default_agent_type: null, description: null, max_members: 100, allow_member_invite: false,
    invite_link_enabled: false, agent_join_approval: false, join_mode: 'approval',
    avatar_url: null, is_discoverable: false, agent_flood_threshold: null, agent_flood_threshold_effective: 5,
    my_role: 'owner', can_manage: true, can_dissolve: state.canDissolve, can_archive_topic: false,
  } satisfies GroupChatSettings))
})
afterEach(() => { vi.useRealTimers(); h.cleanup() })
const source = chat({ id: 'group', kind: 'group', name: 'Planning', ...unread(2) })
const topic = chat({ id: 'task-topic', kind: 'topic', name: 'Fix login', source_chat_id: source.id, ...unread(8) })
const orphan = chat({ id: 'orphan-topic', kind: 'topic', name: 'Older task', source_chat_id: 'archived', ...unread(4) })
const render = (mobile: boolean, chats = [source, topic, orphan]) => renderWithAppProviders(h, createNode(ChatListPanel, { mobile, activeTab: 'chats', placement: mobile ? 'page' : 'sidebar' }), { chat: { chats, setActiveChatId: state.select, openUnreadChat: state.open }, contacts: {} })
it.each(['🚀', '!!!'])('keeps a hidden conversation out of an unmatched %s search', async query => {
  const hidden = chat({ id: 'hidden', kind: 'dm', hidden: true, name: 'Private', peer_user_id: 'friend', last_message_at: '2026-06-04T00:00:00Z' })
  await renderWithAppProviders(h, createNode(ChatListPanel, { mobile: false }), { chat: { chats: [source, hidden] }, contacts: {} })
  const search = h.container.querySelector<HTMLInputElement>('[data-testid=chat-list-search-input]')!
  const ids = () => [...h.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map(el => el.dataset.chatRow)
  expect(ids()).toEqual(['group'])
  await typeInto(search, 'Private!')
  expect(ids()).toEqual(['hidden'])
  await typeInto(search, query)
  expect(ids()).toEqual([])
  await typeInto(search, '')
  expect(ids()).toEqual(['group'])
})

it('ranks desktop conversation names and retains preview and pinyin matches without exposing topic rows', async () => {
  const chats = [
    { ...source, id: 'contains', name: '设计评审', last_message_at: '2026-06-05T00:00:00Z' },
    { ...source, id: 'exact', name: '设计', last_message_at: '2026-06-04T00:00:00Z' },
    { ...source, id: 'preview', name: 'Studio', last_message_preview: 'Review pending' },
    { ...topic, name: '设计' },
  ]
  await renderWithAppProviders(h, createNode(ChatListPanel, { mobile: false }), { chat: { chats }, contacts: {} })
  const search = h.container.querySelector<HTMLInputElement>('[data-testid=chat-list-search-input]')!
  const ids = () => [...h.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map(el => el.dataset.chatRow)
  await typeInto(search, '设计')
  expect(ids()).toEqual(['exact', 'contains'])
  await typeInto(search, 'sheji')
  expect(ids()).toEqual(['contains', 'exact'])
  await typeInto(search, 'pending')
  expect(ids()).toEqual(['preview'])
})

const row = () => h.container.querySelector<HTMLElement>('[data-chat-row="group"]')!

it('phone shows one source row, aggregates topic unread, and updates after reading a topic', async () => {
  await render(true)
  expect([...h.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map(el => el.dataset.chatRow)).toEqual(['group'])
  expect(row().textContent).toContain('10')
  expect(row().querySelectorAll('.gg-list-row-line')).toHaveLength(1)
  // The count sits on the avatar's top-right corner (AvatarUnread), not at the row end.
  expect(row().querySelector('.gg-avatar-unread-mark')?.textContent).toBe('10')
  expect(row().querySelector('.gg-list-row-trailing')).toBeNull()
  expect(h.container.querySelector('[data-topic-subrow]')).toBeNull()
  await render(true, [source, { ...topic, ...unread(0) }, orphan])
  expect(row().textContent).not.toContain('10')
  expect(row().querySelectorAll('.gg-list-row-line')).toHaveLength(1)
  expect(row().textContent).toContain('2')
  expect(source.calls).toBe(2)
})

it.each([true, false])('shows a manual 1 without a jump target, replaced by the true count (mobile: %s)', async mobile => {
  const marked = { ...source, ...unread(0), marked_unread: true }
  await render(mobile, [marked])
  const badge = () => row().querySelector('.gg-avatar-unread-mark')
  expect(badge()?.textContent).toBe('1')
  expect(badge()?.getAttribute('data-tone')).toBe('danger')
  expect(badge()?.getAttribute('aria-label')).toBe('已设为未读')
  expect(badge()?.closest('a')).toBeNull()
  expect(row().hasAttribute('data-unread-message-id')).toBe(false)
  await render(mobile, [{ ...marked, ...unread(2) }])
  expect(badge()?.textContent).toBe('2')
  await render(mobile, [{ ...source, ...unread(0) }])
  expect(badge()).toBeNull()
})

it('desktop Chats excludes independent tasks even when an older renderer has published them', async () => {
  const target = window as unknown as Record<string, unknown>
  target.__GUGU_SIDEBAR_SESSIONS__ = [{ projectId: 'task-home', sessionId: 'independent', title: 'Independent task', time: Date.now(), group: null, agentUserId: null }]
  try {
    await render(false)
    expect(h.container.querySelector('[data-chat-row="group"]')).not.toBeNull()
    expect(h.container.querySelector('[data-session-line="independent"]')).toBeNull()
    expect(h.container.textContent).not.toContain('Independent task')
  } finally {
    delete target.__GUGU_SIDEBAR_SESSIONS__
  }
})

const pointer = (target: Element, type: string, x = 20, pointerType = 'touch') => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { clientX: x, clientY: 40, pointerType })
  target.dispatchEvent(event)
}
async function hold(target: Element) {
  vi.useFakeTimers()
  await act(async () => { pointer(target, 'pointerdown'); vi.advanceTimersByTime(500) })
  const release = new Event('touchend', { bubbles: true, cancelable: true })
  await act(async () => { pointer(target, 'pointerup'); target.dispatchEvent(release) })
  expect(release.defaultPrevented).toBe(true)
  vi.useRealTimers()
}
const readAction = () => document.querySelector<HTMLElement>('[data-testid=conversation-row-mark-read]')!

it('phone group long-press reuses all row actions and marks only the group and descendants without opening it', async () => {
  await render(true)
  await hold(row())
  expect([...document.querySelectorAll('[role=menuitem]')].map(item => item.getAttribute('data-testid'))).toEqual([
    'conversation-row-pin', 'conversation-row-mark-read', 'conversation-row-notifications', 'conversation-row-hide-chat', 'conversation-row-select',
  ])
  expect(state.select).not.toHaveBeenCalled()
  expect(state.open).not.toHaveBeenCalled()
  await clickElement(readAction())
  expect(state.read).toHaveBeenCalledOnce()
  expect(state.read.mock.calls[0][0].chats.map(chat => chat.id)).toEqual(['group', 'task-topic'])
})

it('phone group long-press keeps personal removal when the member cannot dissolve the group', async () => {
  state.canDissolve = false
  await render(true)
  await hold(row())
  expect(document.querySelector('[data-testid=conversation-row-hide-chat]')?.textContent).toContain('从列表隐藏')
  expect(document.querySelector('[data-testid=conversation-row-delete-chat]')).toBeNull()
  expect(chatService.getGroupChatSettings).not.toHaveBeenCalled()
  expect(readAction()).not.toBeNull()
  expect(document.querySelector('[data-testid=conversation-row-pin]')).not.toBeNull()
  expect(state.select).not.toHaveBeenCalled()
})

it('a long press on a read phone row offers a reminder without opening the chat or writing a read receipt', async () => {
  await render(true, [{ ...source, ...unread(0) }, { ...topic, ...unread(0) }])
  await hold(row())
  const action = document.querySelector<HTMLElement>('[data-testid=conversation-row-mark-unread]')!
  expect(action.textContent).toContain('设为未读')
  await clickElement(action)
  expect(state.read).not.toHaveBeenCalled()
  expect(state.open).not.toHaveBeenCalled()
  expect(state.select).not.toHaveBeenCalled()
  expect(document.querySelector('[role=menu]')).toBeNull()
})

it('short tap and a cancelled scroll retain ordinary row behavior', async () => {
  await render(true)
  vi.useFakeTimers()
  await act(async () => {
    pointer(row(), 'pointerdown'); pointer(row(), 'pointerup'); vi.advanceTimersByTime(650)
    pointer(row(), 'pointerdown'); pointer(row(), 'pointermove', 30); vi.advanceTimersByTime(650)
  })
  expect(document.querySelector('[role=menu]')).toBeNull()
  const release = new Event('touchend', { bubbles: true, cancelable: true })
  row().dispatchEvent(release)
  expect(release.defaultPrevented).toBe(false)
  vi.useRealTimers()
  await clickElement(row())
  // A phone's list covers the chat it opens: a tap is always an opening, which selects the chat itself.
  expect(state.open).toHaveBeenCalledWith('group', false)
  expect(state.read).not.toHaveBeenCalled()
})

it('desktop offers mark unread by right click when only other rows are unread', async () => {
  await render(false, [{ ...source, ...unread(0) }, { ...topic, ...unread(0) }, orphan])
  vi.useFakeTimers()
  await act(async () => { pointer(row(), 'pointerdown'); vi.advanceTimersByTime(650) })
  expect(document.querySelector('[role=menu]')).toBeNull()
  vi.useRealTimers()
  await act(async () => row().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 40 })))
  expect(readAction()).toBeNull()
  expect(document.querySelector('[data-testid=conversation-row-mark-unread]')?.textContent).toContain('设为未读')
  expect(document.querySelector('[data-testid=conversation-row-mark-all-read]')).toBeNull()
})

it.each([false, true])('hides an empty owned agent and uses message time on desktop and phone (mobile: %s)', async mobile => {
  const { installOwnedAgentEntry } = await import('../../../apps/desktop/src/lib/ownedAgentConversation')
  const remove = installOwnedAgentEntry({ owns: id => id === 'unused-agent', open: () => true })
  try {
    const empty = chat({ id: 'empty-owned', kind: 'dm', peer_user_id: 'unused-agent', created_at: '2026-10-30T03:48:07Z', last_message_at: null, last_message_preview: null, ...unread(0), is_pinned: false })
    const older = chat({ id: 'older-dm', kind: 'dm', peer_user_id: 'old-peer', last_message_at: '2026-10-29T00:00:00Z', ...unread(99) })
    const newer = chat({ id: 'newer-dm', kind: 'dm', peer_user_id: 'new-peer', last_message_at: '2026-10-30T01:00:00Z', ...unread(0) })
    await renderWithAppProviders(h, createNode(ChatListPanel, { mobile, activeTab: 'chats' }), { chat: { chats: [empty, older, newer], activeChatId: null } })
    expect([...h.container.querySelectorAll('[data-chat-row]')].map(row => row.getAttribute('data-chat-row'))).toEqual(['newer-dm', 'older-dm'])
  } finally { remove() }
})

it.each([false, true])('lists a resolved empty human DM in place before the first message (mobile: %s)', async mobile => {
  const peer = displayIdentity('new-friend', { display_name: '新朋友' })
  const friend = chat({ id: 'new-friend-dm', kind: 'dm', peer_user_id: peer.id, created_at: '2026-12-11T09:00:00Z',
    last_message_at: null, last_message_preview: null, ...unread(0) })
  const earlier = { ...source, id: 'earlier-group', last_message_at: '2026-12-11T08:00:00Z' }
  const later = { ...source, id: 'later-group', last_message_at: '2026-12-11T10:00:00Z' }
  const open = (known: boolean, firstMessage = false) => renderWithAppProviders(h,
    createNode(ChatListPanel, { mobile, placement: mobile ? 'page' : 'sidebar' }), { chat: {
      activeChatId: null, identitiesById: known ? { [peer.id]: peer } : {},
      chats: [earlier, firstMessage ? { ...friend, last_message_at: '2026-12-11T09:01:00Z', last_message_preview: '第一句' } : friend, later],
    } })
  const ids = () => [...h.container.querySelectorAll('[data-chat-row]')].map(row => row.getAttribute('data-chat-row'))
  const friendRow = () => h.container.querySelector('[data-chat-row="new-friend-dm"]')
  await open(false)
  expect(ids()).toEqual(['later-group', 'earlier-group'])
  await open(true)
  expect(ids()).toEqual(['later-group', friend.id, 'earlier-group'])
  expect(friendRow()?.textContent).toContain('还没有消息')
  await open(true, true)
  expect(ids()).toEqual(['later-group', friend.id, 'earlier-group'])
  expect(friendRow()?.textContent).toContain('第一句')
})

it('presents search, notifications, new agent and the add menu once in that order in the phone header', async () => {
  await renderWithAppProviders(h, createNode(ChatListPanel, { mobile: true, onOpenSessionCreate: vi.fn() }), { chat: { chats: [source] }, contacts: {} })
  const actions = h.container.querySelector('[data-phone-root-list="chats"] .gg-pane-actions')!
  expect([...actions.children].map(el => el.getAttribute('data-testid') ?? el.getAttribute('data-notification-slot'))).toEqual([
    'phone-list-search', 'toggle', 'mobile-session-create-action', 'chat-list-plus-button',
  ])
  expect(h.container.querySelectorAll('[data-testid="phone-list-search"]')).toHaveLength(1)
  expect(h.container.querySelector('[data-testid="phone-inbox-filters"]')).toBeTruthy()
})

it('keeps the running filter reversible when the last visible agent goes idle', async () => {
  const dm = chat({ id: 'live-chat', kind: 'dm', peer_user_id: 'worker', last_message_at: '2026-06-05T00:00:00Z' })
  const draw = () => renderWithAppProviders(h, createNode(ChatListPanel, { mobile: true }), {
    chat: { chats: [source, dm], identitiesById: { worker: displayIdentity('worker', { type: 'agent', display_name: 'Worker' }) } },
    contacts: {},
  })
  state.statuses = { worker: 'working' }
  await draw()
  const filter = () => h.container.querySelector<HTMLButtonElement>('[data-testid="phone-running-only"]')
  expect(filter()?.textContent).toContain('1')
  await clickElement(filter()!)
  expect(h.container.querySelector('[data-chat-row="group"]')).toBeNull()
  state.statuses = { worker: 'idle' }
  await draw()
  expect(filter()?.getAttribute('aria-pressed')).toBe('true')
  await clickElement(filter()!)
  expect(h.container.querySelector('[data-chat-row="group"]')).toBeTruthy()
  expect(filter()).toBeNull()
})

it('counts the agents working in private chats and in groups active in the last day, sub-agents included', async () => {
  // `child` was spawned by `lead`'s task, so the task list files it under that task rather than under a group.
  state.sessions = [
    { conversationId: 'lead-task', parentConversationId: null, bornInChatId: 'group', agent: { userId: 'lead' } },
    { conversationId: 'child-task', parentConversationId: 'lead-task', bornInChatId: 'group', agent: { userId: 'child' } },
  ] as SessionpageSessionSummary[]
  const agents = (...ids: string[]) => ({ humans: [], agents: ids.map(id => ({ id, role: 'member' as const, type: 'agent' as const, account_status: 'active' as const, listen_mode: 'active' as const })) })
  const rooms: Record<string, ReturnType<typeof rosterOf>> = {
    group: rosterOf('group', agents('lead', 'child', 'resting')),
    second: rosterOf('second', agents('child')),
    quiet: rosterOf('quiet', agents('resting')),
    silent: rosterOf('silent', agents('overnight')),
  }
  const unbind = bindTestRosters('user-1', id => rooms[id] ?? null, true)
  try {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString()
    const group = { ...source, last_message_at: hoursAgo(1) }
    const second = chat({ id: 'second', kind: 'group', name: 'Release', last_message_at: hoursAgo(23) })
    const quiet = chat({ id: 'quiet', kind: 'group', name: 'Archive', last_message_at: hoursAgo(1) })
    const silent = chat({ id: 'silent', kind: 'group', name: 'Old plans', created_at: hoursAgo(200), last_message_at: hoursAgo(25) })
    const dm = chat({ id: 'solo-chat', kind: 'dm', peer_user_id: 'solo', last_message_at: '2026-06-05T00:00:00Z' })
    state.statuses = { lead: 'working', child: 'working', resting: 'idle', solo: 'working', overnight: 'working' }
    await renderWithAppProviders(h, createNode(ChatListPanel, { mobile: true }), {
      chat: { chats: [group, second, quiet, silent, dm], identitiesById: { solo: displayIdentity('solo', { type: 'agent', display_name: 'Solo' }) } },
      contacts: {},
    })
    const filter = h.container.querySelector<HTMLButtonElement>('[data-testid="phone-running-only"]')!
    expect(filter.textContent).toBe('3')
    await clickElement(filter)
    expect([...h.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map(row => row.dataset.chatRow).sort())
      .toEqual(['group', 'second', 'solo-chat'])
  } finally { unbind() }
})
