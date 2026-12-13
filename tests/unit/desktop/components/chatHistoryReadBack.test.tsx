// @vitest-environment jsdom
// @@@underfilled-edge with nothing drawn: every row of the window is a hidden notice, so no list is mounted (no scroller). The
// pager reads the page above without layout; a failed read is reported (readBackError) and stays failed until a retry lands —
// ❌ "loading" with no read in flight, ❌ asked again on its own in a loop.
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { HistoryWindow } from '@/store/chatHistoryWindow'
import { useChatHistoryPagination } from '@/components/chat/useChatHistoryPagination'
import { createReactHarness, message } from '../../../support/testHarness'

const chatId = 'all-hidden'
const hidden = (seq: number) => message({ id: `n${seq}`, chat_id: chatId, seq, content_type: 'system', sender_user_id: 'agent', client_message_id: `turn-failure:n${seq}:undelivered` })
const rows = Array.from({ length: 30 }, (_, i) => hidden(i + 211))
const historyWindow = (messages: MessageItem[]): HistoryWindow => ({
  chatId, messages, firstItemIndex: 100000, hasOlder: true, hasNewer: false, loading: null, change: 'reset', navigation: 'reset',
  navigationVersion: 1, viewVersion: 1, newMessageCount: 0, latestSeen: 240,
})
const frames = () => act(async () => { for (let i = 0; i < 3; i += 1) await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve))) })

let harness: ReturnType<typeof createReactHarness> | null = null
afterEach(() => { harness?.cleanup(); harness = null })

it('reads back once without a list, reports a failure, and asks again only on retry', async () => {
  const loadOlder = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
  const seen: Array<ReturnType<typeof useChatHistoryPagination>> = []
  const Probe = ({ messages }: { messages: MessageItem[] }) => {
    seen.push(useChatHistoryPagination({ resetKey: chatId, messages, enabled: true, scroller: null, atBottom: true, loadOlder, window: historyWindow(messages) }))
    return null
  }
  harness = createReactHarness()
  await harness.render(createElement(Probe, { messages: rows }))
  await frames()
  expect(loadOlder).toHaveBeenCalledTimes(1)
  expect(seen.at(-1)!.readBackError?.message).toBe('offline')

  // The same rows again (a re-render, a realtime row that changes nothing drawn): no read on its own.
  await harness.render(createElement(Probe, { messages: [...rows, hidden(241)] }))
  await frames()
  expect(loadOlder).toHaveBeenCalledTimes(1)

  await act(async () => { await seen.at(-1)!.retryReadBack() })
  expect(loadOlder).toHaveBeenCalledTimes(2)
  expect(seen.at(-1)!.readBackError).toBeNull()
})
