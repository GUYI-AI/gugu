import type { MessageItem } from './types/chat'

export type ReplySource = Pick<MessageItem, 'sender_user_id' | 'to_user_ids' | 'is_whisper'>

/**
 * Private replies keep the original pair unless explicitly published. Someone outside the pair who owns an Agent in it
 * answers that Agent privately, the author first; null means there is nobody for this person to answer.
 */
export function resolveReplyDelivery(input: {
  senderUserId?: string | null
  source?: ReplySource | null
  toUserIds?: readonly string[] | null
  whisper?: boolean
  /** Whether this account is an Agent the sender owns. */
  ownsAgent?: (userId: string) => boolean
}): { toUserIds: string[]; isWhisper: boolean } | null {
  const { source, senderUserId } = input
  if (source?.is_whisper && input.whisper !== false) {
    const recipients = source.to_user_ids ?? []
    if (!senderUserId || !source.sender_user_id || recipients.length !== 1) return null
    const pair = [source.sender_user_id, recipients[0]]
    const peer = pair.includes(senderUserId) ? pair.find((id) => id !== senderUserId) : pair.find((id) => input.ownsAgent?.(id))
    if (!peer) return null
    return { toUserIds: [peer], isWhisper: true }
  }
  return { toUserIds: [...(input.toUserIds ?? [])], isWhisper: input.whisper === true }
}
