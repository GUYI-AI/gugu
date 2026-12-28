import type { MessageItem } from './types/chat'

export type ReplySource = Pick<MessageItem, 'sender_user_id' | 'to_user_ids' | 'is_whisper'>

/**
 * A private reply stays with the whisper unless explicitly published: it goes to the end that is not this sender, and
 * from someone who is neither end, to their own Agent in it (the author first). null: nobody to answer.
 */
export function resolveReplyDelivery(input: {
  senderUserId?: string | null
  source?: ReplySource | null
  toUserIds?: readonly string[] | null
  whisper?: boolean
  /** Whether this account is an Agent the sender owns. */
  ownsAgent?: (userId: string) => boolean
}): { toUserIds: string[]; isWhisper: boolean } | null {
  const { source } = input
  if (source?.is_whisper && input.whisper !== false) {
    const recipients = source.to_user_ids ?? []
    // Whispers from before one recipient became the rule are not answered.
    if (recipients.length !== 1) return null
    const me = input.senderUserId ?? ''
    const ends = [source.sender_user_id, recipients[0]].filter((id): id is string => !!id)
    const peer = ends.includes(me) ? ends.find((id) => id !== me) : ends.find((id) => input.ownsAgent?.(id))
    return peer ? { toUserIds: [peer], isWhisper: true } : null
  }
  return { toUserIds: [...(input.toUserIds ?? [])], isWhisper: input.whisper === true }
}
