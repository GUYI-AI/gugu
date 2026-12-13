// @vitest-environment jsdom
// @@@underfilled-edge with nothing drawn: every row of the window is a hidden notice, so no list is mounted (no scroller). The
// pager reads the page above without layout — only while the conversation is on screen, once per cursor; a failed read is
// reported (readBackError) and stands until a retry lands (❌ "loading" with no read in flight, ❌ asked again in a loop).
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { HistoryWindow } from '@/store/chatHistoryWindow'
import { useChatHistoryPagination } from '@/components/chat/useChatHistoryPagination'
import { createReactHarness, message } from '../../../support/testHarness'

const chatId = 'all-hidden'
const hidden = (seq: number, version = 0) => message({ id: `n${seq}`, chat_id: chatId, seq, content_type: 'system', sender_user_id: 'agent',
  client_message_id: `turn-failure:n${seq}:undelivered`, content: `notice v${version}` })
const page = (version = 0) => Array.from({ length: 30 }, (_, i) => hidden(i + 211, version))
const historyWindow = (messages: MessageItem[]): HistoryWindow => ({
  chatId, messages, firstItemIndex: 100000, hasOlder: true, hasNewer: false, loading: null, change: 'reset', navigation: 'reset',
  navigationVersion: 1, viewVersion: 1, newMessageCount: 0, latestSeen: 240,
})
const frames = () => act(async () => { for (let i = 0; i < 3; i += 1) await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve))) })

let harness: ReturnType<typeof createReactHarness> | null = null
afterEach(() => { harness?.cleanup(); harness = null })

function mount(loadOlder: () => Promise<void>) {
  const seen: Array<ReturnType<typeof useChatHistoryPagination>> = []
  const Probe = ({ messages, shown }: { messages: MessageItem[]; shown: boolean }) => {
    seen.push(useChatHistoryPagination({ resetKey: chatId, messages, enabled: true, shown, scroller: null, atBottom: true, loadOlder, window: historyWindow(messages) }))
    return null
  }
  harness = createReactHarness()
  const render = async (messages: MessageItem[], shown = true) => { await harness!.render(createElement(Probe, { messages, shown })); await frames() }
  return { seen, render }
}

it('reads back once without a list, reports a failure, and asks again only on retry', async () => {
  const loadOlder = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
  const { seen, render } = mount(loadOlder)
  await render(page())
  expect(loadOlder).toHaveBeenCalledTimes(1)
  expect(seen.at(-1)!.readBackError?.message).toBe('offline')

  // A realtime row that changes nothing drawn: no read on its own while the failure stands.
  await render([...page(), hidden(241)])
  expect(loadOlder).toHaveBeenCalledTimes(1)

  await act(async () => { await seen.at(-1)!.retryReadBack() })
  expect(loadOlder).toHaveBeenCalledTimes(2)
  expect(seen.at(-1)!.readBackError).toBeNull()
})

it('does not read for a conversation that is not on screen, and reads when it is shown', async () => {
  const loadOlder = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const { render } = mount(loadOlder)
  await render(page(), false)
  await render([...page(), hidden(241)], false)
  expect(loadOlder).not.toHaveBeenCalled()
  await render([...page(), hidden(241)], true)
  expect(loadOlder).toHaveBeenCalledTimes(1)
})

it('asks once per cursor: a page that only changes row versions is not asked for again', async () => {
  const loadOlder = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const { render } = mount(loadOlder)
  await render(page(0))
  await render(page(1))
  await render(page(2))
  expect(loadOlder).toHaveBeenCalledTimes(1)
  // The cursor moved (an older row arrived): the next page is asked for.
  await render([hidden(150), ...page(2)])
  expect(loadOlder).toHaveBeenCalledTimes(2)
})
