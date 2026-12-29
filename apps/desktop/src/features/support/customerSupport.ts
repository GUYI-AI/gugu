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

function fromSupport(support: CustomerSupport | null, message: MessageItem): support is CustomerSupport {
  return !!support && message.chat_id === support.chatId && message.sender_user_id === support.serviceId
    && !message.is_mine && !message.retracted_at && !message.unreadable && message.content_type === 'text'
}

export function pendingQuestion(support: CustomerSupport | null, message: MessageItem) {
  return fromSupport(support, message) && support.questions.includes(message.id)
}

export type SupportNotice =
  | { kind: 'credits'; amount: number; invite: boolean }
  | { kind: 'expired'; at: number }
  | { kind: 'fixed'; at: number; words: string }

// @@@support-notice-marker - `support-notice:<message id>:` in client_message_id, then `credits:<amount>:<invite|grant>`,
// `expired:<seconds>` or `fixed:<seconds of the feedback>`, whose words are the quoted last line of the content. Read only
// here, on what the support identity wrote in this account's own conversation with it: there the card draws it and the list
// says its title. Everywhere else a message is its words.
export function supportNotice(support: CustomerSupport | null, message: MessageItem): SupportNotice | null {
  return fromSupport(support, message) ? readNotice(message.id, message.client_message_id, message.content) : null
}

/** What the marker says, whoever wrote it: only for a caller that then asks whether support did. */
export function readNotice(messageId: string, marker: string | null | undefined, content?: string | null): SupportNotice | null {
  const head = `support-notice:${messageId}:`
  if (!marker?.startsWith(head)) return null
  const payload = marker.slice(head.length)
  const credits = payload.match(/^credits:(\d+(?:\.\d+)?):(invite|grant)$/)
  if (credits) return { kind: 'credits', amount: Number(credits[1]), invite: credits[2] === 'invite' }
  const [, kind, seconds] = payload.match(/^(expired|fixed):(\d{1,12})$/) ?? []
  if (!kind) return null
  const at = Number(seconds) * 1000
  return kind === 'expired' ? { kind, at } : { kind: 'fixed', at, words: content?.split('\n> ')[1] ?? '' }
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
