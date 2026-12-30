// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem, GroupChatSettings } from '@gugu/core/shared/types/chat'
import { compareChatsByActivityDesc } from '@gugu/core/shared/ui/chatModels'
import { ChatListSlotHost } from '../../../../apps/desktop/src/components/ChatListSlotHost'
import { topicsOfChat } from '../../../../apps/desktop/src/components/chat/innerSidebarTopicsModel'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { chatService } from '../../../../apps/desktop/src/lib/chat'
import { confirmConversationAction } from '../../../../apps/desktop/src/lib/confirmDanger'
import { innerSidebarTopicsSlotKey, setInnerSidebarTopicsAll } from '../../../../apps/desktop/src/lib/innerSidebarBridge'
import { readShellSlots } from '../../../../apps/desktop/src/lib/shellSlots'
import { installSessionViewRequestBridge } from '../../../../apps/desktop/src/session/renderer/features/sessions/stores/session-view-requests'
import { SCREEN_CONTENT_DRAG_TYPE } from '../../../../apps/desktop/src/session/renderer/lib/drag-screen-content'
import { chatWindowStub } from '../../../support/chatWindowStub'
import { stubVisibleIntersection } from '../../../support/visibleIntersection'
import { chat, clickElement, createNode, createReactHarness, renderWithAppProviders, typeInto, unread, waitForCondition } from '../../../support/testHarness'

vi.mock('../../../../apps/desktop/src/platform', () => import('../../../support/capacitorPlatformTestDouble'))
vi.mock('../../../../apps/desktop/src/lib/confirmDanger', async (original) => ({
  ...(await original<object>()), confirmConversationAction: vi.fn(),
}))

