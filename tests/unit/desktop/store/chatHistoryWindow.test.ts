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

  expect(fetchPage).toHaveBeenCalledExactlyOnceWith(chatId, 'latest', 0, INITIAL_PAGE, expect.any(Function))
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

  expect(fetchPage.mock.calls).toEqual([[chatId, 'latest', 5, INITIAL_PAGE, expect.any(Function)], [chatId, 'latest', 5, INITIAL_PAGE, expect.any(Function)]])
  expect(history.getSnapshot().messages.map(item => item.seq)).toEqual([5, 6])
  expect(history.isFollowingTail()).toBe(true)
})

it('retires an older-page failure after the conversation is replaced', async () => {
  const history = new ChatHistoryWindow()
  history.reset(chatId, [row(8), row(9)])
  const page = Promise.withResolvers<MessageItem[]>()
  const fetchPage = vi.fn<FetchHistoryPage>(() => page.promise)
  const loading = history.load('older', fetchPage)
  expect(fetchPage).toHaveBeenCalledExactlyOnceWith(chatId, 'older', 8, OLDER_PAGE, expect.any(Function))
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
  expect(fetchPage).toHaveBeenCalledExactlyOnceWith(chatId, 'newer', 4, OLDER_PAGE, expect.any(Function))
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

// @@@drawn-window: rows the list hides (pending-delivery notices) do not count against the window.
const hidden = (seq: number) => message({ id: `n${seq}`, chat_id: chatId, seq, content_type: 'system', sender_user_id: 'agent', client_message_id: `turn-failure:n${seq}:undelivered` })

it('keeps every drawn row of a page that is mostly hidden notices, and the notices with them', () => {
  const history = new ChatHistoryWindow()
  const rows = Array.from({ length: 200 }, (_, i) => i + 1).map(seq => seq % 10 === 0 ? row(seq) : hidden(seq))
  history.reset(chatId, rows)
  const kept = history.getSnapshot().messages
  // 20 drawn rows fit the 40-row window: nothing goes, though the page is 200 rows.
  expect(kept).toHaveLength(200)
  expect(kept.filter(item => item.id.startsWith('m')).map(item => item.seq)).toEqual(Array.from({ length: 20 }, (_, i) => (i + 1) * 10))
})

it('bounds by drawn rows from the edge, keeping the hidden rows inside the kept span', () => {
  const history = new ChatHistoryWindow()
  // seq 1..60 drawn, then 61..100 hidden: the tail window keeps the newest 40 drawn (21..60) and every row after them.
  history.reset(chatId, [...Array.from({ length: 60 }, (_, i) => row(i + 1)), ...Array.from({ length: 40 }, (_, i) => hidden(i + 61))])
  const seqs = history.getSnapshot().messages.map(item => item.seq)
  expect(seqs[0]).toBe(21)
  expect(seqs.at(-1)).toBe(100)
  expect(seqs).toHaveLength(80)
})

it('an older page of hidden notices does not push the newest rows out', async () => {
  const history = new ChatHistoryWindow()
  history.reset(chatId, [...Array.from({ length: 26 }, (_, i) => hidden(i + 300)), ...Array.from({ length: 4 }, (_, i) => row(i + 326))])
  for (let page = 0; page < 3; page += 1) {
    const oldest = history.getSnapshot().messages[0]!.seq
    await history.load('older', async () => Array.from({ length: OLDER_PAGE }, (_, i) => hidden(oldest - OLDER_PAGE + i)))
  }
  const snapshot = history.getSnapshot()
  expect(snapshot.messages).toHaveLength(30 + 3 * OLDER_PAGE)
  expect(snapshot.messages.at(-1)!.seq).toBe(329)
  expect(snapshot).toMatchObject({ hasNewer: false, hasOlder: true })
})
