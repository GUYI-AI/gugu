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
    feedback_message_ids: z.array(id),
  }),
])

export function readCustomerSupport(data: unknown) {
  const state = customer.parse(data)
  return state.enabled ? {
    serviceId: state.service_user_id,
    chatId: state.dm_chat_id,
    questions: state.pending_confirmation_message_ids ?? [],
    feedback: state.feedback_message_ids,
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

// The server names the text message each submitted feedback starts with; a section opens there.
export function supportRows(messages: MessageItem[], support: CustomerSupport) {
  const starts = new Set(support.feedback)
  return messages.map(message => ({
    type: 'message' as const,
    message,
    question: pendingQuestion(support, message),
    newFeedback: message.chat_id === support.chatId && starts.has(message.id) && message.seq > 1,
  }))
}
