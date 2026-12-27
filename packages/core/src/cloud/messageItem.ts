import { nullableText, nullableTextArray, numberOrSentinel, text } from './payload'
import type { MessageContentType, MessageItem } from '../shared/types/chat'
import { parseFileMetadata, type FileMetadata } from '../shared/fileResolver'
import { turnAnnotationSchema } from '../shared/turnAnnotations'

// @@@ message-item-builder — see git history for full context.
// @@@threads (#957) thread_root_id：thread 回复指向其 root；主时间线据此过滤、thread 视图据此聚合。
// @@@message-edit edited_at：「已编辑」指示(列已在 base 表 + messages_view)。
// @@@whisper (#820) is_whisper：定向私密消息（仅 sender + to_user_ids 可见，列在 base 表 + messages_view + RLS）。
// @@@threads (#1196 Q2) is_thread_root：该主线消息是否话题根（开 thread 即标，让 root 立刻显 tanchor，不等首条回复）。
// #6835 via_app：App 以人的名义发的那一行是哪个 App（gugu-backend messages_view 末列）。
// #7290 file_item_id：附件消息指向群文件夹的哪个条目（gugu-supabase #123;字节经 attachments/urls 现签）;
//       file_blob_id：悄悄话的附件不进文件夹,消息直接指字节（能读这条消息的人才签得到）。
// #2581 send_group_id / send_group_size：一次发出的几个文件各占一行,同一个组号 + 这次一共几个(gugu-supabase 20261112170000)。
// annotations：话旁边的评论(gugu-supabase 20261124090000)。
// #3934 via_webhook / via_webhook_name：群 Webhook 送来的行(发送者为空)是哪个 Webhook、它现在叫什么(gugu-supabase #420)。
export const MESSAGES_VIEW_SELECT =
  'id, chat_id, sender_user_id, to_user_ids, seq, content, content_type, reply_to_message_id, reply_to_sender_user_id, reply_to_content, retracted_at, created_at, forwarded_from_message_id, thread_root_id, edited_at, is_whisper, is_thread_root, client_message_id, via_app, sent_by_agent, agent_sender, file_item_id, file_blob_id, file_metadata, send_group_id, send_group_size, annotations, via_webhook, via_webhook_name, ev, is_sticker'

export type RawMessageRow = {
  /** chat.message_row's wakes and waiting_agents: absent from messages_view (pages read them with the overlays). */
  wakes?: unknown
  waiting_agents?: unknown
  id?: unknown
  chat_id?: unknown
  sender_user_id?: unknown
  to_user_ids?: unknown
  seq?: unknown
  content?: unknown
  content_type?: unknown
  reply_to_message_id?: unknown
  reply_to_sender_user_id?: unknown
  reply_to_content?: unknown
  retracted_at?: unknown
  created_at?: unknown
  forwarded_from_message_id?: unknown
  thread_root_id?: unknown
  edited_at?: unknown
  is_whisper?: unknown
  is_thread_root?: unknown
  client_message_id?: unknown
  via_app?: unknown
  sent_by_agent?: unknown
  agent_sender?: unknown
  ev?: unknown
  file_item_id?: unknown
  file_blob_id?: unknown
  is_sticker?: unknown
  file_metadata?: unknown
  send_group_id?: unknown
  send_group_size?: unknown
  annotations?: unknown
  via_webhook?: unknown
  via_webhook_name?: unknown
}

/** The database checks the shape (messages_annotations_shape) less strictly: it takes an empty target, which is a broken row here. */
export function annotationsFromRow(value: unknown): MessageItem['annotations'] {
  if (value === null || value === undefined) return null
  const parsed = turnAnnotationSchema.array().safeParse(value)
  if (!parsed.success) throw new Error(`message annotations do not parse: ${parsed.error.message}`)
  return parsed.data
}

function agentSenderFromRow(value: unknown): MessageItem['agent_sender'] {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const name = text(source.name)
  return name ? { id: nullableText(source.id), name } : null
}

function messageContentType(value: unknown): MessageContentType {
  return value === 'card' || value === 'system' || value === 'attachment' || value === 'widget' ? value : 'text'
}

/**
 * The fields of a row that can fail to read. A field the client cannot read makes the message `unreadable` with the
 * reason instead of dropping it.
 */
