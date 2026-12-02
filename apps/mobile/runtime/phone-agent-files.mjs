import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { receivePhoneDeviceFile } from '../../desktop/shared/phone-device-file.ts'
import { commitAttachment, declareAttachment, finishDeclaredAttachment } from '../../../packages/core/src/cloud/attachmentsApi.ts'
import { groupFileLink, parseConversationLink, parseGroupFileLink } from '../../../packages/core/src/shared/ui/guguLink.ts'
import { readDocumentNow } from '../../desktop/src/session/shared/extensions/chat-folder-text.ts'
import { attachmentFolderLine, turnAttachmentText } from '../../../packages/core/src/shared/attachmentFolderLine.ts'
import { createNodeFileResolver, saveFileHandle } from '../../../packages/core/src/local/files/fileSnapshots.ts'
import { resolveAttachmentMimeType } from '../../../packages/core/src/shared/imageMime.mjs'
import { phoneArtifactListTool, phoneTextFileTool } from './phone-agent-file-read.mjs'
import { phoneTextWriteTool } from './phone-agent-file-write.mjs'
import { createPhoneChatAccess } from './phone-agent-chat.mjs'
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

function requireTurnFileDigest(ref, digests) {
  const expected = digests?.find(value => value.itemId === ref.itemId)
  if (!expected) throw new Error('The original first-input file digest is missing')
  return expected
}

function verifyTurnFileDigest(expected, actual) {
  if (actual.sha256 !== expected.sha256 || actual.sizeBytes !== expected.sizeBytes) throw new Error('The first-input attachment bytes changed')
}

function verifyTurnFilePlacement(full, store, agent, ref) {
  const revision = full.revision
  if (full.reader.accountId !== store.state.ownerId || full.reader.actorId !== agent.agentUserId
    || revision.chat_id !== agent.chatId || revision.item_id !== ref.itemId) throw new Error('The placed file does not belong to this task DM')
  return revision
}

/**
 * A task turn's attachments on a phone that hosts its agent (P3): files of the agent's DM folder, placed there by the owner — read as the agent (like any file it reads), fetched into this agent's downloads, registered as its artifacts, and read in the same lines
 * as a desktop agent reads them (`attachmentLocationLines`). The phone's prompt is text: an image is its path.
 */
