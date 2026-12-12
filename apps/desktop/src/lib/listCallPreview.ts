import type { ChatCallPreview } from '@gugu/core/shared/types/chat'
import { sendGroupPreview } from './sendGroupPreview'
import { composerCardLine } from './composerCardCopy'

/** Snapshots and live heads describe the same message, including its actual topic. */
export function readCallPreview(value: unknown, chatId: string): ChatCallPreview | null {
  if (value == null) return null
  const row = value as Partial<ChatCallPreview> & { send_group_size?: number | null }
  if (row.chat_id !== chatId || typeof row.message_id !== 'string' || !row.message_id ||
    !Number.isSafeInteger(row.seq) || (row.seq ?? 0) < 1 || typeof row.created_at !== 'string' ||
    !Number.isFinite(Date.parse(row.created_at)) || typeof row.preview !== 'string') {
    throw new Error(`Invalid latest call for conversation ${chatId}`)
  }
  return { chat_id: chatId, message_id: row.message_id, seq: row.seq!, created_at: row.created_at,
    preview: sendGroupPreview(row.send_group_size) ?? composerCardLine(row.preview),
    ...(row.is_sticker === true ? { is_sticker: true } : {}) }
}
