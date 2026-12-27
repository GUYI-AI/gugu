import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { receivePhoneDeviceFile } from '../../desktop/shared/phone-device-file.ts'
import { placeAttachment, sendAttachments, withUploadedAttachment } from '../../../packages/core/src/cloud/attachmentsApi.ts'
import { namesNoOneRefusal } from '../../../packages/core/src/cloud/recipientsRequired.ts'
import { groupFileLink, parseConversationLink, parseGroupFileLink } from '../../../packages/core/src/shared/ui/guguLink.ts'
import { confirmedStickerReceipt } from '../../../packages/core/src/shared/ui/stickerExpressions.ts'
import { ATTACHMENTS_FOLDER, attachmentFolderLine } from '../../../packages/core/src/shared/attachmentFolderLine.ts'
import { createNodeFileResolver, saveFileHandle } from '../../../packages/core/src/local/files/fileSnapshots.ts'
import { resolveAttachmentMimeType } from '../../../packages/core/src/shared/imageMime.mjs'
import { mapWithConcurrency } from '../../../packages/core/src/shared/mapWithConcurrency.ts'
import { phoneReadTools } from './phone-table.mjs'
import { phoneArtifactListTool, phoneTextFileTool } from './phone-agent-file-read.mjs'
import { phoneTextWriteTool } from './phone-agent-file-write.mjs'
import { stableId, uuid } from './phone-agent-store.mjs'

const result = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], details: data })
const asResult = (data, id) => data?.ok === false ? { v: 1, call_id: id, ...data } : { v: 1, call_id: id, ok: true, data }

export async function registerArtifact({ store, agent, file, groups }) {
  file = { ...file, file_path: await realpath(file.file_path) }
  const id = stableId('phone-artifact', store.state.ownerId, agent.agentUserId, file.file_path, file.sha256)
  store.state.artifacts ??= {}
  store.state.artifacts[id] = { ...file, artifact_id: id, ownerId: store.state.ownerId, agentUserId: agent.agentUserId, sessionId: agent.sessionId, groups, createdAt: new Date().toISOString() }
  await store.save()
  const { permissionRequirements: _privateProof, ...shown } = file
  return { ...shown, artifact_id: id }
}

/** Media bytes stay between native and Node. Pi sees a complete private artifact, never a base64 string. */
export async function receivePhoneArtifact({ first, args, read, agent, job, signal, store, root, group }) {
  const id = randomUUID()
  const complete = await receivePhoneDeviceFile({ first: asResult(first, id), args, root: join(root, 'artifacts', store.state.ownerId, uuid(agent.sessionId)), signal, read: async (next) => asResult(await read(next), id) })
  if (!complete.ok) throw Object.assign(new Error(complete.message), { code: complete.code })
  if (!complete.data?.file_path) throw new Error('The phone did not return a complete file')
  const { pictures: _pictures, ...metadata } = complete.data
  const data = await registerArtifact({ store, agent, file: { ...metadata, permissionRequirements: structuredClone(job?.permissionRequirements ?? []) }, groups: [group] })
  if (job) { job.usedGroups = [...new Set([...(job.usedGroups ?? []), group])]; await store.save() }
  // Mobile Pi currently advertises text-only model input. Native thumbnails may be used
  // by device callers, but cannot be injected as image blocks into this model session.
  return { data, content: [{ type: 'text', text: JSON.stringify(data) }] }
}

