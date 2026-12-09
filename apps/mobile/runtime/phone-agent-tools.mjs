import { recordPhoneOwnerNotice } from './phone-conversation-publications.mjs'
import { stableId, uuid } from './phone-agent-store.mjs'
import { createPhoneChatAccess } from './phone-agent-chat.mjs'
import { phoneFileSender } from './phone-agent-files.mjs'
import { expressionBackendError } from '../../../packages/core/src/shared/ui/agentExpressionCompatibility.ts'
import { AGENT_REACTION_DESCRIPTION, REACTION_EMOJIS, REACTION_MESSAGE_ADDRESS, readAgentReaction, reactionReceipt } from '../../../packages/core/src/shared/ui/agentReaction.ts'
import { groupFileLink } from '../../../packages/core/src/shared/ui/guguLink.ts'
import { SEND_GROUP_MAX_FILES } from '../../../packages/core/src/cloud/attachmentsApi.ts'
import { agentStickerRows, assertActiveStickerOwner, readAgentSticker, stickerNameForSend } from '../../../packages/core/src/shared/ui/agentStickerLibrary.ts'
import { assertStickerReuseGroup, resolveStickerReuse, STICKER_REUSE_DESCRIPTION } from '../../../packages/core/src/shared/ui/stickerExpressions.ts'

