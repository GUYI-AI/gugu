// @vitest-environment jsdom
// A reply is a message. Replying to an agent's question card sends the words to the chat (the server wakes the agent
// with them) and answers nothing: a question is answered only on its card, through the session.
import { expect, it, vi } from 'vitest'
import { serializeComposerCard, type QuestionCard } from '../../../../packages/core/src/shared/ui/agentCardModels'

const CARD: QuestionCard = {
  v: 1, type: 'question', text: '要把初始化提前到登录之前吗？', options: ['提前', '先不动'], ownerUserId: 'owner-1',
  questionId: 'agent-question:q1', sessionId: 'session-1', projectId: 'project-1', deviceId: 'device-1', machineLabel: 'Mac',
}
const seen = vi.hoisted(() => ({ reads: [] as string[], responds: [] as unknown[] }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ identityDb: {}, dataClient: {}, chatDb: {
  from(table: string) {
    seen.reads.push(table)
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { content: serializeComposerCard(CARD) }, error: null }) }
    return query
  },
} }))
vi.mock('../../../../apps/desktop/src/platform', async original => {
  const real = await original<{ platform: object }>()
  return { ...real, platform: Object.assign(Object.create(real.platform), { getLocalDeviceSelfSnapshot: async () => ({ device_id: 'device-1' }) }) }
})
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', async original => ({ ...await original<object>(),
  rpcOn: () => ({ sessionTimeline: { sessionRespond: async (input: unknown) => { seen.responds.push(input); return { ok: true, value: { accepted: true } } } } }),
}))

const { writeIdempotentChatMessage } = await import('../../../../apps/desktop/src/lib/messages/chatMessageWriter')
// Loaded up front, so anything the writer would start with it runs within the wait below.
await import('../../../../apps/desktop/src/lib/questionCardAnswer')

it('a reply to a question card asked of its sender is a message, and answers nothing', async () => {
  const row = {
    id: 'reply-1', seq: 2, ev: 2, chat_id: 'group-1', sender_user_id: 'owner-1', content_type: 'text', content: '提前',
    reply_to_message_id: 'card-msg', reply_to_sender_user_id: 'agent-7', reply_to_content: serializeComposerCard(CARD).slice(0, 100),
    created_at: '2026-12-18T00:00:00Z',
  }
  const client = { rpc: async () => ({ data: { message: row, reactions: [], deliveries: [], delivery_blocks: [] }, error: null }) }
  const sent = await writeIdempotentChatMessage({
    id: 'reply-1', chatId: 'group-1', senderUserId: 'owner-1', toUserIds: null, content: '提前', contentType: 'text',
    replyToMessageId: 'card-msg', isWhisper: false,
  }, client)
  expect(sent.reply_to_message_id).toBe('card-msg')
  // Whatever an answer would start with (reading the whole card, then the session) is given every chance to happen.
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(seen.reads).not.toContain('messages')
  expect(seen.responds).toEqual([])
})
