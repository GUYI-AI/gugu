import { buildAgentDeliveryEnvelope, buildAgentMentionContext, formatDeliveryTimestamp } from '../../../../packages/core/src/local/agent/deliveryEnvelope.ts'
import { resolveListenModeDefault } from '../../../../packages/core/src/cloud/listenMode.ts'

const fail = (code, message) => Object.assign(new Error(message), { code })
const uuid = (value, label) => {
  if (typeof value !== 'string' || value.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw fail('cloud_protocol_error', `${label} is not a UUID`)
  return value
}
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const optionalUUID = (value, label) => value == null ? null : uuid(value, label)
const deliveryIdentity = (number, name, type) => ({
  guguNumber: typeof number === 'number' ? number : null,
  displayName: typeof name === 'string' ? name.trim() || null : null,
  isAgent: type === 'agent',
})

// Native-only projection of an authoritative pull_agent_inbox_v2 row. This
// calls the shared sole envelope producer, never a second XML implementation.
// Credentials, permission decisions and attachment bytes are not projection input.
export function nativeChatDelivery(input) {
  if (!object(input) || !object(input.row)) throw fail('invalid_args', 'Authoritative inbox row is required')
  const agent = uuid(input.agentUserId, 'Agent'), owner = uuid(input.ownerId, 'Owner'), row = input.row
  const chat = uuid(row.chat_id, 'Chat'), id = uuid(row.id, 'Message')
  if (!Number.isSafeInteger(row.seq) || row.seq < 1 || typeof row.content !== 'string') throw fail('cloud_protocol_error', 'Inbox message content or sequence is invalid')
  if (!['dm', 'group', 'topic'].includes(row.chat_kind)) throw fail('unsupported', 'Inbox chat kind is unsupported')
  if (!['file_item_id', 'file_blob_id'].every(key => Object.hasOwn(row, key))) throw fail('cloud_protocol_error', 'Inbox has no authoritative private attachment reference columns')
  if (!Object.hasOwn(row, 'client_message_id') || !Object.hasOwn(row, 'named_identities')) throw fail('cloud_protocol_error', 'Inbox has no client_message_id or named identities')
  if (row.client_message_id != null && typeof row.client_message_id !== 'string') throw fail('cloud_protocol_error', 'Inbox client_message_id is invalid')
  if (row.named_identities != null && !object(row.named_identities)) throw fail('cloud_protocol_error', 'Inbox named identities are invalid')
  if (typeof row.created_at !== 'string' || !Number.isFinite(new Date(row.created_at).getTime())) throw fail('cloud_protocol_error', 'Inbox timestamp is invalid')
  const sender = optionalUUID(row.sender_user_id, 'Sender')
  const viaWebhook = typeof row.via_webhook === 'string' && typeof row.via_webhook_name === 'string' ? { id: row.via_webhook, name: row.via_webhook_name } : null
  if (!sender && !viaWebhook && row.content_type !== 'system') throw fail('cloud_protocol_error', 'Only a system or webhook message may have no sender')
  const identities = new Map(Object.entries(row.named_identities ?? {}).map(([id, value]) => {
    uuid(id, 'Named identity')
    if (!object(value)) throw fail('cloud_protocol_error', 'Named identity row is invalid')
    return [id, deliveryIdentity(value.gugu_number, value.display_name, value.type)]
  }))
  if (sender) identities.set(sender, deliveryIdentity(row.sender_gugu_number, row.sender_display_name, row.sender_type))
  const toUserIds = row.to_user_ids
  if (toUserIds != null && !Array.isArray(toUserIds)) throw fail('cloud_protocol_error', 'Inbox recipients are invalid')
  const recipients = toUserIds == null ? null : toUserIds.map(value => value === '*' ? value : uuid(value, 'Recipient'))
  // A server notice whispered to this agent (a reaction) has no sender; its one recipient is the agent.
  if (row.is_whisper === true && (recipients?.length !== 1 || recipients[0] === '*' || (!sender && recipients[0] !== agent))) throw fail('cloud_protocol_error', 'Private inbox message has no exact whisper pair')
  const replyId = optionalUUID(row.reply_to_message_id, 'Reply message'), replySender = optionalUUID(row.reply_to_sender_user_id, 'Reply sender')
  // A text file is read by its link; of any other file the agent has what was sent. The line starts as the shared reader's
  // does, so the conversation page draws the file and not the line.
  const file = optionalUUID(row.file_item_id, 'File')
  const reads = file ? `Folder file gugu-file://${file} : phone_file_read opens it if it is text of up to 1 MB; no other file opens on this iPhone.` : 'This iPhone cannot open this file.'
  const content = row.content_type === 'attachment' ? `${row.content}\n[${reads} If it cannot be opened, reply from the name, type and caption above, and say so if the contents are needed.]` : row.content
  const messageContext = buildAgentMentionContext(content, recipients, identities, agent)
  const envelope = buildAgentDeliveryEnvelope({ guguUserId: agent, chatId: chat, messageId: id, seq: row.seq, senderUserId: sender,
    contentType: row.content_type, widgetId: typeof row.widget_id === 'string' ? row.widget_id : null, content,
    replyTo: replyId && replySender ? { messageId: replyId, senderUserId: replySender, content: typeof row.reply_to_content === 'string' ? row.reply_to_content : '' } : null,
    whisperTo: row.is_whisper === true ? recipients : null, viaApp: typeof row.via_app === 'string' ? row.via_app : null, viaWebhook }, identities,
  { publicId: typeof row.chat_public_id === 'number' ? row.chat_public_id : null, name: typeof row.chat_name === 'string' ? row.chat_name : null, kind: row.chat_kind,
    ownDm: row.chat_kind === 'dm' && sender === owner }, formatDeliveryTimestamp(row.created_at), null,
  { message: 'message_send' }, { listenMode: resolveListenModeDefault(row.listen_mode), messageContext })
  return { sourceMessageId: id, seq: row.seq, chatId: chat, envelope,
    route: { kind: 'chat', chatId: chat, sourceMessageId: id, senderUserId: sender, whisper: row.is_whisper === true } }
}