export function phoneTurnFiles({ store, cloud, warn = console.warn }) {
  const files = createNodeFileResolver(join(store.directory, 'file-cache'), () => cloud.attachmentEndpoint())
  const cached = new Map()
  const keyOf = (agent, ref) => JSON.stringify([agent.sessionId, ref.itemId])
  const localPathOf = async (agent, ref, signal) => {
    const key = keyOf(agent, ref)
    const saved = cached.get(key)
    if (saved && (await stat(saved).catch(() => null))?.isFile()) return saved
    cached.delete(key)
    const full = await files({ item_id: ref.itemId }, { accountId: store.state.ownerId, actorId: agent.agentUserId }, { signal })
    if (full.status !== 'ready') throw new Error('File is no longer available')
    const file = await saveFileHandle(full, join(store.directory, 'downloads', agent.sessionId), ref.name)
    const artifact = await registerArtifact({ store, agent, groups: [], file: { file_path: file.file_path, name: file.file_name, size: file.size_bytes, sha256: file.sha256, mime_type: file.content_type } })
    cached.set(key, artifact.file_path)
    return artifact.file_path
  }
  const turn = async (agent, refs, signal, options = {}) => {
    const parts = []
    for (const ref of refs) {
      let localPath = null
      try {
        if (options.requireComplete) {
          const expected = requireTurnFileDigest(ref, options.expectedFileDigests)
          const actual = await turn.placementFact(agent, ref, signal)
          verifyTurnFileDigest(expected, actual)
        }
        localPath = await localPathOf(agent, ref, signal)
      } catch (error) {
        if (options.requireComplete) throw error
        warn(`Task attachment could not be saved: sessionId=${agent.sessionId} itemId=${ref.itemId} reason=${error instanceof Error ? error.message : String(error)}`)
      }
      parts.push(turnAttachmentText(ref, localPath ? { localPath } : null))
    }
    return { text: parts.join('\n\n') }
  }
  turn.prefetch = (agent, refs, signal) => Promise.all(refs.map(async ref => {
    try { await localPathOf(agent, ref, signal); return { itemId: ref.itemId, ok: true } }
    catch (error) { return { itemId: ref.itemId, ok: false, error: error instanceof Error ? error.message : String(error), code: error?.code } }
  }))
  turn.placementFact = async (agent, ref, signal) => {
    const full = await files({ item_id: ref.itemId }, { accountId: store.state.ownerId, actorId: agent.agentUserId }, { signal })
    if (full.status !== 'ready') throw new Error('The placed file is not available yet')
    try {
      const revision = verifyTurnFilePlacement(full, store, agent, ref)
      const saved = await saveFileHandle(full, join(store.directory, 'downloads', agent.sessionId), ref.name)
      const artifact = await registerArtifact({ store, agent, groups: [], file: {
        file_path: saved.file_path, name: saved.file_name, size: saved.size_bytes, sha256: saved.sha256, mime_type: saved.content_type,
      } })
      cached.set(keyOf(agent, ref), artifact.file_path)
      return { agentUserId: agent.agentUserId, chatId: revision.chat_id, itemId: revision.item_id, sizeBytes: saved.size_bytes, sha256: saved.sha256 }
    } finally { await full.dispose() }
  }
  return turn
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

export async function authorizedPhoneArtifact({ agent, job, store, authorize }, path) {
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

function phoneSendFileTool({ access, agent, job, cloud, store, authorize, emit }) {
  const artifact = (path) => authorizedPhoneArtifact({ agent, job, store, authorize }, path)
  return {
    name: 'message_send_file', label: 'Send phone file', description: 'Send, as your own Agent identity, a complete private file returned by a phone media read or download_file as a Gugu attachment. Pass only file_path, never file content or base64; permissions, membership and the file hash are rechecked before sending.',
    parameters: { type: 'object', required: ['chat_id', 'file_path'], properties: { chat_id: { type: 'string' }, file_path: { type: 'string' }, file_name: { type: 'string' }, mime_type: { type: 'string' }, caption: { type: 'string' }, to_user_ids: { type: 'array', items: { type: 'string' } }, reply_to_message_id: { type: 'string' },
      read_only: { type: 'boolean', description: 'The sent file can never be changed, by anyone.' } } },
    execute: async (_callId, args) => {
      const id = await access.chatId(args.chat_id)
      const recipients = args.to_user_ids ? await Promise.all(args.to_user_ids.map(access.userId)) : []
      await access.beforeWrite(id, recipients)
      const { replyToMessageId: replyTo, threadRootId } = await access.replyTarget(args.reply_to_message_id, id)
      const { file, bytes } = await artifact(args.file_path)
      const groups = [...new Set([...(job.usedGroups ?? []), ...file.groups])]
      await authorize(groups, file)
      const name = args.file_name?.trim() || file.name || basename(file.file_path)
      const messageId = stableId('phone-file-message', agent.agentUserId, job.id, id, file.sha256, name, recipients, args.caption ?? '')
      store.state.fileOutbox ??= {}
      const entry = store.state.fileOutbox[messageId] ??= { id: messageId, agentUserId: agent.agentUserId, artifactId: file.artifact_id, groups, status: 'pending', chatId: id, fileName: name, recipients, caption: args.caption ?? '', replyToMessageId: replyTo, threadRootId, readOnly: args.read_only === true }
      if (entry.status === 'sent') return result({ ok: true, message_id: `msg:${messageId}`, chat_id: id })
      await store.save()
      let endpoint = await cloud.attachmentEndpoint()
      const contentType = resolveAttachmentMimeType(name, args.mime_type ?? file.mime_type)
      // The message goes with the file's index; its bytes follow it. A committed message keeps its original staging key.
      let declared = entry.stagingKey ? { staging_key: entry.stagingKey, sha256: entry.sha256, size_bytes: entry.sizeBytes } : null
      if (!declared) {
        declared = await declareAttachment(endpoint, { bytes, contentType }, { chat_id: id, as: agent.agentUserId, request_id: messageId })
        Object.assign(entry, { stagingKey: declared.staging_key, sha256: declared.sha256, sizeBytes: declared.size_bytes })
        await store.save()
      }
      if (entry.status === 'committed') return await finishSend()
      // Declaring is not delivery. Recheck and refresh the short owner token before commit.
      await authorize(groups, file); await access.beforeWrite(id, recipients)
      endpoint = await cloud.attachmentEndpoint()
      const message = await commitAttachment(endpoint, { staging_key: entry.stagingKey, sha256: entry.sha256, size_bytes: entry.sizeBytes, message_id: messageId, chat_id: id, sender_user_id: agent.agentUserId, file_name: name, content_type: contentType, to_user_ids: recipients, reply_to_message_id: entry.replyToMessageId, thread_root_id: entry.threadRootId ?? null, is_thread_root: false, is_whisper: false, caption: args.caption, ...(entry.readOnly ? { read_only: true } : {}) })
      if (message.id !== messageId) throw new Error('The file send receipt does not match the request; check message history before retrying')
      entry.status = 'committed'; entry.sentAt = new Date().toISOString()
      job.sent = [...new Set([...(job.sent ?? []), messageId])]
      await store.save(); emit({ type: 'file_sent', sessionId: agent.sessionId, agentUserId: agent.agentUserId, messageId, chatId: id })
      return await finishSend()
      async function finishSend() {
        // An entry kept from before declarations uploaded its bytes first: there is nothing to finish.
        if (entry.sha256) await finishDeclaredAttachment(await cloud.attachmentEndpoint(), declared, { bytes, name, contentType }, { id: messageId, chat_id: id, as: agent.agentUserId })
        entry.status = 'sent'; await store.save()
        return result({ ok: true, message_id: `msg:${messageId}`, chat_id: id, file_name: name, size: file.size })
      }
    },
  }
}

function phoneDownloadFileTool({ agent, store, files, folderItem, liveDocument }) {
  return {
    name: 'download_file', label: 'Read chat file', description: 'Save one chat file, as it is now, to the private App directory on this phone; returns file_path and sha256, its link (give it to people) and, unless the file is read-only, its file link with the stamp it was read at. The bytes do not enter the text context.',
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
        return result({ ...saved, link: text })
      }
      const link = parseGroupFileLink(text)
      if (!link) throw new Error(`file must be a gugu-file://<item_id> or gugu-chat://<chat_id>/<message_id> link, not ${JSON.stringify(args.file)}`)
      const item = await folderItem(link.itemId)
      if (!item) throw new Error('This file is deleted or not visible')
      // A live text file is its text from the file service, with the stamp file_put hands back (gugu-dev#1865).
      const now = item.kind === 'document' ? await liveDocument(item) : null
      const full = now ?? await files({ item_id: link.itemId }, { accountId: store.state.ownerId, actorId: agent.agentUserId }, { signal })
      if (full.status !== 'ready') throw new Error('This file is deleted or not visible')
      const file = await saveFileHandle(full, join(store.directory, 'downloads', agent.sessionId))
      const saved = await registerArtifact({ store, agent, groups: [], file: { file_path: file.file_path, name: file.file_name, size: file.size_bytes, sha256: file.sha256, mime_type: file.content_type } })
      const stamp = item.read_only === true ? undefined : full.revision.updated_at
      return result({ ...saved, link: groupFileLink(link.itemId), ...(stamp ? { file: groupFileLink(link.itemId, { stamp }) } : {}),
        next: attachmentFolderLine(link.itemId, { stamp, readOnly: item.read_only === true }) })
    },
  }
}

