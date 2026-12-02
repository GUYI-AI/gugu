import { beforeEach, describe, expect, it, vi } from 'vitest'
import { writeIdempotentChatMessage } from '@/lib/messages/chatMessageWriter'

const services = vi.hoisted(() => ({ answer: vi.fn(), report: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ chatDb: {} }))
vi.mock('@/lib/messageIngest', () => ({ ingestMessages: vi.fn() }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: services.report }) }))
vi.mock('@/lib/questionCardAnswer', () => ({ answerIfQuestionReply: services.answer }))

const input = {
  id: 'sent', chatId: 'chat', senderUserId: 'sender', toUserIds: ['recipient'],
  content: 'Message body', contentType: 'text', replyToMessageId: null,
  threadRootId: null, isThreadRoot: false, isWhisper: false,
}
const row = {
  id: input.id, chat_id: input.chatId, sender_user_id: input.senderUserId,
  content: input.content, content_type: 'text', seq: 22, created_at: '2026-12-01T05:00:00.000Z',
}
const envelope = {
  message: row,
  reactions: [{ message_id: 'sent', user_id: 'sender', emoji: '👍' }],
  deliveries: [{ message_id: 'sent', status: 'read', device_id: 'gugu-agent:recipient' }],
  delivery_blocks: [{ message_id: 'sent', agent_user_id: 'archived', reason: 'agent_archived' }],
}
const writer = (data: unknown, error: { message: string } | null = null) => ({
  rpc: vi.fn(async () => ({ data, error })),
})

beforeEach(() => {
  vi.resetAllMocks()
})

describe('idempotent chat message writer', () => {
  it('writes the stable message id and returns the decoded message with overlay facts', async () => {
    const client = writer(envelope)
    const result = await writeIdempotentChatMessage({ ...input, annotations: [] }, client)
    expect(client.rpc).toHaveBeenCalledExactlyOnceWith('send_message_with_overlays', {
      p_message_id: 'sent', p_chat_id: 'chat', p_sender_user_id: 'sender',
      p_to_user_ids: ['recipient'], p_content: 'Message body', p_content_type: 'text',
      p_reply_to_message_id: null, p_thread_root_id: null, p_is_thread_root: false, p_is_whisper: false,
    })
    expect(result).toMatchObject({
      id: 'sent', seq: 22, is_mine: true, delivered: true,
      reactions: [{ emoji: '👍', count: 1, my_reaction: true }],
      readers: ['recipient'], delivery_blocks: [{ agent_user_id: 'archived', reason: 'agent_archived' }],
    })
    expect(services.answer).not.toHaveBeenCalled()
  })

  it('includes a forward source when present and keeps the persisted reply when answering fails', async () => {
    services.answer.mockRejectedValueOnce(new Error('answer unavailable'))
    const reply = { ...row, reply_to_message_id: 'question' }
    const client = writer({ ...envelope, message: reply })
    const result = await writeIdempotentChatMessage({
      ...input, replyToMessageId: 'question', forwardedFromMessageId: 'source',
    }, client)
    expect(client.rpc).toHaveBeenCalledWith('send_message_with_overlays', expect.objectContaining({
      p_reply_to_message_id: 'question', p_forwarded_from_message_id: 'source',
    }))
    expect(result.reply_to_message_id).toBe('question')
    await vi.waitFor(() => {
      expect(services.answer).toHaveBeenCalledExactlyOnceWith(result, 'sender')
      expect(services.report).toHaveBeenCalledWith(
        { messageId: 'sent', error: 'answer unavailable' }, 'question card answer failed',
      )
    })
  })

  it('preserves the RPC error as the cause', async () => {
    const error = { message: 'RPC rejected the write' }
    await expect(writeIdempotentChatMessage(input, writer(null, error))).rejects.toMatchObject({
      message: error.message, cause: error,
    })
  })

  it.each([
    [[], 'unexpected row shape'],
    [{ message: row }, 'the database is older than this client'],
    [{ ...envelope, reactions: null }, 'invalid message overlays'],
  ])('rejects an invalid RPC envelope', async (data, message) => {
    await expect(writeIdempotentChatMessage(input, writer(data))).rejects.toThrow(message)
  })
})