const toolResult = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], details: data })
const text = (value, name) => { if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`); return value.trim() }
const bare = (value, prefix) => value.startsWith(`${prefix}:`) ? value.slice(prefix.length + 1) : value
const rowOf = (data) => Array.isArray(data) ? data[0] : data

/** The Pi tools are real Gugu writes with the agent's own sender identity. */
export function phoneCommunicationTools({ agent, job, cloud, store, deviceId, sendSession, emit, publicationQueued = () => {}, authorize }) {
  const chatAccess = createPhoneChatAccess({ agent, cloud, store })
  const chatId = async (value) => chatAccess.chatId(text(value, 'chat_id'))
  const userId = async (value) => {
    if (value.startsWith('user:')) return uuid(bare(value, 'user'), 'recipient')
    if (value.startsWith('session:') || /^gugu:\d+$/.test(value)) return chatAccess.userId(value)
    throw new Error('Recipients must use a user:, gugu: or session: address')
  }
  const sendFile = phoneFileSender({ access: chatAccess, agent, job, cloud, store, authorize, emit })
  const checkStickerActor = async () => {
    await authorize(job.usedGroups ?? [])
    const owner = store.state.ownerId
    if (!owner || !deviceId || agent.ownerId !== owner || agent.deviceId !== deviceId || store.state.agents[agent.agentUserId] !== agent) {
      throw new Error('The current Agent is not bound to the signed-in sticker owner')
    }
    // createPhoneAgentCloud already validates its JWT subject and authenticated user against the host owner.
    const { data, error } = await cloud.identity.from('active_users').select('id,type,owner_user_id,device_id').eq('id', agent.agentUserId).maybeSingle()
    if (error || data?.device_id !== deviceId) throw new Error('Could not verify the current sticker owner or device')
    assertActiveStickerOwner(data, agent.agentUserId, owner)
  }
  const stickerRpc = (name, args) => cloud.rpc('identity', name, args).catch(() => {
    throw new Error('Personal sticker library is unavailable on the current signed-in account')
  })
  // Several files at once are one send, as the composer's are: each placed and sent by the same sender, under one group,
  // the text on the last. The group is named from the send's own message id, as the desktop's is (`sendFileGroup`), so a
  // retried call joins the same send.
  const sendFiles = async (callId, args) => {
    const files = Array.isArray(args.files) ? args.files : []
    if (args.file_path !== undefined) throw new Error('message_send: give files, or file_path for one file; not both')
    if (files.length < 2 || files.length > SEND_GROUP_MAX_FILES) throw new Error(`message_send: files sends 2 to ${SEND_GROUP_MAX_FILES} files at once; one file is file_path`)
    const group = { id: stableId(stableId('phone-message', agent.agentUserId, job.id, callId), 'group'), size: files.length }
    const { files: _files, ...shared } = args
    // One send: every file placed, then their messages written together (the chat receives the send at once).
    const sent = await sendFile.group(files.map((file, index) => ({ ...shared, ...file, text: index === files.length - 1 ? args.text : undefined, sendGroup: group })))
    const { message_id, chat_id } = sent.at(-1)
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, message_id, chat_id, files: sent.map(({ message_id, file_name, file }) => ({ message_id, file_name, file })) }) }], details: { message_id, chat_id } }
  }
  const reuseSharedImage = async (callId, args, sourceAddress) => {
    await authorize(job.usedGroups ?? [])
    const id = await chatId(args.chat_id)
    assertStickerReuseGroup((await chatAccess.facts(id))?.kind, sourceAddress)
    const recipients = Array.isArray(args.to_user_ids) ? await Promise.all(args.to_user_ids.map(userId)) : []
    await chatAccess.beforeWrite(id, recipients)
    const { replyToMessageId, threadRootId } = await chatAccess.replyTarget(sourceAddress, id)
    if (threadRootId) throw new Error('message_send: reuse is only available on the main timeline')
    const caption = typeof args.text === 'string' ? args.text.trim() : ''
    const messageId = stableId('phone-reuse-sticker', agent.agentUserId, job.id, callId)
    const intent = [id, replyToMessageId, recipients, caption]
    store.state.fileOutbox ??= {}
    const entry = store.state.fileOutbox[messageId] ??= { kind: 'sticker-reuse', agentUserId: agent.agentUserId, intent, status: 'pending' }
    if (entry.kind !== 'sticker-reuse' || JSON.stringify(entry.intent) !== JSON.stringify(intent)) {
      throw new Error('message_send: this reuse call was already journaled with different intent')
    }
    // Journal before the write; never replay it in the background or return an old receipt without reauthorization.
    await store.save()
    await authorize(job.usedGroups ?? [])
    const data = rowOf(await cloud.rpc('chat', 'sticker_reshare_as', {
      p_chat_id: id, p_source_message_id: replyToMessageId, p_message_id: messageId, p_sender_user_id: agent.agentUserId,
      p_to_user_ids: recipients, p_caption: caption || null,
    }).catch(error => { throw expressionBackendError(error, 'sticker_reshare_as') }))
    if (data?.id !== messageId || typeof data.file_item_id !== 'string') throw new Error('message_send: the server did not confirm the reused sticker')
    const firstConfirmed = entry.status !== 'sent'
    entry.status = 'sent'
    job.sent = [...new Set([...(job.sent ?? []), messageId])]
    await store.save()
    if (firstConfirmed) emit({ type: 'file_sent', sessionId: agent.sessionId, agentUserId: agent.agentUserId, messageId, chatId: id })
    return toolResult({ ok: true, message_id: `msg:${messageId}`, chat_id: id, file: groupFileLink(data.file_item_id) })
  }
  const sendText = async (callId, args) => {
    await authorize(job.usedGroups ?? [])
    const id = await chatId(args.chat_id)
    const body = text(args.text, 'text')
    const recipients = Array.isArray(args.to_user_ids) ? await Promise.all(args.to_user_ids.map(userId)) : null
    await chatAccess.beforeWrite(id, recipients)
    if (args.whisper && recipients?.length !== 1) throw new Error('A whisper must name exactly one recipient')
    const { replyToMessageId, threadRootId } = await chatAccess.replyTarget(args.reply_to_message_id, id, args.whisper === true)
    const notice = id === agent.chatId && (!recipients?.length || recipients.includes(store.state.ownerId)) && deviceId
      ? recordPhoneOwnerNotice(store, job, agent, deviceId, callId, body) : null
    const messageId = notice?.publicationId ?? stableId('phone-message', agent.agentUserId, job.id, callId)
    const message = { id: messageId, chatId: id, agentUserId: agent.agentUserId, sessionId: agent.sessionId, usedGroups: [...(job.usedGroups ?? [])], permissionRequirements: structuredClone(job.permissionRequirements ?? []), toUserIds: recipients, content: body, replyToMessageId, threadRootId, isWhisper: args.whisper === true }
    const previous = store.state.outbox[messageId]
    if (previous && ['chatId', 'content', 'toUserIds', 'replyToMessageId', 'threadRootId', 'isWhisper'].some(key => JSON.stringify(previous[key]) !== JSON.stringify(message[key]))) throw new Error('phone message admission payload changed')
    store.state.outbox[messageId] ??= { ...message, status: 'pending', createdAt: new Date().toISOString() }
    await store.save()
    if (notice) publicationQueued()
    const data = await deliverPhoneOutbox(cloud, store, messageId, authorize)
    job.sent = [...new Set([...(job.sent ?? []), messageId])]
    await store.save()
    emit({ type: 'message_sent', sessionId: agent.sessionId, agentUserId: agent.agentUserId, chatId: id, messageId })
    return toolResult({ ok: true, message_id: `msg:${messageId}`, chat_id: id, message: data })
  }
  const messageSend = async (callId, args) => {
    const stickerName = stickerNameForSend(args)
    if (stickerName !== undefined) {
      return sendFile.savedSticker(args, callId, async () => {
        await checkStickerActor()
        const picture = await readAgentSticker(stickerRpc, stickerName)
        await checkStickerActor()
        return picture
      }, checkStickerActor)
    }
    const reuse = resolveStickerReuse(args)
    if (reuse) return reuseSharedImage(callId, args, reuse)
    if (args.files !== undefined) return sendFiles(callId, args)
    if (args.file_path !== undefined) return sendFile(args)
    return sendText(callId, args)
  }
  const reactToMessage = async (callId, args) => {
    const { messageId, emoji, on } = readAgentReaction(args)
    const startedAt = job.startedAt ?? job.createdAt
    if (typeof callId !== 'string' || !callId || typeof startedAt !== 'string') throw new Error('This reaction needs a recorded Agent job and tool invocation')
    await authorize(job.usedGroups ?? [])
    const id = await chatId(args.chat_id)
    await authorize(job.usedGroups ?? [])
    const data = await cloud.rpc('chat', 'set_agent_reaction_as', {
      p_chat_id: id, p_message_id: messageId, p_agent_user_id: agent.agentUserId, p_emoji: emoji, p_on: on,
      p_request_id: stableId('phone-message-reaction', agent.agentUserId, job.id, callId), p_started_at: startedAt,
    }).catch(error => { throw expressionBackendError(error, 'set_agent_reaction_as') })
    return toolResult({ status: 'confirmed', ...reactionReceipt(data, on) })
  }
  return [
    {
      name: 'message_react', label: 'React to a message', description: AGENT_REACTION_DESCRIPTION,
      parameters: { type: 'object', required: ['chat_id', 'reaction_to', 'emoji', 'on'], additionalProperties: false, properties: {
        chat_id: { type: 'string' }, reaction_to: { type: 'string', pattern: REACTION_MESSAGE_ADDRESS.source },
        emoji: { type: 'string', enum: REACTION_EMOJIS }, on: { type: 'boolean' },
      } },
      execute: reactToMessage,
    },
    {
      name: 'sticker_catalog', label: 'Find saved stickers', description: 'List names in your owner’s saved sticker library, optionally filtered by name. Does not send or edit stickers.',
      parameters: { type: 'object', additionalProperties: false, properties: { query: { type: 'string', maxLength: 64 } } },
      execute: async (_callId, args) => {
        if (Object.keys(args).some(key => key !== 'query')) throw new Error('sticker_catalog: only a name search is allowed')
        await checkStickerActor()
        const { matches, more } = await agentStickerRows(stickerRpc, args.query, true)
        await checkStickerActor()
        return toolResult({ names: [...matches.values()], more })
      },
    },
    {
      name: 'message_send', label: 'Send a Gugu message', description: 'Sends a message as your own Gugu Agent identity. Take chat_id from this turn\'s delivery or message_conversations, and recipient addresses from message_members. Replying to a chat delivery requires this tool; printing a final answer sends nothing. In a group, name recipients explicitly by typed address; when replying, pass reply_to_message_id. With file_path (a complete file a phone media read, phone_file_write or download_file returned; never content or base64) the file goes into the chat\'s folder and the text is its caption; permissions, membership and the file hash are rechecked before sending.',
      parameters: { type: 'object', required: ['chat_id'], properties: { chat_id: { type: 'string' }, text: { type: 'string' }, to_user_ids: { type: 'array', items: { type: 'string' } }, reply_to_message_id: { type: 'string', description: 'The message this replies to, in chat_id: its msg: id, its first 8+ characters, or #<seq>.' }, whisper: { type: 'boolean' },
        sticker_name: { type: 'string', minLength: 1, maxLength: 64, description: 'Exact name from sticker_catalog. Sends one saved picture as an ordinary group image.' },
        reuse_sticker_from: { type: 'string', minLength: 1, maxLength: 90, description: STICKER_REUSE_DESCRIPTION },
        file_path: { type: 'string', description: 'A file on this phone, as a phone tool or download_file returned it.' },
        file_name: { type: 'string', description: 'Default: the file\'s own name.' },
        mime_type: { type: 'string', description: 'Only if the suffix does not tell.' },
        folder: { type: 'string', description: 'Where the file goes: a path from the top, / between folders (合同/2026; "" the top), made when missing. Left out: 附件, the attachments folder.' },
        read_only: { type: 'boolean', description: 'A new file nobody can ever change.' },
        files: { type: 'array', minItems: 2, maxItems: SEND_GROUP_MAX_FILES, description: `2 to ${SEND_GROUP_MAX_FILES} files sent at once, as one send; folder and read_only apply to all; the text is the caption.`,
          items: { type: 'object', required: ['file_path'], properties: { file_path: { type: 'string' }, file_name: { type: 'string' }, mime_type: { type: 'string' } } } } } },
      execute: messageSend,
    },
    {
      name: 'message_rules', label: 'Read current group rules', description: 'Reads the current group rules of this chat and its source group as your Agent identity.',
      parameters: { type: 'object', required: ['chat_id'], properties: { chat_id: { type: 'string' } } },
      execute: async (_callId, args) => {
        const id = await chatId(args.chat_id)
        return toolResult({ chat_id: id, rules: await chatAccess.rules(id) })
      },
    },
    {
      name: 'session_message', label: 'Message another task Agent', description: 'Sends a message to a task session. Address recipients as session:<id>. When this turn came from session-direct, you must reply to the source session with this tool. The message travels over Gugu device RPC to the recipient\'s host.',
      parameters: { type: 'object', required: ['to', 'text'], properties: { to: { type: 'array', minItems: 1, items: { type: 'string' } }, text: { type: 'string' }, reply_to_message_id: { type: 'string' }, then: { type: 'string', enum: ['continue', 'wait', 'stop'] } } },
      execute: async (callId, args) => {
        await authorize(job.usedGroups ?? [])
        if (!Array.isArray(args.to) || !args.to.length) throw new Error('to is required')
        const ids = [...new Set(args.to.map((id) => uuid(bare(id, 'session'), 'session recipient')))]
        const result = await sendSession(agent, ids, text(args.text, 'text'), { reply_to_message_id: args.reply_to_message_id, then: args.then }, stableId(job.id, callId))
        job.sent = [...new Set([...(job.sent ?? []), callId])]
        await store.save()
        return toolResult(result)
      },
    },
    {
      name: 'profile_whoami', label: 'View your own identity', description: 'Returns your own real Gugu Agent identity and where you run on the phone.',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const { data, error } = await cloud.identity.from('active_users').select('id,display_name,gugu_number,owner_user_id,device_id').eq('id', agent.agentUserId).single()
        if (error) throw new Error(error.message)
        return toolResult({ user_id: `user:${agent.agentUserId}`, session_id: `session:${agent.sessionId}`, display_name: data.display_name, gugu_number: data.gugu_number, device_id: `device:${agent.deviceId}`, owner_user_id: `user:${store.state.ownerId}` })
      },
    },
  ]
}

export async function deliverPhoneOutbox(cloud, store, id, authorize = async () => undefined) {
  const message = store.state.outbox[id]
  if (!message) throw new Error('phone reply journal entry is missing')
  if (message.status === 'sent') return message.receipt
  if (message.status === 'revoked') throw new Error('Permission for this phone result was revoked; it cannot be delivered again')
  try { await authorize(message.usedGroups ?? [], message) } catch (error) {
    if (['revoked', 'not_granted', 'os_permission'].includes(error.code)) {
      message.status = 'revoked'; message.error = error.message
      await store.save()
    }
    throw error
  }
  const data = await cloud.rpc('chat', 'send_message_idempotent', {
    p_message_id: message.id, p_chat_id: message.chatId, p_sender_user_id: message.agentUserId,
    p_to_user_ids: message.toUserIds, p_content: message.content, p_content_type: 'text',
    p_reply_to_message_id: message.replyToMessageId, p_thread_root_id: message.threadRootId,
    p_is_thread_root: false, p_is_whisper: message.isWhisper,
  })
  const row = rowOf(data)
  if (!row || typeof row.id !== 'string') throw new Error('send_message_idempotent returned no message receipt')
  message.status = 'sent'; message.receipt = { id: row.id }; message.sentAt = new Date().toISOString()
  await store.save()
  return message.receipt
}
