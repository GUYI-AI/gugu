// @vitest-environment jsdom
// @@@underfilled-edge with nothing drawn: every row of the window is a hidden notice, so no list is mounted (no scroller). The
// pager reads the page above without layout — only while the conversation is on screen, once per cursor. A failed read is the
// window's (olderFailed): it stands until an older page lands, is said by readBackError, and is asked again only by a retry on
// screen or by coming back on screen (❌ "loading" with no read in flight, ❌ reads while hidden, ❌ asked again in a loop).
import { act, createElement, useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { ChatHistoryWindow, type FetchHistoryPage } from '@/store/chatHistoryWindow'
import { useChatHistoryPagination } from '@/components/chat/useChatHistoryPagination'
import { createReactHarness, message } from '../../../support/testHarness'

const chatId = 'all-hidden'
const hidden = (seq: number, version = 0) => message({ id: `n${seq}`, chat_id: chatId, seq, content_type: 'system', sender_user_id: 'agent',
  client_message_id: `turn-failure:n${seq}:undelivered`, content: `notice v${version}` })
const drawn = (seq: number) => message({ id: `m${seq}`, chat_id: chatId, seq, content: `m${seq}` })
const newest = (version = 0) => Array.from({ length: 30 }, (_, i) => hidden(i + 211, version))
const frames = () => act(async () => { for (let i = 0; i < 3; i += 1) await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve))) })

let harness: ReturnType<typeof createReactHarness> | null = null
const noScroller = { current: null }
afterEach(() => { harness?.cleanup(); harness = null })

function mount(fetchPage: FetchHistoryPage) {
  const history = new ChatHistoryWindow()
  history.reset(chatId, newest())
  const loadOlder = () => history.load('older', fetchPage).then(() => undefined)
  const seen: Array<ReturnType<typeof useChatHistoryPagination>> = []
  const Probe = ({ shown }: { shown: boolean }) => {
    const window = useSyncExternalStore(history.subscribe, history.getSnapshot)
    seen.push(useChatHistoryPagination({ resetKey: chatId, messages: window.messages, enabled: true, shown, scrollerRef: noScroller, scrollerGeneration: 0, atBottom: true, loadOlder, window }))
    return null
  }
  harness = createReactHarness()
  const show = async (shown: boolean) => { await harness!.render(createElement(Probe, { shown })); await frames() }
  return { history, seen, show, last: () => seen.at(-1)! }
}

it('reports a failed read-back and asks again only on a retry, which clears it when a page lands', async () => {
  const fetchPage = vi.fn<FetchHistoryPage>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([drawn(150), hidden(151)])
  const { history, show, last } = mount(fetchPage)
  await show(true)
  expect(fetchPage).toHaveBeenCalledTimes(1)
  expect(last().readBackError?.message).toBe('offline')

  // A realtime notice changes nothing drawn: no read on its own while the failure stands.
  await act(async () => { history.update([...history.getSnapshot().messages, hidden(241)]) })
  await frames()
  expect(fetchPage).toHaveBeenCalledTimes(1)

  await act(async () => { await last().retryReadBack() })
  expect(fetchPage).toHaveBeenCalledTimes(2)
  expect(last().readBackError).toBeNull()
})

it('does not read while not on screen, and reads when shown', async () => {
  const fetchPage = vi.fn<FetchHistoryPage>().mockResolvedValue([drawn(150)])
  const { show } = mount(fetchPage)
  await show(false)
  expect(fetchPage).not.toHaveBeenCalled()
  await show(true)
  expect(fetchPage).toHaveBeenCalledTimes(1)
})

it('failed, then hidden: a retry (retry clock, link back) does not read; coming back on screen tries once', async () => {
  const fetchPage = vi.fn<FetchHistoryPage>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([drawn(150)])
  const { show, last } = mount(fetchPage)
  await show(true)
  expect(last().readBackError?.message).toBe('offline')
  await show(false)
  await act(async () => { await last().retryReadBack().catch(() => undefined) })
  await act(async () => { await last().retryReadBack().catch(() => undefined) })
  expect(fetchPage).toHaveBeenCalledTimes(1)
  expect(last().readBackError?.message).toBe('offline')
  await show(true)
  expect(fetchPage).toHaveBeenCalledTimes(2)
  expect(last().readBackError).toBeNull()
})