export function phoneFileTools({ agent, job, cloud, store, authorize, emit }) {
  const access = createPhoneChatAccess({ agent, cloud, store })
  const files = createNodeFileResolver(join(store.directory, 'file-cache'), () => cloud.attachmentEndpoint())
  /** A folder file as this agent reads it: its row, or null when the agent may not read it. */
  const folderItem = async (itemId) => (await cloud.rpc('chat', 'workspace_get_as', { p_item_id: itemId, p_as_user_id: agent.agentUserId }) ?? [])[0] ?? null
  /** A folder file that is a live text file, as it is now: its text from the file service with its stamp. */
  const liveDocument = async (item) => {
    const endpoint = await cloud.attachmentEndpoint()
    const token = endpoint.getAccessToken ? await endpoint.getAccessToken() : endpoint.token
    const now = await readDocumentNow({ filesUrl: () => `${endpoint.supabaseUrl.replace(/\/+$/, '')}/files`, fetch: (...args) => fetch(...args) }, token, item.id, agent.agentUserId)
    const bytes = new TextEncoder().encode(now.text)
    return {
      status: 'ready', purpose: 'file', reader: { accountId: store.state.ownerId, actorId: agent.agentUserId },
      revision: { source: 'managed-object', item_id: item.id, chat_id: item.chat_id, file_name: item.filename,
        content_type: item.content_type || resolveAttachmentMimeType(item.filename, undefined), size_bytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'), ...(now.updatedAt ? { updated_at: now.updatedAt } : {}) },
      read: async (offset, length) => bytes.slice(offset, offset + length),
      async *stream() { yield bytes },
      dispose: async () => {},
    }
  }
  return [
    phoneArtifactListTool({ agent, job, store, authorize }),
    phoneTextFileTool({ agent, job, store, authorize }),
    phoneTextWriteTool({ agent, job, store, authorize, registerArtifact }),
    phoneSendFileTool({ access, agent, job, cloud, store, authorize, emit }),
    phoneDownloadFileTool({ agent, store, files, folderItem, liveDocument }),
  ]
}
