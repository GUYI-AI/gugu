import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { z } from 'zod'

const id = z.string().trim().min(1)
const customer = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    service_user_id: id,
    dm_chat_id: id.nullable(),
    pending_confirmation_message_ids: z.array(id).optional(),
  }),
])

export function readCustomerSupport(data: unknown) {
  const state = customer.parse(data)
  return state.enabled ? {
    serviceId: state.service_user_id,
    chatId: state.dm_chat_id,
    questions: state.pending_confirmation_message_ids ?? [],
  } : null
}

export type CustomerSupport = NonNullable<ReturnType<typeof readCustomerSupport>>
type Conversation = Pick<ChatItem, 'id' | 'kind' | 'peer_user_id'>

export function isSupportDm(chat: Conversation | null | undefined, support: CustomerSupport | null | undefined) {
  return !!support && chat?.kind === 'dm' && chat.id === support.chatId && chat.peer_user_id === support.serviceId
}

export function pendingQuestion(support: CustomerSupport | null, message: MessageItem) {
  return !!support && message.chat_id === support.chatId && message.sender_user_id === support.serviceId
    && !message.is_mine && !message.retracted_at && !message.unreadable && message.content_type === 'text'
    && support.questions.includes(message.id)
}

// Feedback always starts with one text message. The same marker travels on each of its screenshots.
// A window may start part-way through a case, so an image never starts a section by itself.
export function supportRows(messages: MessageItem[], support: CustomerSupport) {
  const started = new Set<number>()
  return messages.map(message => {
    const own = message.chat_id === support.chatId && message.is_mine
    const number = own && message.annotations?.find(note => note.support_feedback)?.support_feedback
    const question = pendingQuestion(support, message)
    const row = { type: 'message' as const, message, question }
    if (!number) return row
    const first = message.content_type === 'text' && !started.has(number)
    if (first) started.add(number)
    const annotations = message.annotations?.filter(note => !note.support_feedback)
    return { ...row, message: { ...message, annotations }, newFeedback: first && message.seq > 1 }
  })
}
