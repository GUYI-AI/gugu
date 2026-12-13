import { expect, it, vi } from 'vitest'

const log = vi.hoisted(() => ({ error: vi.fn() }))
const summary = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => log }))
vi.mock('../../../../apps/desktop/src/lib/diagnostics/errorSummaryReporting', () => ({ reportHandledError: summary }))
const { reportUnreadableMessage } = await import('../../../../apps/desktop/src/lib/messages/unreadableMessage')

it('a message that cannot be read is logged once, with where it is and why, however often it is drawn', () => {
  const message = { id: 'm-1', chat_id: 'chat-1', seq: 7, unreadable: 'message annotations do not parse' }
  reportUnreadableMessage(message)
  reportUnreadableMessage({ ...message })
  reportUnreadableMessage({ id: 'm-2', chat_id: 'chat-1', seq: 8 })
  expect(log.error.mock.calls).toEqual([[{ messageId: 'm-1', chatId: 'chat-1', seq: 7, reason: 'message annotations do not parse' }, 'message row unreadable']])
  expect(summary).toHaveBeenCalledTimes(1)
})
