import { rememberPictureSize } from './pictureSizes'
import { filePictureKey } from '../../components/markdown/pictureBox'
// 渲染层调 attachments 函数(core 的那一份客户端,packages/core/src/cloud/attachmentsApi.ts):这个构建的服务器,登录的人现在的令牌。
import { AttachmentsError, commitAttachment, commitDeclaredAttachment, prepareDeclaredAttachment, declareAttachment, type DeclaredCommitArgs, drawImagePreviews, placeAttachment, withUploadedAttachment, type AttachmentsEndpoint, type CommitArgs, type DeclaredAttachment } from '@gugu/core/cloud/attachmentsApi'
import { attachmentsEndpoint } from '../attachmentServer'
import { beginAttachmentUpload, beginBatchUpload, holdAttachmentUpload } from '../attachmentUploads'
import { imagePreview, imageSize } from '../imagePreview'
import { resolveFileMimeType, sniffFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { WORKSPACE_TEXT_MAX_BYTES, workspaceUploadKind } from '@gugu/core/shared/workspaceUpload.mjs'
import type { LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines'
import { rendererLogger } from '../log'
import { i18n } from '../../i18n'
import { pathOfFile } from '../fileOnDisk'

// Every image this renderer uploads or declares (the phone's and the web's composer, a session turn's file) offers this preview.
drawImagePreviews({ draw: imagePreview, warn: error => rendererLogger('chat/attachment-uploads').warn({ error: String(error) }, 'Image preview offer failed') })

export { attachmentsEndpoint }

/**
 * Preparing does not publish a file. A cloud file is declared, not uploaded: its sha256 and size go into the message's
 * commit and its bytes go up behind it (attachmentUploads). On a desktop that keeps what it sends (its own file storage
 * setting) the file is `local`: published by the ordered commit with the same publisher as Apps and agents; its bytes
 * stay on this device. A whisper always carries its bytes.
 */
type PreparedCloudFile = { sha256: string; size_bytes: number }
export type PreparedChatAttachment = PreparedCloudFile | (PreparedCloudFile & { staging_key: string }) | { local: File }
async function publishNative(args: Record<string, unknown>) {
  let answer: unknown
  try { answer = await window.electronAPI!.invoke('files:publish', args) }
  catch { throw new Error(i18n.t('attachmentView.fileUnavailable', { ns: 'messaging' })) }
  // A folder rule refused the file: the same refusal an upload gets, so the sender reads what the rule says.
  const refused = (answer as { refused?: { code: string; message: string; details?: string } } | null)?.refused
  if (refused) throw new AttachmentsError('publish', 400, refused.code, refused.message, refused.details)
  return answer
}
type NativeRefusal = { route: string; status: number; code: string; message: string; details?: string }
/** The main process answers a server's refusal as data (an IPC error keeps only its message): thrown here as it was there. */
function refusedOrAnswer<T>(answer: T | { refused: NativeRefusal }): T {
  if (answer && typeof answer === 'object' && 'refused' in answer) {
    const { route, status, code, message, details } = answer.refused
    throw new AttachmentsError(route, status, code, message, details)
  }
  return answer as T
}
async function cloudChatAttachment(endpoint: AttachmentsEndpoint, file: File, scope: { chat_id: string; as: string; message_id: string; batch?: boolean }, signal?: AbortSignal): Promise<PreparedChatAttachment> {
  const name = file.name || 'file', contentType = resolveFileMimeType(file)
  const native = globalThis.window?.electronAPI
  const path = native ? pathOfFile(file) : ''
  signal?.throwIfAborted()
  const drop = () => { void native?.invoke('attachments:drop', { messageId: scope.message_id }).catch(error => rendererLogger('chat/attachment-uploads').warn({ error: String(error) }, 'Attachment upload cancellation failed')) }
  signal?.addEventListener('abort', drop, { once: true })
  let prepared: PreparedCloudFile & Partial<DeclaredAttachment>
  try {
    if (native) {
      const request = { file: { name, path, size: file.size, contentType, ...(!path ? { data: await file.arrayBuffer() } : {}) },
        chatId: scope.chat_id, as: scope.as, messageId: scope.message_id }
      prepared = scope.batch
        ? refusedOrAnswer(await native.invoke('attachments:declare', request) as DeclaredAttachment | { refused: NativeRefusal })
        : await native.invoke('attachments:prepare', request) as PreparedCloudFile
    } else {
      prepared = scope.batch
        ? await declareAttachment(endpoint, { bytes: file, contentType }, { chat_id: scope.chat_id, as: scope.as, request_id: scope.message_id }, signal)
        : await prepareDeclaredAttachment({ bytes: file, contentType })
    }
    signal?.throwIfAborted()
  } finally { signal?.removeEventListener('abort', drop) }
  if (!native) {
    await (await import('../attachmentLocalCopies')).keepSentAttachment(file, prepared.sha256)
    signal?.throwIfAborted()
    const task = { sha256: prepared.sha256, messageId: scope.message_id, chatId: scope.chat_id, as: scope.as, name, contentType, size: file.size }
    if (prepared.staging_key !== undefined) void beginBatchUpload({ ...task, pendingKey: prepared.staging_key }, file, prepared.plan ?? null)
    else holdAttachmentUpload(task, file)
  }
  const { sha256, size_bytes } = prepared
  return prepared.staging_key !== undefined ? { staging_key: prepared.staging_key, sha256, size_bytes } : { sha256, size_bytes }
}
/**
 * A cloud file's ordered commit: the message and its upload plan in one request, then its bytes go up behind it. The
 * uploader on desktop is main, which sends signed part PUTs; a page cannot.
 */
export async function commitCloudChatAttachment(endpoint: AttachmentsEndpoint, commit: DeclaredCommitArgs): Promise<Record<string, unknown>> {
  const { message, staging_key, plan } = await commitDeclaredAttachment(endpoint, commit, { parts: !!window.electronAPI })
  void beginAttachmentUpload(commit.message_id, staging_key, plan)
    .catch(error => rendererLogger('chat/attachment-uploads').warn({ error: String(error) }, 'Attachment upload did not begin'))
  return message
}
export async function prepareChatAttachment(endpoint: AttachmentsEndpoint, file: File, scope: { chat_id: string; as: string; is_whisper?: boolean; message_id: string; batch?: boolean }, signal?: AbortSignal): Promise<PreparedChatAttachment> {
  const native = globalThis.window?.electronAPI
  if (native && !scope.is_whisper && await publishNative({ chatId: scope.chat_id }) === true) return { local: file }
  return cloudChatAttachment(endpoint, file, scope, signal)
}
export async function commitPreparedChatAttachment(endpoint: AttachmentsEndpoint, prepared: PreparedChatAttachment, args: Omit<CommitArgs, 'staging_key'>): Promise<Record<string, unknown>> {
  if ('staging_key' in prepared) return commitAttachment(endpoint, { ...args, staging_key: prepared.staging_key, sha256: prepared.sha256, size_bytes: prepared.size_bytes })
  if ('sha256' in prepared) return commitCloudChatAttachment(endpoint, { ...args, ...prepared })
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

/**
 * Puts a file a person sends with a session turn into a chat's folder, with no message, as a Files upload does
 * (app-files-core `uploadAppFiles`): a stored file from a device that keeps what it sends stays on that device (the one
 * publisher, its own file storage setting); anything else, a text file included (a live document), goes up and the
 * server places it. Answers the folder file, whose link the turn's words carry (`fileLinkLines`).
 */
export async function placeFolderFile(file: File, to: FolderFileTarget, options: { signal?: AbortSignal; onProgress?: (sent: number, total: number) => void } = {}): Promise<LinkedFolderFile> {
  const { signal, onProgress } = options
  const name = file.name || 'file', mimeType = await sniffFileMimeType(file)
  signal?.throwIfAborted()
  const native = globalThis.window?.electronAPI
  const document = file.size <= WORKSPACE_TEXT_MAX_BYTES && workspaceUploadKind(name, new Uint8Array(await file.arrayBuffer())).kind === 'document'
  signal?.throwIfAborted()
  let item: { id: string; filename?: unknown } | null = null
  if (native && !document) {
    // A pasted file is memory-backed and has no disk path: hand main its bytes instead.
    const path = pathOfFile(file), data = path ? undefined : await file.arrayBuffer()
    item = await publishNative({ chatId: to.chatId, file: { name, path, size: file.size, contentType: mimeType, ...(data && { data }) } }) as typeof item
    signal?.throwIfAborted()
    if (item) onProgress?.(file.size, file.size)
  }
  if (!item) {
    const endpoint = await attachmentsEndpoint()
    item = await withUploadedAttachment(endpoint, { bytes: file, name, contentType: mimeType }, { chat_id: to.chatId, as: to.owner }, staging_key => {
      signal?.throwIfAborted()
      return placeAttachment(endpoint, { staging_key, chat_id: to.chatId, file_name: name, as_user_id: to.owner, content_type: mimeType })
    }, { signal, onProgress: onProgress && (progress => onProgress(progress.loaded, progress.total ?? file.size)) }) as { id: string; filename?: unknown }
  }
  const size = mimeType.startsWith('image/') ? await imageSize(file) : undefined
  if (size) rememberPictureSize(filePictureKey({ itemId: item.id }), size)
  return { itemId: item.id, name: typeof item.filename === 'string' ? item.filename : name }
}