it('a retry while a read is in flight keeps the failure until the real result lands', async () => {
  const pending = Promise.withResolvers<MessageItem[]>()
  const fetchPage = vi.fn<FetchHistoryPage>().mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(pending.promise)
  const { show, last } = mount(fetchPage)
  await show(true)
  let first!: Promise<void>
  act(() => { first = last().retryReadBack() })
  await act(async () => { await last().retryReadBack() })
  expect(fetchPage).toHaveBeenCalledTimes(2)
  expect(last().readBackError?.message).toBe('offline')
  await act(async () => { pending.resolve([drawn(150)]); await first })
  expect(last().readBackError).toBeNull()
})

it('asks once per cursor: a page that only changes row versions is not asked for again', async () => {
  const fetchPage = vi.fn<FetchHistoryPage>().mockImplementation(async () => newest(fetchPage.mock.calls.length))
  const { show } = mount(fetchPage)
  await show(true)
  await frames()
  expect(fetchPage).toHaveBeenCalledTimes(1)
})

// Re-entering a chat in the same mounted panel: each open is a new window whose view version starts again, so its reset key can
// repeat the earlier one. The once-per-cursor mark must not outlive the window it was made in.
function panel() {
  const seen: Array<ReturnType<typeof useChatHistoryPagination>> = []
  const Probe = ({ history, resetKey, loadOlder }: { history: ChatHistoryWindow; resetKey: string; loadOlder: () => Promise<void> }) => {
    const window = useSyncExternalStore(history.subscribe, history.getSnapshot)
    seen.push(useChatHistoryPagination({ resetKey, messages: window.messages, enabled: true, shown: true, scrollerRef: noScroller, scrollerGeneration: 0, atBottom: true, loadOlder, window }))
    return null
  }
  harness = createReactHarness()
  const open = async (history: ChatHistoryWindow, resetKey: string, fetchPage: FetchHistoryPage) => {
    await harness!.render(createElement(Probe, { history, resetKey, loadOlder: () => history.load('older', fetchPage).then(() => undefined) }))
    await frames()
  }
  return { open, last: () => seen.at(-1)! }
}
const windowOf = (id: string, rows: MessageItem[]) => { const history = new ChatHistoryWindow(); history.reset(id, rows); return history }
const other = [message({ id: 'b1', chat_id: 'b', seq: 1, content: 'b1' })]

it('failed before leaving: back in the chat (a new window, the same reset key) it reads again', async () => {
  const fetchA = vi.fn<FetchHistoryPage>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([drawn(150)])
  const { open, last } = panel()
  await open(windowOf(chatId, newest()), `${chatId}#0#1`, fetchA)
  expect(last().readBackError?.message).toBe('offline')
  await open(windowOf('b', other), 'b#0#1', vi.fn<FetchHistoryPage>())
  await open(windowOf(chatId, newest()), `${chatId}#0#1`, fetchA)
  expect(fetchA).toHaveBeenCalledTimes(2)
  expect(last().readBackError).toBeNull()
})

it('rejected while away: back in the chat (a new window, the same reset key) it reads again', async () => {
  const pending = Promise.withResolvers<MessageItem[]>()
  const fetchA = vi.fn<FetchHistoryPage>().mockReturnValueOnce(pending.promise).mockResolvedValueOnce([drawn(150)])
  const { open, last } = panel()
  await open(windowOf(chatId, newest()), `${chatId}#0#1`, fetchA)
  await open(windowOf('b', other), 'b#0#1', vi.fn<FetchHistoryPage>())
  await act(async () => { pending.reject(new Error('offline')) })
  await open(windowOf(chatId, newest()), `${chatId}#0#1`, fetchA)
  expect(fetchA).toHaveBeenCalledTimes(2)
  expect(last().readBackError).toBeNull()
})
