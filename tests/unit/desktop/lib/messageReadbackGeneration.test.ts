import { afterEach, expect, it, vi } from 'vitest'
import { message } from '../../../support/testHarness'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { ImMessageBatch, ImMessagePageResult } from '../../../../apps/desktop/src/session/shared/core/im-messages'
import { initializeMessages, ingestMessages, prefetchMessages } from '../../../../apps/desktop/src/lib/messageIngest'
import { clearMessageWindows, messageWindow, owedMessageWindows, publishMessageWindows, setMessageWindow } from '../../../../apps/desktop/src/lib/messageWindows'

const read = vi.hoisted(() => ({
  windows: vi.fn<() => Promise<MessageItem[]>>(),
  page: vi.fn<() => Promise<ImMessagePageResult>>(),
}))
vi.mock('../../../../apps/desktop/src/lib/messages/localMessageStore', () => ({
  createLocalMessageStore: () => ({ ...read, ingest: async (_owner: string, batch: ImMessageBatch) => batch.writes }),
}))

const owner = 'viewer'
const old = message({ id: 'old', seq: 1, chat_id: 'room' })
const fresh = message({ id: 'current', seq: 2, chat_id: 'room' })

function opened() {
  initializeMessages(owner)
  const publish = vi.fn()
  publishMessageWindows(owner, publish)
  return publish
}

function paused<T>() {
  const began = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<T>()
  return { began: began.promise, call: () => { began.resolve(); return answer.promise }, resolve: answer.resolve, reject: answer.reject }
}
afterEach(() => { vi.resetAllMocks(); clearMessageWindows(owner) })

it('does not publish an old prefetch into the freshly opened account but still publishes the current one', async () => {
  opened()
  const held = paused<MessageItem[]>()
  read.windows.mockImplementationOnce(held.call).mockResolvedValueOnce([fresh])
  const prior = prefetchMessages(owner, ['room'])
  await held.began
  const publish = opened()
  held.resolve([old])
  await prior
  expect(publish).not.toHaveBeenCalled()
  await prefetchMessages(owner, ['room'])
  expect(publish).toHaveBeenCalledTimes(1)
  expect(messageWindow(owner, 'room')).toEqual([fresh])
})

it.each([false, true])('does not publish deferred removals or owe a retry to a reopened account (failed: %s)', async (failed) => {
  opened()
  const held = paused<MessageItem[]>()
  const failure = new Error('read-back failed')
  read.windows.mockImplementationOnce(held.call)
  const prior = ingestMessages(owner, { writes: [{ type: 'deleteChat', chatId: 'room' }, { type: 'put', message: old }] })
  await held.began
  const publish = opened()
  if (failed) {
    held.reject(failure)
    await expect(prior).rejects.toThrow(failure)
  } else {
    held.resolve([old])
    await prior
  }
  expect(publish).not.toHaveBeenCalled()
  expect(owedMessageWindows(owner)).toEqual([])
})

it('does not land a thread read-back into a reopened account', async () => {
  opened()
  setMessageWindow(owner, 'room', 'root', [])
  const held = paused<ImMessagePageResult>()
  read.page.mockImplementationOnce(held.call)
  const reply = { ...old, thread_root_id: 'root' }
  const prior = ingestMessages(owner, { writes: [{ type: 'put', message: reply }] })
  await held.began
  opened()
  setMessageWindow(owner, 'room', 'root', [fresh])
  held.resolve({ rows: [reply], covered: true, ev: 1 })
  await prior
  expect(messageWindow(owner, 'room', 'root')).toEqual([fresh])
})
