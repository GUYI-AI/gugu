import type { MessageItem } from '@gugu/core/shared/types/chat'
import { messageItemFromRow, type RawMessageRow } from '@gugu/core/cloud/messageItem'
import { foldMessageOverlays, type MessageOverlayRows } from './chatMessageRevalidation'

/**
 * @@@channel-row — a message as the conversation's channel carries it (delivery contract §3.4): the messages_view
 * columns, its `ev`, and the raw rows of its three overlays. One row goes to the whole channel, so the overlays are
 * folded here for the person reading (my reaction, my own agent's delivery state), the same fold a send's answer uses.
 * A deleted message comes with `deleted_at` and no content: it leaves the conversation (`message` null).
 */
export type ChannelMessage = { id: string; chat_id: string; seq: number; ev: number; message: MessageItem | null }

export function messageFromChannelRow(row: unknown, viewerId: string): ChannelMessage {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('channel message row is malformed')
  const raw = row as Record<string, unknown>
  const { id, chat_id, seq, ev } = raw
  if (typeof id !== 'string' || !id || typeof chat_id !== 'string' || !chat_id) throw new Error('channel message row has no id')
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || typeof ev !== 'number' || !Number.isSafeInteger(ev)) {
    throw new Error(`channel message row ${id} needs a numeric seq and ev`)
  }
  if (raw.deleted_at != null) return { id, chat_id, seq, ev, message: null }
  for (const overlay of ['reactions', 'deliveries', 'delivery_blocks'] as const) {
    if (!Array.isArray(raw[overlay])) throw new Error(`channel message row ${id} has no ${overlay}`)
  }
  const message = messageItemFromRow(raw as RawMessageRow, viewerId)
  if (!message) throw new Error(`channel message row ${id} is not a message`)
  const keyed = (rows: unknown[]) => rows.map(item => ({ ...(item as Record<string, unknown>), message_id: id }))
  const overlays = { reactions: keyed(raw.reactions as unknown[]), deliveries: keyed(raw.deliveries as unknown[]),
    delivery_blocks: keyed(raw.delivery_blocks as unknown[]) } as unknown as MessageOverlayRows
  Object.assign(message, foldMessageOverlays([id], viewerId, overlays).get(id))
  return { id, chat_id, seq, ev, message }
}