async function authorizedPhoneArtifact({ agent, job, store, authorize }, path) {
    if (typeof path !== 'string') throw new Error('file_path must be a path returned by a phone tool or download_file')
    const file = Object.values(store.state.artifacts ?? {}).find((entry) => entry.file_path === path && entry.ownerId === store.state.ownerId && entry.agentUserId === agent.agentUserId)
    if (!file) throw new Error('You can only send complete files this phone Agent has read and registered; use a phone media read tool or download_file first')
    if (await realpath(path) !== path) throw new Error('The registered file path changed; not sent')
    const before = await stat(path)
    if (!before.isFile() || before.size !== file.size) throw new Error('The registered file changed; not sent')
    const bytes = await readFile(path)
    if (bytes.length !== before.size || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('The registered file content changed; not sent')
    await authorize([...new Set([...(job.usedGroups ?? []), ...file.groups])], file)
    return { file, bytes }
}

const NO_WHISPER_FILE = 'message_send: a file goes to the chat\'s folder, which every member sees; send it openly'

/** What the phone's file send refuses before anything is read: the arguments it does not take. */
function refuseFileSendArgs(args) {
  if (args.file !== undefined || args.stamp !== undefined) throw new Error('message_send on the phone sends a file_path only; a chat file is sent from a computer')
  if (args.whisper === true) throw new Error(NO_WHISPER_FILE)
  if (args.folder !== undefined && typeof args.folder !== 'string') throw new Error('folder is a path from the top (合同/2026); "" the top')
}

/** Where a file send goes. A whisper is refused: its file would sit in the folder for every member to see. */
async function openFileTarget(access, args, id) {
  const target = await access.sendTarget(args, id)
  if (target.isWhisper) throw new Error(NO_WHISPER_FILE)
  return target
}

/** The outbox entry's file into the chat's folder (its folder, read-only when asked), kept on the entry once placed. */
async function placeEntry(entry, { cloud, store, agent, bytes, contentType, checkActor }) {
  const endpoint = await cloud.attachmentEndpoint()
  const item = await withUploadedAttachment(endpoint, { bytes, name: entry.fileName, contentType }, { chat_id: entry.chatId, as: agent.agentUserId, request_id: entry.id },
    async stagingKey => {
      if (checkActor) await checkActor()
      return placeAttachment(endpoint, { staging_key: stagingKey, chat_id: entry.chatId, file_name: entry.fileName, folder: entry.folder, as_user_id: agent.agentUserId, content_type: contentType,
        ...(entry.readOnly ? { read_only: true } : {}) })
    })
  if (typeof item?.id !== 'string') throw new Error('The file was not placed in the chat\'s folder')
  entry.itemId = item.id; entry.status = 'placed'
  await store.save()
}

async function readSavedPicture(access, chatId, saved) {
  if ((await access.facts(chatId))?.kind !== 'group') throw new Error('Saved stickers send only as ordinary group images')
  if (typeof saved.callId !== 'string' || !saved.callId) throw new Error('Saved sticker delivery needs a tool invocation')
  const picture = await saved.load()
  const bytes = new Uint8Array(await picture.arrayBuffer())
  const hash = createHash('sha256').update(bytes).digest('hex')
  return { file: { name: picture.name, size: picture.size, groups: [], mime_type: picture.type, sha256: hash, artifact_id: `sticker-content:${hash}` }, bytes }
}

// Preserve the existing idempotency key for sends that aren't replies.
const replyIdentity = (replyTo) => replyTo ? [replyTo] : []

/**
 * @@@one-file-put - message_send's file_path on the phone: the same placement as the desktop's (file_put's): the file goes
 * into the chat's folder (附件 unless folder says otherwise), then the message names it by reference. Its outbox entry
 * keeps the folder file once placed, so a retry never places a second.
 */
export function phoneFileSender({ access, agent, job, cloud, store, authorize, emit }) {
  const artifact = (path) => authorizedPhoneArtifact({ agent, job, store, authorize }, path)
  /** One file of a send, in the chat's folder and ready to be named by its message (its outbox entry kept on disk). */
  const place = async (args, saved) => {
    refuseFileSendArgs(args)
    const id = await access.chatId(args.chat_id)
    const { replyToMessageId: replyTo, recipients: targets } = await openFileTarget(access, args, id)
    const recipients = targets ?? []
    const { file, bytes } = saved ? await readSavedPicture(access, id, saved) : await artifact(args.file_path)
    const groups = [...new Set([...(job.usedGroups ?? []), ...file.groups])]
    await authorize(groups, file)
    const name = args.file_name?.trim() || file.name || basename(file.file_path)
    const caption = typeof args.text === 'string' ? args.text : ''
    const folder = args.folder ?? ATTACHMENTS_FOLDER
    const sendGroup = args.sendGroup ?? null
    const messageId = saved ? stableId('phone-saved-sticker', agent.agentUserId, job.id, saved.callId)
      : stableId('phone-file-message', agent.agentUserId, job.id, id, file.sha256, name, recipients, caption, folder, sendGroup?.id ?? '',
        ...replyIdentity(replyTo))
    store.state.fileOutbox ??= {}
    const entry = store.state.fileOutbox[messageId] ??= { id: messageId, agentUserId: agent.agentUserId, artifactId: file.artifact_id, groups, status: 'pending', chatId: id, fileName: name, folder, recipients, caption, replyToMessageId: replyTo, readOnly: args.read_only === true, sendGroup }
    if (saved && JSON.stringify([entry.artifactId, entry.chatId, entry.recipients, entry.caption, entry.replyToMessageId])
      !== JSON.stringify([file.artifact_id, id, recipients, caption, replyTo])) {
      throw new Error('The saved-sticker invocation was already used with different content or destination')
    }
    if (entry.status !== 'sent') {
      await store.save()
      const contentType = resolveAttachmentMimeType(name, args.mime_type ?? file.mime_type)
      if (saved) await saved.checkActor()
      if (!entry.itemId) await placeEntry(entry, { cloud, store, agent, bytes, contentType, checkActor: saved?.checkActor })
      // Placing is not delivery. Recheck and refresh the short owner token before the message names the file.
      await authorize(groups, file); await access.beforeWrite(id, recipients)
    }
    return { entry, file, name, messageId, id, isSticker: !!saved }
  }
  /** Each placed file's message, written together (one send, one transaction), then its entry marked sent. */
  const deliver = async (placed) => {
    const due = placed.filter(({ entry }) => entry.status !== 'sent')
    if (due.length) {
      const messages = await sendAttachments(await cloud.attachmentEndpoint(), 'share', due.map(({ entry, messageId, id, isSticker }) => ({ item_id: entry.itemId, message_id: messageId, chat_id: id,
        sender_user_id: agent.agentUserId, to_user_ids: entry.recipients, reply_to_message_id: entry.replyToMessageId, thread_root_id: null,
        ...(entry.caption.trim() ? { caption: entry.caption } : {}),
        ...(isSticker ? { is_sticker: true } : {}),
        ...(entry.sendGroup ? { send_group_id: entry.sendGroup.id, send_group_size: entry.sendGroup.size } : {}) })))
        .catch((error) => { const namesNoOne = namesNoOneRefusal(error); throw namesNoOne ? new Error(namesNoOne) : error })
      due.forEach(({ messageId, entry }, index) => {
        if (messages[index]?.id !== messageId) throw new Error('The file send receipt does not match the request; check message history before retrying')
        const sticker = confirmedStickerReceipt(messages[index])
        if (sticker) entry.stickerReceipt = sticker
      })
      const sentAt = new Date().toISOString()
      for (const { entry } of due) { entry.status = 'sent'; entry.sentAt = sentAt }
      job.sent = [...new Set([...(job.sent ?? []), ...due.map(({ messageId }) => messageId)])]
      await store.save()
      for (const { messageId, id } of due) emit({ type: 'file_sent', sessionId: agent.sessionId, agentUserId: agent.agentUserId, messageId, chatId: id })
    }
    return placed.map(({ entry, file, name, messageId, id }) => ({ ok: true, message_id: `msg:${messageId}`, chat_id: id, file_name: name, size: file.size, file: groupFileLink(entry.itemId), ...entry.stickerReceipt }))
  }
  const send = async (args) => {
    const [sent] = await deliver([await place(args)])
    return result(sent)
  }
  send.savedSticker = async (args, callId, load, checkActor) => {
    const entry = await place(args, { callId, load, checkActor })
    await checkActor()
    const [sent] = await deliver([entry])
    return result(sent)
  }
  // The files are placed side by side (each its own outbox entry; the store's saves queue); the send keeps their order.
  send.group = async (argsList) => await deliver(await mapWithConcurrency(argsList, (args) => place(args)))
  return send
}

function phoneDownloadFileTool({ agent, store, files, folderItem }) {
  return {
    name: 'download_file', label: 'Read chat file', description: 'Save one chat file, as it is now, to the private App directory on this phone; returns file_path and sha256, its file link and, unless the file is read-only, the stamp it was read at. The bytes do not enter the text context. For people to look at it, send it as a file; a link in text only mentions it.',
    parameters: { type: 'object', required: ['file'], properties: { file: { type: 'string', description: 'gugu-file://<item_id> (a folder file), or gugu-chat://<chat_id>/<message_id> (an attachment kept outside the folder, as a whisper\'s)' } } },
    execute: async (_callId, args, signal) => {
      const text = String(args.file ?? '').trim()
      // An attachment kept outside the folder (a whisper's bytes): read by its message; the server lets only its readers.
      const message = parseConversationLink(text)
      if (message?.messageId) {
        const full = await files({ message_id: message.messageId }, { accountId: store.state.ownerId, actorId: agent.agentUserId }, { signal })
        if (full.status !== 'ready') throw new Error('This file is deleted or not visible')
        const file = await saveFileHandle(full, join(store.directory, 'downloads', agent.sessionId))
        const saved = await registerArtifact({ store, agent, groups: [], file: { file_path: file.file_path, name: file.file_name, size: file.size_bytes, sha256: file.sha256, mime_type: file.content_type } })
        return result({ ...saved, file: text })
      }
      const link = parseGroupFileLink(text)
      if (!link) throw new Error(`file must be a gugu-file://<item_id> or gugu-chat://<chat_id>/<message_id> link, not ${JSON.stringify(args.file)}`)
      const item = await folderItem(link.itemId)
      if (!item) throw new Error('This file is deleted or not visible')
      // The file as it is now (a live text file: its text now), with the stamp file_put hands back (gugu-dev#1865).
      const full = await files({ item_id: link.itemId }, { accountId: store.state.ownerId, actorId: agent.agentUserId }, { signal })
      if (full.status !== 'ready') throw new Error('This file is deleted or not visible')
      const file = await saveFileHandle(full, join(store.directory, 'downloads', agent.sessionId))
      const saved = await registerArtifact({ store, agent, groups: [], file: { file_path: file.file_path, name: file.file_name, size: file.size_bytes, sha256: file.sha256, mime_type: file.content_type } })
      const stamp = item.read_only === true ? undefined : full.revision.updated_at
      return result({ ...saved, file: groupFileLink(link.itemId), ...(stamp ? { stamp } : {}),
        next: attachmentFolderLine(link.itemId, { stamp, readOnly: item.read_only === true }) })
    },
  }
}

export function phoneFileTools({ agent, job, cloud, store, authorize }) {
  const files = createNodeFileResolver(join(store.directory, 'file-cache'), () => cloud.attachmentEndpoint())
  /** A folder file as this agent reads it: its row, or null when the agent may not read it. */
  const folderItem = async (itemId) => (await cloud.rpc('chat', 'workspace_get_as', { p_item_id: itemId, p_as_user_id: agent.agentUserId }) ?? [])[0] ?? null
  const download = phoneDownloadFileTool({ agent, store, files, folderItem })
  return [
    phoneArtifactListTool({ agent, job, store, authorize }),
    ...phoneReadTools(phoneTextFileTool({ agent, job, store, authorize, download })),
    phoneTextWriteTool({ agent, job, store, authorize, registerArtifact }),
    download,
  ]
}
