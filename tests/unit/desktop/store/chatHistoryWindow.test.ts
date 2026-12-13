import { expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { ChatHistoryWindow, type FetchHistoryPage } from '@/store/chatHistoryWindow'
import { INITIAL_PAGE, OLDER_PAGE } from '@/store/chatMessageWindow'
import { message } from '../../../support/testHarness'

const chatId = 'history'
const row = (seq: number) => message({ id: `m${seq}`, chat_id: chatId, seq })

it('keeps a pending row and a peer arrival during the first latest page', async () => {
  const history = new ChatHistoryWindow()
  const pending = { ...row(-1), is_mine: true }
  history.reset(chatId, [pending])
  const page = Promise.withResolvers<MessageItem[]>()
  const fetchPage = vi.fn<FetchHistoryPage>(() => page.promise)
  const loading = history.load('latest', fetchPage)
  history.update([pending, row(6)])
  page.resolve([row(4), row(5)])
  await expect(loading).resolves.toBe(true)

  expect(fetchPage).toHaveBeenCalledExactlyOnceWith(chatId, 'latest', 0, INITIAL_PAGE)
  expect(history.getSnapshot().messages.map(item => item.seq)).toEqual([4, 5, 6, -1])
  expect(history.getSnapshot()).toMatchObject({ hasOlder: true, hasNewer: false, latestSeen: 6, newMessageCount: 0, loading: null })
  expect(history.isFollowingTail()).toBe(true)
})

it('reads the latest page again when a warm window receives a newer row in flight', async () => {
  const history = new ChatHistoryWindow()
  history.reset(chatId, [row(4), row(5)])
  const page = Promise.withResolvers<MessageItem[]>()
  const fetchPage = vi.fn<FetchHistoryPage>().mockReturnValueOnce(page.promise).mockResolvedValueOnce([row(5), row(6)])
  const loading = history.load('latest', fetchPage)
  history.update([row(4), row(5), row(6)])
  page.resolve([row(4), row(5)])
  await expect(loading).resolves.toBe(true)

  expect(fetchPage.mock.calls).toEqual([[chatId, 'latest', 5, INITIAL_PAGE], [chatId, 'latest', 5, INITIAL_PAGE]])
  expect(history.getSnapshot().messages.map(item => item.seq)).toEqual([5, 6])
  expect(history.isFollowingTail()).toBe(true)
})

it('retires an older-page failure after the conversation is replaced', async () => {
  const history = new ChatHistoryWindow()
  history.reset(chatId, [row(8), row(9)])
  const page = Promise.withResolvers<MessageItem[]>()
  const fetchPage = vi.fn<FetchHistoryPage>(() => page.promise)
  const loading = history.load('older', fetchPage)
  expect(fetchPage).toHaveBeenCalledExactlyOnceWith(chatId, 'older', 8, OLDER_PAGE)
  history.reset('next')
  const next = history.getSnapshot()
  page.reject(new Error('Request failed after switching chats'))
  await expect(loading).resolves.toBe(false)
  expect(history.getSnapshot()).toBe(next)
})

it('closes the older edge without moving the retained window when no earlier rows remain', async () => {
  const history = new ChatHistoryWindow()
  history.reset(chatId, [row(8), row(9)])
  const before = history.getSnapshot()
  await expect(history.load('older', async () => [])).resolves.toBe(true)
  const after = history.getSnapshot()

  expect(after.messages).toBe(before.messages)
  expect(after).toMatchObject({
    hasOlder: false, hasNewer: false, loading: null, navigation: 'older',
    firstItemIndex: before.firstItemIndex, navigationVersion: before.navigationVersion + 1, viewVersion: before.viewVersion,
  })
  expect(history.isFollowingTail()).toBe(true)
})

it('keeps a newer edge open when an empty page arrives after another new row', async () => {
  const history = new ChatHistoryWindow()
  history.reset(chatId, [row(8), row(9)])
  await history.restoreAnchor(async () => ({ messages: [row(3), row(4)], hasNewer: true }))
  const page = Promise.withResolvers<MessageItem[]>()
  const fetchPage = vi.fn<FetchHistoryPage>(() => page.promise)
  const loading = history.load('newer', fetchPage)
  expect(fetchPage).toHaveBeenCalledExactlyOnceWith(chatId, 'newer', 4, OLDER_PAGE)
  history.update([row(3), row(4), row(10)])
  page.resolve([])
  await expect(loading).resolves.toBe(true)

  const after = history.getSnapshot()
  expect(after.messages.map(item => item.seq)).toEqual([3, 4])
  expect(after).toMatchObject({ hasNewer: true, latestSeen: 10, navigation: 'newer', loading: null })
})

// @@@contiguous-window: the tail moved on across a hole. At the tail the stretch left behind goes; a reader keeps it.
it('drops a stretch the tail left behind at the tail, and keeps it for a reader with the tail newer than it', () => {
  const stretch = Array.from({ length: 10 }, (_, i) => row(72 + i)), tail = Array.from({ length: 10 }, (_, i) => row(400 + i))
  const behind = new Set(stretch.map(value => value.id))
  const merge = (rows: MessageItem[]) => [...rows, ...tail]
  const atTail = new ChatHistoryWindow(), reader = new ChatHistoryWindow()
  atTail.reset(chatId, stretch)
  reader.reset(chatId, stretch)
  reader.setFollowingTail(false)
  for (const window of [atTail, reader]) { window.leaveBehind(behind); window.update(merge) }
  expect(atTail.getSnapshot().messages.map(item => item.seq)).toEqual(tail.map(value => value.seq))
  expect(reader.getSnapshot().messages.map(item => item.seq)).toEqual(stretch.map(value => value.seq))
  expect(reader.getSnapshot().hasNewer).toBe(true)
})