const NOW = Date.parse('2099-02-01T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString()
// unread(count, calls): `count` unread, of which `calls` call me: agents talking among themselves do not.
const topic = (id: string, daysAgo: number, extra: Partial<ChatItem> = {}) =>
  chat({ id, kind: 'topic', source_chat_id: 'group', name: id, last_message_at: at(daysAgo), ...extra })
const source = chat({ id: 'group', kind: 'group', name: 'Planning' })
// Newest first by activity: t0 … t12; `calls-me` old but calls me; `news` old with unread that nobody addressed to me.
const topics = [
  topic('t3', 3), topic('t0', 0), topic('t6', 6), topic('t1', 1), topic('t5', 5), topic('t2', 2), topic('t4', 4),
  topic('t9', 9), topic('t7', 7), topic('t12', 12), topic('t8', 8), topic('t11', 11), topic('t10', 10),
  topic('calls-me', 30, unread(3, 1)),
  topic('news', 20, unread(2, 0)),
  topic('archived', 0, { status: 'archived' }),
  chat({ id: 'other', kind: 'topic', source_chat_id: 'another-group', name: 'Elsewhere', last_message_at: at(0) }),
]
const ids = (list: readonly ChatItem[]) => list.map((item) => item.id)
// The shell's topic slot sits in a scroller (the topic viewport, or the column's when All spreads them): the rows mount
// only the window of it they fill (@@@topic-rows-window).
const topicSlot = () => {
  const scroller = document.body.appendChild(document.createElement('div'))
  scroller.style.overflowY = 'auto'
  scroller.setAttribute('data-growing-list', '')
  return scroller.appendChild(document.createElement('div'))
}

describe('which topics the inner sidebar shows', () => {
  it("lists only this chat's topics, newest activity first, without archived ones", () => {
    expect(ids(topicsOfChat(topics, 'group'))).toEqual(['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10', 't11', 't12', 'news', 'calls-me'])
  })

  it('reading an unread topic does not move it', () => {
    const sorted = topicsOfChat(topics, 'group')
    const read = topics.map(row => ({ ...row, ...unread(0) }))
    expect(ids(topicsOfChat(read, 'group'))).toEqual(ids(sorted))
    expect(ids(sorted)).toEqual(ids([...sorted].sort(compareChatsByActivityDesc)))
  })

  it('a pinned topic goes above every unpinned one, however old, and back to its place when unpinned', () => {
    const pinned = topics.map((row) => (row.id === 't6' || row.id === 'calls-me' ? { ...row, is_pinned: true } : row))
    expect(ids(topicsOfChat(pinned, 'group'))).toEqual(['t6', 'calls-me', 't0', 't1', 't2', 't3', 't4', 't5', 't7', 't8', 't9', 't10', 't11', 't12', 'news'])
    const unpinned = pinned.map((row) => ({ ...row, is_pinned: false }))
    expect(ids(topicsOfChat(unpinned, 'group'))).toEqual(['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10', 't11', 't12', 'news', 'calls-me'])
  })
})

describe('the inner sidebar topics slot', () => {
  let harness: ReturnType<typeof createReactHarness>
  const openChat = vi.fn()
  const confirm = vi.mocked(confirmConversationAction)
  const groupSettings = (canManage: boolean) => ({
    id: source.id, my_role: canManage ? 'admin' : 'member', can_manage: canManage, can_archive_topic: false,
  } as GroupChatSettings)
  beforeEach(() => {
    harness = createReactHarness()
    openChat.mockReset()
    confirm.mockReset()
    vi.spyOn(chatService, 'getGroupChatSettings').mockResolvedValue(groupSettings(false))
    installSessionViewRequestBridge(window, { openChat, returnToChat: vi.fn() })
    setInnerSidebarTopicsAll(null)
  })
  afterEach(() => {
    act(() => readShellSlots()?.setSlot(innerSidebarTopicsSlotKey('group', 'b'), null))
    harness.cleanup()
  })
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-inner-sidebar-topics] [data-topic-row]')).map((row) => row.dataset.topicRow)

  it('reads an unread topic\'s cursors once its row is shown and starts its read before opening the pane, never for a row action', async () => {
    stubVisibleIntersection()
    const start = vi.fn()
    const prepareUnread = vi.fn(() => start)
    const conversations = { ...chatWindowStub().conversations, prepareUnread }
    const pinChat = vi.fn(async () => {})
    const recent = topics.map((row) => (row.id === 'news' ? { ...row, last_message_at: at(0.5) } : row))
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...recent], conversations, pinChat } })
    const slot = topicSlot()
    try {
      await act(async () => readShellSlots()!.setSlot(innerSidebarTopicsSlotKey('group', 'b'), slot))
      const item = slot.querySelector<HTMLElement>('[data-topic-row="news"]')!
      await waitForCondition(() => prepareUnread.mock.calls.length > 0, 'the unread topic row did not read ahead')
      // Only unread rows read ahead, and reading ahead asks the server nothing.
      expect(prepareUnread.mock.calls).toEqual([['news'], ['calls-me']])
      expect(start).not.toHaveBeenCalled()
      const pin = item.closest('[role="listitem"]')!.querySelector<HTMLElement>(`button[aria-label="${i18n.t('chatList.pin', { ns: 'messaging' })}"]`)!
      await clickElement(pin)
      expect(pinChat).toHaveBeenCalledWith('news', true)
      expect(start).not.toHaveBeenCalled()
      await clickElement(item)
      expect(start).toHaveBeenCalledTimes(1)
      expect(start.mock.invocationCallOrder[0]).toBeLessThan(openChat.mock.invocationCallOrder[0]!)
      expect(openChat).toHaveBeenCalledExactlyOnceWith('news', false)
    } finally { slot.parentElement!.remove(); vi.unstubAllGlobals() }
  })

  it('draws level one into the slot (All expands every topic in place, with search; Back folds it) and opens a topic the existing way', async () => {
    // The two unread topics had activity just after t0, so level one shows them (in activity order) and their marks.
    const recent = topics.map((row) => (row.id === 'news' ? { ...row, last_message_at: at(0.5) } : row.id === 'calls-me' ? { ...row, last_message_at: at(0.6) } : row))
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...recent] }, contacts: {} })
    const slot = topicSlot()
    await act(async () => readShellSlots()!.setSlot(innerSidebarTopicsSlotKey('group', 'b'), slot))
    expect(rows()).toEqual(ids(topicsOfChat(recent, 'group')))
    // Under its own group a row leads with a #, not with that group's face again.
    expect(slot.querySelectorAll('[data-topic-hash]')).toHaveLength(rows().length)
    expect(slot.querySelector('[data-group-face], [data-topic-face]')).toBeNull()
    // #2548 a topic that calls me (3 unread, 1 addressed) says 「@1」 in red; one with news that does not call me (2 unread,
    // 0 addressed) only wears the grey dot, without a number; one with nothing new wears nothing.
    const mark = (id: string) => {
      const chip = slot.querySelector(`[data-topic-row="${id}"]`)?.closest('[role="listitem"]')?.querySelector<HTMLElement>('[data-slot="chip"]')
      return chip && { text: chip.textContent, tone: chip.dataset.tone, shape: chip.dataset.shape, label: chip.getAttribute('aria-label') }
    }
    expect(mark('calls-me')).toEqual({ text: '@1', tone: 'danger', shape: 'count', label: null })
    expect(mark('news')).toEqual({ text: '', tone: undefined, shape: 'dot', label: expect.any(String) })
    expect(mark('t0')).toBeNull()

    await act(async () => setInnerSidebarTopicsAll('group'))
    expect(rows(), 'All expands every topic in the column itself').toHaveLength(topicsOfChat(topics, 'group').length)
    expect(slot.querySelector('[data-slot="search-field"]'), 'with a search box over the names').not.toBeNull()
    await act(async () => setInnerSidebarTopicsAll(null))
    expect(rows()).toEqual(ids(topicsOfChat(recent, 'group')))
    expect(slot.querySelector('[data-slot="search-field"]')).toBeNull()

    await clickElement(slot.querySelector('[data-topic-row="t1"]') as HTMLElement)
    expect(openChat).toHaveBeenCalledWith('t1', false)
    slot.parentElement!.remove()
  })

  it('a topic opens in a window of its own from its row menu; a click still opens it here (design 12-02)', async () => {
    const openChatInWindow = vi.fn()
    installSessionViewRequestBridge(window, { openChat, returnToChat: vi.fn(), openChatInWindow })
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...topics] }, contacts: {} })
    const slot = topicSlot()
    await act(async () => readShellSlots()!.setSlot(innerSidebarTopicsSlotKey('group', 'b'), slot))
    const row = slot.querySelector('[data-topic-row="t1"]')!.closest('[role="listitem"]') as HTMLElement
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })) })
    // Its 更多 holds this one row only, so MenuFold draws it in the menu itself.
    await clickElement(document.querySelector('[data-testid="conversation-row-open-window"]') as HTMLElement)
    expect(openChatInWindow).toHaveBeenCalledWith('t1')
    expect(openChat, 'the menu item opens no copy here').not.toHaveBeenCalled()
    await clickElement(slot.querySelector('[data-topic-row="t2"]') as HTMLElement)
    expect(openChat).toHaveBeenCalledWith('t2', false)
    slot.parentElement!.remove()
  })

  it('opens no window on a double-click (people set it off by accident)', async () => {
    const openChatInWindow = vi.fn()
    installSessionViewRequestBridge(window, { openChat, returnToChat: vi.fn(), openChatInWindow })
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...topics] }, contacts: {} })
    const slot = topicSlot()
    await act(async () => readShellSlots()!.setSlot(innerSidebarTopicsSlotKey('group', 'b'), slot))
    try {
      const row = slot.querySelector('[data-topic-row="t1"]')!.closest('[role="listitem"]') as HTMLElement
      await clickElement(slot.querySelector('[data-topic-row="t1"]') as HTMLElement)
      expect(openChat).toHaveBeenCalledWith('t1', false)
      await act(async () => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })) })
      expect(openChatInWindow).not.toHaveBeenCalled()
    } finally { slot.parentElement!.remove() }
  })

  it('routes a standalone column to its own window and passes that origin when detaching a topic', async () => {
    const openChatWithinWindow = vi.fn()
    const openChatInWindow = vi.fn()
    installSessionViewRequestBridge(window, {
      openChat, returnToChat: vi.fn(), openChatInWindow, openChatWithinWindow,
      windowChatId: () => 't1', subscribeWindowContent: () => () => {},
    })
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...topics] }, contacts: {} })
    const slot = topicSlot()
    const key = innerSidebarTopicsSlotKey('group', 'window:w1')
    try {
      await act(async () => readShellSlots()!.setSlot(key, slot))
      const row = slot.querySelector('[data-topic-row="t1"]')!.closest('[role="listitem"]') as HTMLElement
      await clickElement(slot.querySelector('[data-topic-row="t1"]') as HTMLElement)
      expect(openChatWithinWindow).toHaveBeenCalledExactlyOnceWith('w1', 't1')
      expect(openChat).not.toHaveBeenCalled()
      await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })) })
      await clickElement(document.querySelector('[data-testid="conversation-row-open-window"]') as HTMLElement)
      expect(openChatInWindow).toHaveBeenCalledExactlyOnceWith('t1', 'w1')
    } finally {
      await act(async () => readShellSlots()!.setSlot(key, null))
      slot.parentElement!.remove()
    }
  })

  it('pins a topic independently of whether the viewer can close it', async () => {
    const pinChat = vi.fn(async () => {})
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...topics], pinChat } })
    const slot = topicSlot()
    try {
      await act(async () => readShellSlots()!.setSlot(innerSidebarTopicsSlotKey('group', 'b'), slot))
      const row = slot.querySelector('[data-topic-row="t1"]')!.closest('[role="listitem"]')!
      const pin = row.querySelector<HTMLElement>(`button[aria-label="${i18n.t('chatList.pin', { ns: 'messaging' })}"]`)!
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      pin.dispatchEvent(press)
      expect(press.defaultPrevented).toBe(true)
      await clickElement(pin)
      expect(pinChat).toHaveBeenCalledWith('t1', true)
      expect(row.querySelectorAll('button')).toHaveLength(2)
      expect(openChat).not.toHaveBeenCalled()
      expect(confirm).not.toHaveBeenCalled()
    } finally {
      slot.parentElement!.remove()
    }
  })

  it('ranks exact and pinyin topic matches and opens the chosen topic beside the current one', async () => {
    const names = [topic('review', 0, { name: '设计评审' }), topic('design', 1, { name: '设计' })]
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...topics, ...names] } })
    const slot = topicSlot()
    try {
      await act(async () => readShellSlots()!.setSlot(innerSidebarTopicsSlotKey('group', 'b'), slot))
      await act(async () => setInnerSidebarTopicsAll('group'))
      const search = slot.querySelector<HTMLInputElement>('input')
      if (!search) throw new Error('Expanded topic search did not render')

      await typeInto(search, 'sheji')
      expect(rows()).toEqual(['review', 'design'])
      await typeInto(search, '设计')
      expect(rows()).toEqual(['design', 'review'])
      await typeInto(search, '  T10  ')
      expect(rows()).toEqual(['t10'])
      await act(async () => {
        slot.querySelector('[data-topic-row="t10"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
      })
      expect(openChat).toHaveBeenCalledExactlyOnceWith('t10', true)

      await typeInto(search, 'missing topic')
      expect(rows()).toEqual([])
      expect(slot.textContent).toContain(i18n.t('history.empty.searchTopics', { ns: 'messaging' }))
    } finally {
      await act(async () => setInnerSidebarTopicsAll(null))
      slot.parentElement!.remove()
    }
  })

  it('gives source group managers the existing topic confirmation and close action', async () => {
    vi.mocked(chatService.getGroupChatSettings).mockResolvedValue(groupSettings(true))
    const deleteChat = vi.fn(async () => {})
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...topics], deleteChat } })
    const slot = topicSlot()
    try {
      await act(async () => readShellSlots()!.setSlot(innerSidebarTopicsSlotKey('group', 'b'), slot))
      const row = slot.querySelector('[data-topic-row="t1"]')!.closest('[role="listitem"]')!
      const close = () => row.querySelector<HTMLElement>(`button[aria-label="${i18n.t('chatList.closeTopic', { ns: 'messaging' })}"]`)
      await waitForCondition(() => close() !== null, 'Manager did not get the Close topic action')
      confirm.mockResolvedValueOnce(false)
      await clickElement(close()!)
      expect(deleteChat).not.toHaveBeenCalled()
      confirm.mockResolvedValueOnce(true)
      await clickElement(close()!)
      expect(confirm).toHaveBeenLastCalledWith('delete-chat', 'topic', 't1')
      expect(deleteChat).toHaveBeenCalledExactlyOnceWith('t1')
      expect(openChat).not.toHaveBeenCalled()
      expect(chatService.getGroupChatSettings).toHaveBeenCalledExactlyOnceWith('group')
    } finally {
      slot.parentElement!.remove()
    }
  })

  it('a topic row drags into the chat area as the topic itself, with the chat list topic sub-row payload', async () => {
    await renderWithAppProviders(harness, createNode(ChatListSlotHost, {}), { chat: { chats: [source, ...topics] }, contacts: {} })
    const slot = topicSlot()
    await act(async () => readShellSlots()!.setSlot(innerSidebarTopicsSlotKey('group', 'b'), slot))
    const button = slot.querySelector<HTMLElement>('[data-topic-row="t1"]')!
    // The row's button must not swallow mousedown, or the browser never starts a native drag.
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    button.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(false)

    const row = button.closest<HTMLElement>('[draggable="true"]')!
    expect(row.getAttribute('role')).toBe('listitem')
    const setData = vi.fn()
    const dragImage = vi.fn()
    const start = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(start, 'dataTransfer', { value: { setData, setDragImage: dragImage, effectAllowed: 'all', types: [] } })
    await act(async () => { row.dispatchEvent(start) })
    expect(setData).toHaveBeenCalledWith(SCREEN_CONTENT_DRAG_TYPE, JSON.stringify({ kind: 'chat', chatId: 't1', title: 't1' }))
    expect(dragImage).toHaveBeenCalledTimes(1)
    await act(async () => { row.dispatchEvent(new Event('dragend', { bubbles: true })) })
    slot.parentElement!.remove()
  })
})
