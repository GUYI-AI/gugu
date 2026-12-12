import { beforeEach, expect, it, vi } from 'vitest'
import { readMessageReference } from '../../../../apps/desktop/src/lib/messages/widgetRegistry'

const { lookup, rpc, getMessageById } = vi.hoisted(() => ({ lookup: vi.fn(), rpc: vi.fn(), getMessageById: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({ chatService: { getMessageById } }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  chatDb: { rpc: () => ({ abortSignal: rpc }), from: () => ({ select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: lookup }) }) }) }) },
}))
const signal = new AbortController().signal
beforeEach(() => { vi.resetAllMocks() })

it('reads a plain reference and requires a registry row for a widget original', async () => {
  const target = { kind: 'message', chatId: 'room', messageId: 'message' } as const
  const plain = { id: 'message', chat_id: 'room', content_type: 'text', content: 'Hello' }
  getMessageById.mockResolvedValueOnce(plain)
  await expect(readMessageReference(target, 'reader', signal)).resolves.toEqual({ status: 'readable', message: plain })
  expect(getMessageById).toHaveBeenCalledWith('message', 'reader', signal)
  expect(lookup).not.toHaveBeenCalled()

  const original = { ...plain, content_type: 'widget', content: JSON.stringify({ v: 2, app: 'vote', view: 'poll', text: 'Hello' }) }
  getMessageById.mockResolvedValueOnce(original)
  lookup.mockResolvedValueOnce({ data: null, error: null })
  await expect(readMessageReference(target, 'reader', signal)).resolves.toEqual({ status: 'unreadable' })
  expect(lookup).toHaveBeenCalledOnce()
})

it('distinguishes a missing widget from a retracted original', async () => {
  const target = { kind: 'widget', widgetId: 'widget' } as const
  lookup.mockResolvedValue({ data: null, error: null })
  rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: [{ is_retracted: true }], error: null })
  await expect(readMessageReference(target, 'reader', signal)).resolves.toEqual({ status: 'unreadable' })
  await expect(readMessageReference(target, 'reader', signal)).resolves.toEqual({ status: 'retracted', widget: true })
  expect(rpc).toHaveBeenCalledWith(signal)
  expect(getMessageById).not.toHaveBeenCalled()
})