function readableFields(raw: RawMessageRow, id: string): Pick<MessageItem, 'annotations' | 'unreadable'> & { senderUserId: string | null; fileMetadata: FileMetadata | null } {
  // @@@2051 注销用户:只有显式 null(ON DELETE SET NULL)= 合法注销 → 作者匿名为「已注销用户」。
  // undefined/空串/错误类型 = 缺 select 字段/脏 payload → 这一行读不出来(带原因),❌ 当成注销者。
  const rawSender = raw.sender_user_id
  const senderUserId: string | null = rawSender === null ? null : text(rawSender) || null
  let unreadable = rawSender !== null && !senderUserId ? 'sender_user_id is missing' : undefined
  const read = <T>(field: () => T): T | null => {
    try { return field() } catch (error) { unreadable = error instanceof Error ? error.message : String(error); return null }
  }
  const fileMetadata = read(() => (raw.file_metadata == null ? null : parseFileMetadata(raw.file_metadata, { message_id: id })))
  const annotations = read(() => annotationsFromRow(raw.annotations))
  return { senderUserId, fileMetadata, annotations, unreadable }
}

/**
 * A messages_view row as a message. Null only for a row without an id or a chat, which has no place to show. Any other
 * field the client cannot read makes the message `unreadable` with the reason: one bad row never takes the page with it,
 * and it is never dropped or shown as a normal message.
 */
export function messageItemFromRow(raw: RawMessageRow, currentUserId: string): MessageItem | null {
  const id = text(raw.id)
  const chatId = text(raw.chat_id)
  if (!id || !chatId) return null
  const { senderUserId, fileMetadata, annotations, unreadable } = readableFields(raw, id)
  return {
    id,
    chat_id: chatId,
    sender_user_id: senderUserId,
    to_user_ids: nullableTextArray(raw.to_user_ids),
    is_whisper: raw.is_whisper === true,
    via_app: nullableText(raw.via_app),
    // A webhook row is the only sender-less row that is not a notice or a closed account.
    via_webhook: senderUserId === null ? nullableText(raw.via_webhook) : null,
    via_webhook_name: senderUserId === null ? nullableText(raw.via_webhook_name) : null,
    sent_by_agent: raw.sent_by_agent === true,
    agent_sender: senderUserId === currentUserId && raw.sent_by_agent === true
      ? agentSenderFromRow(raw.agent_sender) : null,
    file_item_id: nullableText(raw.file_item_id),
    file_blob_id: nullableText(raw.file_blob_id),
    ...(raw.content_type === 'attachment' && typeof raw.is_sticker === 'boolean' ? { is_sticker: raw.is_sticker } : {}),
    file_metadata: fileMetadata,
    send_group_id: nullableText(raw.send_group_id),
    send_group_size: typeof raw.send_group_size === 'number' && Number.isInteger(raw.send_group_size) ? raw.send_group_size : null,
    annotations,
    is_thread_root: raw.is_thread_root === true,
    client_message_id: nullableText(raw.client_message_id),
    seq: numberOrSentinel(raw.seq, -1),
    ...(typeof raw.ev === 'number' && Number.isSafeInteger(raw.ev) ? { ev: raw.ev } : {}),
    // Absent or malformed stays unknown (no ring while the group has agents), never an empty list.
    ...(Array.isArray(raw.wakes) && raw.wakes.every(id => typeof id === 'string') ? { wakes: raw.wakes as string[] } : {}),
    ...(Array.isArray(raw.waiting_agents) && raw.waiting_agents.every(id => typeof id === 'string') ? { waiting_agents: raw.waiting_agents as string[] } : {}),
    content: nullableText(raw.content),
    ...(unreadable ? { unreadable } : {}),
    content_type: messageContentType(raw.content_type),
    reply_to_message_id: nullableText(raw.reply_to_message_id),
    reply_to_sender_user_id: nullableText(raw.reply_to_sender_user_id),
    reply_to_content: nullableText(raw.reply_to_content),
    retracted_at: nullableText(raw.retracted_at),
    created_at: text(raw.created_at) || new Date().toISOString(),
    forwarded_from_message_id: nullableText(raw.forwarded_from_message_id),
    thread_root_id: nullableText(raw.thread_root_id),
    edited_at: nullableText(raw.edited_at),
    is_mine: senderUserId === currentUserId,
    delivered: false,
    delivery_status: null,
    local_send_state: null,
  }
}
