import type { FolderUploadProgress, FolderUploadRequest } from '../../../electron/attachmentUploadHost'
import { rememberPictureSize } from './pictureSizes'
import { filePictureKey } from '../../components/markdown/pictureBox'
// 渲染层调 attachments 函数(core 的那一份客户端,packages/core/src/cloud/attachmentsApi.ts):这个构建的服务器,登录的人现在的令牌。
import { AttachmentsError, commitAttachment, declareAttachment, drawImagePreviews, placeAttachment, withUploadedAttachment, type AttachmentsEndpoint, type CommitArgs, type DeclaredAttachment } from '@gugu/core/cloud/attachmentsApi'
import { attachmentsEndpoint } from '../attachmentServer'
import { xhrAttachmentUpload } from '../attachmentUploadTransport'
import { beginAttachmentUpload } from '../attachmentUploads'
import { imageSize, mediaPreview } from '../imagePreview'
import { resolveFileMimeType, sniffFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { WORKSPACE_TEXT_MAX_BYTES, workspaceUploadKind } from '@gugu/core/shared/workspaceUpload.mjs'
import type { LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines'
import { rendererLogger } from '../log'
import { i18n } from '../../i18n'
import { pathOfFile } from '../fileOnDisk'
import { ATTACHMENTS_FOLDER } from '@gugu/core/shared/attachmentFolderLine'

// Every image this renderer uploads or declares (the phone's and the web's composer, a session turn's file) offers this preview.
drawImagePreviews({ draw: mediaPreview, videos: true, warn: error => rendererLogger('chat/attachment-uploads').warn({ error: String(error) }, 'Image preview offer failed') })

export { attachmentsEndpoint }

/**
 * Preparing does not publish a file. A cloud file is declared, not uploaded: its sha256 and size go into the message's
 * commit and its bytes go up behind it (attachmentUploads). On a desktop that keeps what it sends (its own file storage
 * setting) the file is `local`: published by the ordered commit with the same publisher as Apps and agents; its bytes
 * stay on this device. A whisper always carries its bytes.
 */
export type PreparedChatAttachment = { staging_key: string; sha256: string; size_bytes: number } | { local: File }
async function publishNative(args: Record<string, unknown>) {
  let answer: unknown
  try { answer = await window.electronAPI!.invoke('files:publish', args) }
  catch { throw new Error(i18n.t('attachmentView.fileUnavailable', { ns: 'messaging' })) }
  // A folder rule refused the file: the same refusal an upload gets, so the sender reads what the rule says.
  const refused = (answer as { refused?: { code: string; message: string; details?: string } } | null)?.refused
  if (refused) throw new AttachmentsError('publish', 400, refused.code, refused.message, refused.details)
  return answer
}
type NativeRefusal = { route: string; status: number; code: string; message: string; details?: string; limitBytes?: number }
/** The main process answers a server's refusal as data (an IPC error keeps only its message): thrown here as it was there. */
function refusedOrAnswer<T>(answer: T | { refused: NativeRefusal }): T {
  if (answer && typeof answer === 'object' && 'refused' in answer) {
    const { route, status, code, message, details, limitBytes } = answer.refused
    throw new AttachmentsError(route, status, code, message, details, undefined, undefined, limitBytes)
  }
  return answer as T
}
async function cloudChatAttachment(endpoint: AttachmentsEndpoint, file: File, scope: { chat_id: string; as: string; message_id: string }, signal?: AbortSignal): Promise<PreparedChatAttachment> {
  const name = file.name || 'file', contentType = resolveFileMimeType(file)
  const native = globalThis.window?.electronAPI
  const path = native ? pathOfFile(file) : ''
  signal?.throwIfAborted()
  const drop = () => { void native?.invoke('attachments:drop', { messageId: scope.message_id }).catch(error => rendererLogger('chat/attachment-uploads').warn({ error: String(error) }, 'Attachment upload cancellation failed')) }
  signal?.addEventListener('abort', drop, { once: true })
  let declared: DeclaredAttachment
  try {
    declared = native
      ? refusedOrAnswer(await native.invoke('attachments:declare', { file: { name, path, size: file.size, contentType, ...(!path ? { data: await file.arrayBuffer() } : {}) },
        chatId: scope.chat_id, as: scope.as, messageId: scope.message_id }) as DeclaredAttachment | { refused: NativeRefusal })
      : await declareAttachment(endpoint, { bytes: file, name, contentType }, { chat_id: scope.chat_id, as: scope.as, request_id: scope.message_id }, signal)
    signal?.throwIfAborted()
  } finally { signal?.removeEventListener('abort', drop) }
  // On desktop the native host knows where these bytes are (localAttachmentCopy asks it); elsewhere the renderer keeps them.
  if (!native) {
    try { await (await import('../attachmentLocalCopies')).keepSentAttachment(file, declared.sha256) }
    catch (error) { drop(); throw error }
  }
  if (signal?.aborted) { drop(); signal.throwIfAborted() }
  if (!native) void beginAttachmentUpload({ sha256: declared.sha256, messageId: scope.message_id, chatId: scope.chat_id, as: scope.as, pendingKey: declared.staging_key, name, contentType, size: file.size }, file, declared.plan ?? null)
  return { staging_key: declared.staging_key, sha256: declared.sha256, size_bytes: declared.size_bytes }
}
export async function prepareChatAttachment(endpoint: AttachmentsEndpoint, file: File, scope: { chat_id: string; as: string; is_whisper?: boolean; message_id: string }, signal?: AbortSignal): Promise<PreparedChatAttachment> {
  const native = globalThis.window?.electronAPI
  if (native && !scope.is_whisper && await publishNative({ chatId: scope.chat_id }) === true) return { local: file }
  return cloudChatAttachment(endpoint, file, scope, signal)
}
export async function commitPreparedChatAttachment(endpoint: AttachmentsEndpoint, prepared: PreparedChatAttachment, args: Omit<CommitArgs, 'staging_key'>): Promise<Record<string, unknown>> {
  if ('staging_key' in prepared) return commitAttachment(endpoint, { ...args, staging_key: prepared.staging_key, sha256: prepared.sha256, size_bytes: prepared.size_bytes })
  const file = prepared.local
  // A pasted file is memory-backed and has no disk path: hand main its bytes instead.
  const path = pathOfFile(file), data = path ? undefined : await file.arrayBuffer()
  const message = await publishKept({ name: file.name, path, size: file.size, contentType: resolveFileMimeType(file), ...(data && { data }) }, args)
  // This device's file storage setting changed to upload after planning: the same cloud provider must authorize any upload afresh.
  return message ?? commitPreparedChatAttachment(endpoint, await cloudChatAttachment(endpoint, file, { chat_id: args.chat_id, as: args.sender_user_id, message_id: args.message_id }), args)
}

/**
 * Several files this device keeps, published with their messages as one send (gugu#4903): the chat receives them
 * together. Answers their messages in order; null when this device now uploads what it sends.
 */
export async function publishKeptSend(files: readonly { file: File; message: Omit<CommitArgs, 'staging_key'> }[]): Promise<Record<string, unknown>[] | null> {
  if (files.some(({ message }) => message.is_whisper) || !window.electronAPI) throw new Error('Project file audience changed')
  const onDisk = await Promise.all(files.map(async ({ file, message }) => {
    // A pasted file is memory-backed and has no disk path: hand main its bytes instead.
    const path = pathOfFile(file), data = path ? undefined : await file.arrayBuffer()
    return { file: { name: file.name, path, size: file.size, contentType: resolveFileMimeType(file), ...(data && { data }) }, message }
  }))
  const rows = await publishNative({ chatId: files[0]!.message.chat_id, files: onDisk }) as { id: string; message?: Record<string, unknown> }[] | null
  if (!rows) return null
  return files.map(({ message: args }, index) => {
    const row = rows[index], message = row?.message
    if (!row || !message || message.id !== args.message_id || message.sender_user_id !== args.sender_user_id || message.chat_id !== args.chat_id || message.file_item_id !== row.id) throw new Error('Project attachment was not committed')
    return message
  })
}

/** A file this device keeps, named by where it is on disk: what a queued send keeps across a restart (never its bytes). */
export type DiskFile = { name: string; path: string; size: number; contentType: string }
export function diskFileOf(file: File): DiskFile | undefined {
  const path = pathOfFile(file)
  return path ? { name: file.name, path, size: file.size, contentType: resolveFileMimeType(file) } : undefined
}
/** Publishes a kept file from its disk path with its message; null when this device now uploads what it sends. */
export function publishDiskFile(file: DiskFile, args: Omit<CommitArgs, 'staging_key'>): Promise<Record<string, unknown> | null> {
  return publishKept(file, args)
}
async function publishKept(file: DiskFile & { data?: ArrayBuffer }, args: Omit<CommitArgs, 'staging_key'>): Promise<Record<string, unknown> | null> {
  if (args.is_whisper || !window.electronAPI) throw new Error('Project file audience changed')
  const row = await publishNative({ chatId: args.chat_id, file, message: args }) as { id: string; message?: Record<string, unknown> } | null
  if (!row) return null
  const message = row.message
  if (!message || message.id !== args.message_id || message.sender_user_id !== args.sender_user_id || message.chat_id !== args.chat_id || message.file_item_id !== row.id) throw new Error('Project attachment was not committed')
  return message
}

/** The chat whose folder a session turn's files go in (the agent's DM), and who puts them there. */
export type FolderFileTarget = { chatId: string; owner: string }

type PlacementOptions = { signal?: AbortSignal; onProgress?: (sent: number, total: number) => void }
type PlacedFile = { id: string; filename?: unknown }

async function placeDesktopFile(file: File, to: FolderFileTarget, name: string, contentType: string, document: boolean, options: PlacementOptions): Promise<PlacedFile> {
  const native = window.electronAPI!
  const { signal, onProgress } = options
  const path = pathOfFile(file)
  const selected = { name, path, size: file.size, contentType, ...(!path && { data: await file.arrayBuffer() }) }
  signal?.throwIfAborted()
  if (!document) {
    const local = await publishNative({ chatId: to.chatId, file: selected }) as PlacedFile | null
    signal?.throwIfAborted()
    if (local) {
      onProgress?.(file.size, file.size)
      return local
    }
  }
  const id = crypto.randomUUID()
  const request: FolderUploadRequest = { id, file: selected, chatId: to.chatId, owner: to.owner }
  const off = onProgress && native.eventOn('attachments:place-progress', data => {
    const event = data as FolderUploadProgress
    if (event.id === id && !signal?.aborted) onProgress(event.loaded, event.total)
  })
  const cancel = () => { void native.invoke('attachments:cancel-place', id).catch(error =>
    rendererLogger('chat/attachment-uploads').warn({ error: String(error) }, 'Attachment upload cancellation failed')) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const answer = await native.invoke('attachments:place', request) as PlacedFile | { refused: NativeRefusal }
    signal?.throwIfAborted()
    return refusedOrAnswer(answer)
  } finally {
    off?.()
    signal?.removeEventListener('abort', cancel)
  }
}

/**
 * Puts a file a person sends with a session turn into a chat's folder, with no message, as a Files upload does
 * (app-files-core `uploadAppFiles`): a stored file from a device that keeps what it sends stays on that device (the one
 * publisher, its own file storage setting); anything else, a text file included (a live document), goes up and the
 * server places it. Either way it goes in the attachments folder, as every file sent with no folder said does. Answers
 * the folder file, whose link the turn's words carry (`fileLinkLines`).
 */
export async function placeFolderFile(file: File, to: FolderFileTarget, options: PlacementOptions = {}): Promise<LinkedFolderFile> {
  const { signal, onProgress } = options
  const name = file.name || 'file', mimeType = await sniffFileMimeType(file)
  signal?.throwIfAborted()
  const native = globalThis.window?.electronAPI
  const document = file.size <= WORKSPACE_TEXT_MAX_BYTES && workspaceUploadKind(name, new Uint8Array(await file.arrayBuffer())).kind === 'document'
  signal?.throwIfAborted()
  let item: PlacedFile
  if (native) {
    item = await placeDesktopFile(file, to, name, mimeType, document, options)
  } else {
    const endpoint = await attachmentsEndpoint()
    const transfer = { ...endpoint, singleFormAttempt: true }
    item = await withUploadedAttachment(transfer, { bytes: file, name, contentType: mimeType }, { chat_id: to.chatId, as: to.owner }, staging_key => {
      signal?.throwIfAborted()
      return placeAttachment(endpoint, { staging_key, chat_id: to.chatId, file_name: name, folder: ATTACHMENTS_FOLDER, as_user_id: to.owner, content_type: mimeType })
    }, {
      signal, onProgress: onProgress && (progress => onProgress(progress.loaded, progress.total ?? file.size)),
      // The permit bounds the whole upload and XHR reports progress for its idle clock. Without a valid
      // expiry keep the bounded default: once the last byte leaves, the idle clock no longer runs.
      onPlan: plan => { transfer.upload = Number.isFinite(Date.parse(plan.expires_at ?? '')) ? xhrAttachmentUpload : endpoint.upload },
    }) as { id: string; filename?: unknown }
  }
  const size = mimeType.startsWith('image/') ? await imageSize(file) : undefined
  if (size) rememberPictureSize(filePictureKey({ itemId: item.id }), size)
  return { itemId: item.id, name: typeof item.filename === 'string' ? item.filename : name }
}
