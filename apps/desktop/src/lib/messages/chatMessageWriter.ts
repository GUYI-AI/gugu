import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import { messageItemFromRow, type RawMessageRow } from '@gugu/core/cloud/messageItem'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { chatDb } from '../supabase'
import { foldMessageOverlays, type MessageOverlayRows } from '../chatMessageRevalidation'

interface IdempotentChatMessageInput {
  id: string
  chatId: string
  senderUserId: string
  toUserIds: string[] | null
  content: string
  contentType: string
  replyToMessageId: string | null
  isWhisper: boolean
  forwardedFromMessageId?: string
  annotations?: TurnAnnotation[]
}

interface MessageWriteRpc {
  rpc(
    name: string,
    args: never,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>
}

export async function writeIdempotentChatMessage(
  input: IdempotentChatMessageInput,
  client: MessageWriteRpc = chatDb as unknown as MessageWriteRpc,
): Promise<MessageItem> {
  const { data, error } = await client.rpc('send_message_with_overlays', {
    p_message_id: input.id,
    p_chat_id: input.chatId,
    p_sender_user_id: input.senderUserId,
    p_to_user_ids: input.toUserIds,
    p_content: input.content,
    p_content_type: input.contentType,
    p_reply_to_message_id: input.replyToMessageId,
    p_thread_root_id: null,
    p_is_thread_root: false,
    p_is_whisper: input.isWhisper,
    ...(input.forwardedFromMessageId ? { p_forwarded_from_message_id: input.forwardedFromMessageId } : {}),
    // Only when there are comments: a database before them has no p_annotations, and the key would miss the function.
    ...(input.annotations?.length ? { p_annotations: input.annotations } : {}),
  } as never)
  if (error) throw new Error(error.message, { cause: error })
  const row = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null
  const message = row?.message && typeof row.message === 'object'
    ? messageItemFromRow(row.message as RawMessageRow, input.senderUserId)
    : null
  if (!message || !row) throw new Error('send_message_with_overlays returned an unexpected row shape', { cause: { data } })
  const overlayFields = ['reactions', 'deliveries', 'delivery_blocks']
  if (overlayFields.some(field => !(field in row))) {
    throw new Error('send_message_with_overlays result has no reactions / deliveries / delivery_blocks: the database is older than this client')
  }
  if (overlayFields.some(field => !Array.isArray(row[field]))) throw new Error('send_message_with_overlays returned invalid message overlays')
  Object.assign(message, foldMessageOverlays([message.id], input.senderUserId, row as unknown as MessageOverlayRows).get(message.id))
  return message
}
