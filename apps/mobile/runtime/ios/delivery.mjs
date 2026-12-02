import { buildAgentDeliveryEnvelope, buildAgentMentionContext, formatDeliveryTimestamp, identityShown } from '../../../../packages/core/src/local/agent/deliveryEnvelope.ts'
import { buildThreadBootstrapBody } from '../../../../packages/core/src/local/agent/threadBootstrap.ts'
import { resolveListenModeDefault } from '../../../../packages/core/src/cloud/listenMode.ts'
import { parseSystemNotice } from '../../../../packages/core/src/shared/ui/systemNotice.ts'

const fail = (code, message) => Object.assign(new Error(message), { code })
const uuid = (value, label) => {
  if (typeof value !== 'string' || value.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw fail('cloud_protocol_error', `${label} is not a UUID`)
  return value
}
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const optionalUUID = (value, label) => value == null ? null : uuid(value, label)

// Native-only projection of an authoritative pull_agent_inbox_v2 row. This
// calls the shared sole envelope producer, never a second XML implementation.
// Credentials, permission decisions and attachment bytes are not projection input.
export function nativeChatDelivery(input) {
  if (!object(input) || !object(input.row)) throw fail('invalid_args', 'Authoritative inbox row is required')
  const agent = uuid(input.agentUserId, 'Agent'), owner = uuid(input.ownerId, 'Owner'), row = input.row
  const chat = uuid(row.chat_id, 'Chat'), id = uuid(row.id, 'Message')
  if (!Number.isSafeInteger(row.seq) || row.seq < 1 || typeof row.content !== 'string') throw fail('cloud_protocol_error', 'Inbox message content or sequence is invalid')
  if (!['dm', 'ai', 'group', 'topic'].includes(row.chat_kind)) throw fail('unsupported', 'Inbox chat kind is unsupported')
  if (!['file_item_id', 'file_version', 'file_blob_id'].every(key => Object.hasOwn(row, key))) throw fail('cloud_protocol_error', 'Inbox has no authoritative private attachment reference columns')
  if (!['text', 'system'].includes(row.content_type) || row.file_item_id != null || row.file_blob_id != null) throw fail('unsupported', 'Verified private inbox attachment adapter is required')
  if (!Object.hasOwn(row, 'client_message_id') || !Object.hasOwn(row, 'named_identities')) throw fail('cloud_protocol_error', 'Inbox has no client_message_id or named identities')
  if (row.client_message_id != null && typeof row.client_message_id !== 'string') throw fail('cloud_protocol_error', 'Inbox client_message_id is invalid')
  if (row.named_identities != null && !object(row.named_identities)) throw fail('cloud_protocol_error', 'Inbox named identities are invalid')
  if (typeof row.created_at !== 'string' || !Number.isFinite(new Date(row.created_at).getTime())) throw fail('cloud_protocol_error', 'Inbox timestamp is invalid')
  const sender = optionalUUID(row.sender_user_id, 'Sender')
  if (!sender && row.content_type !== 'system') throw fail('cloud_protocol_error', 'Only a system message may have no sender')
  const identities = new Map(Object.entries(row.named_identities ?? {}).map(([id, value]) => {
    uuid(id, 'Named identity')
    if (!object(value)) throw fail('cloud_protocol_error', 'Named identity row is invalid')
    return [id, { guguNumber: typeof value.gugu_number === 'number' ? value.gugu_number : null,
      displayName: typeof value.display_name === 'string' && value.display_name.trim() ? value.display_name.trim() : null,
      isAgent: value.type === 'agent' }]
  }))
  if (sender) identities.set(sender, { guguNumber: typeof row.sender_gugu_number === 'number' ? row.sender_gugu_number : null,
    displayName: typeof row.sender_display_name === 'string' && row.sender_display_name.trim() ? row.sender_display_name.trim() : null,
    isAgent: row.sender_type === 'agent' })
  let recipients = null
  if (row.to_user_ids != null) {
    if (!Array.isArray(row.to_user_ids)) throw fail('cloud_protocol_error', 'Inbox recipients are invalid')
    recipients = row.to_user_ids.map(value => value === '*' ? value : uuid(value, 'Recipient'))
  }
  // A server notice whispered to this agent (a reaction, its group rules) has no sender; its one recipient is the agent.
  if (row.is_whisper === true && (recipients?.length !== 1 || recipients[0] === '*' || (!sender && recipients[0] !== agent))) throw fail('cloud_protocol_error', 'Private inbox message has no exact whisper pair')
  const replyId = optionalUUID(row.reply_to_message_id, 'Reply message'), replySender = optionalUUID(row.reply_to_sender_user_id, 'Reply sender')
  const thread = optionalUUID(row.thread_root_id, 'Thread') ?? (row.is_thread_root === true ? id : null)
  // GUYI-AI/gugu-dev#1992 the server's group-rules notice: its rules go in as <group_rules>, kept for the next turn.
  const notice = parseSystemNotice({ id, content_type: row.content_type, sender_user_id: sender, client_message_id: row.client_message_id ?? null })
  const groupRules = notice?.kind === 'group-rules' ? { text: notice.cleared ? null : row.content } : null
  let threadContext = null
  if (input.threadMessages != null) {
    if (!thread || !Array.isArray(input.threadMessages)) throw fail('invalid_args', 'Thread bootstrap requires an authoritative thread')
    const messages = input.threadMessages.map(message => {
      if (!object(message) || typeof message.content !== 'string' || typeof message.created_at !== 'string') throw fail('cloud_protocol_error', 'Thread bootstrap row is invalid')
      return { senderUserId: uuid(message.sender_user_id, 'Thread sender'), content: message.content, createdAt: message.created_at,
        ...(Number.isSafeInteger(message.seq) ? { seq: message.seq } : {}) }
    })
    threadContext = buildThreadBootstrapBody(messages, { selfAgentUserId: agent, labelFor: id => identityShown(identities, id) ?? `user:${id}` })
  }
  const content = groupRules ? '' : row.content
  const messageContext = buildAgentMentionContext(content, recipients, identities, agent)
  const envelope = buildAgentDeliveryEnvelope({ guguUserId: agent, chatId: chat, messageId: id, seq: row.seq, senderUserId: sender,
    contentType: row.content_type, content,
    replyTo: replyId && replySender ? { messageId: replyId, senderUserId: replySender, content: typeof row.reply_to_content === 'string' ? row.reply_to_content : '' } : null,
    threadRootId: thread, whisperTo: row.is_whisper === true ? recipients : null, viaApp: typeof row.via_app === 'string' ? row.via_app : null }, identities,
  { publicId: typeof row.chat_public_id === 'number' ? row.chat_public_id : null, name: typeof row.chat_name === 'string' ? row.chat_name : null, kind: row.chat_kind,
    ownDm: (row.chat_kind === 'dm' || row.chat_kind === 'ai') && sender === owner }, formatDeliveryTimestamp(row.created_at), null,
  { message: 'message_send' }, { listenMode: resolveListenModeDefault(row.listen_mode), messageContext, threadContext, groupRules })
  return { sourceMessageId: id, seq: row.seq, chatId: chat, envelope,
    route: { kind: 'chat', chatId: chat, sourceMessageId: id, senderUserId: sender, threadRootId: thread, whisper: row.is_whisper === true },
    deferKey: groupRules ? `host:group-rules:${chat}` : null }
}
