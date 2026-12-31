import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary'
import { createHash, randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { DEVICE_STORE, FILE_CHUNK_BYTES, type FileRevision } from '@gugu/core/shared/fileResolver'
import { ATTACHMENTS_FOLDER } from '@gugu/core/shared/attachmentFolderLine'
import { canonicalPath } from '@gugu/session-core/files'
import { imagePixelSize, svgPixelSize } from '@gugu/core/shared/imagePixelSize'
import { resolveAttachmentMimeType } from '@gugu/core/shared/imageMime.mjs'
import { normalizeMimeType } from '@gugu/core/shared/imageMime.mjs'
import { readWorkspaceChunk } from './sessionpage/host-api/project-files'
import { rememberProjectFile } from './heldFileRecords'
import { importProjectFile } from './projectFileImport'
import { sanitizeRemoteFileName } from './remoteFileOpen'
import { attachmentDownloadName, nameRoom } from '@gugu/core/shared/attachmentDownloadName.mjs'
import { createLogger } from './lib/logger'
import type { CommitArgs } from '@gugu/core/cloud/attachmentsApi'
import type { FilesPlatform } from '../src/session/shared/extensions/app-files-core'

export type ProjectFileMessage = Omit<CommitArgs, 'staging_key'>
/** `data` carries the bytes of a selection that has no disk path (a clipboard paste); `path` is then empty. */
export type SelectedProjectFile = { name: string; path: string; size: number; contentType: string; data?: ArrayBuffer }
/** The file this publication is new content for, and the update stamp the writer read it at. */
export type ProjectFileReplacement = { itemId: string; expectedAt?: string }
type ProjectFilePublishOptions = { message?: ProjectFileMessage; next?: ProjectFileReplacement }
type Publisher = NonNullable<FilesPlatform['publishFile']>
type AppUpload = Parameters<Publisher>[1]
/** Hash the imported copy, rejecting changes between reads. The first image chunk supplies dimensions. */
async function hashImportedCopy(root: string, path: string, file: SelectedProjectFile) {
  const { size, etag } = await readWorkspaceChunk(root, { path, offset: 0, length: 0 })
  if (size !== file.size) throw new Error('Selected file changed before it was sent')
  const hash = createHash('sha256')
  let pixels: { width: number; height: number } | null = null
  for (let offset = 0; offset < size; offset += FILE_CHUNK_BYTES) {
    const length = Math.min(FILE_CHUNK_BYTES, size - offset), part = await readWorkspaceChunk(root, { path, offset, length })
    const bytes = Buffer.from(part.data, 'base64')
    if (part.etag !== etag || bytes.length !== length) throw new Error('Project file changed during publication')
    // An SVG states its size in its root tag (one with only a viewBox is drawn 0×0 by a reader given none), as the
    // renderer's imageSize reads it for a file it uploads.
    if (offset === 0 && file.contentType.startsWith('image/')) pixels = normalizeMimeType(file.contentType) === 'image/svg+xml' ? svgPixelSize(bytes) : imagePixelSize(bytes)
    hash.update(bytes)
  }
  return { size, pixels, sha256: hash.digest('hex') }
}

/**
 * What this device sends into a chat stays on this device when its own file storage setting says so (`uploads`, read at
 * each send), as a copy in its device store found by device and path alone; any member's device may send new content
 * for a file, which it then keeps. Otherwise the publication is null and the caller's ordinary uploader sends it.
 */
export function createProjectFilePublisher(deps: {
  identity(): Promise<{ accountId: string; deviceId: string }>
  /** The account's store (DEVICE_STORE), where every copy this device keeps for it is, and where its records are. */
  store(accountId: string): Promise<string>
  accountEnv(accountId: string): NodeJS.ProcessEnv
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>
  /** Files sent from this device go up to the cloud (its own file storage setting, deviceUploads). */
  uploads(chatId?: string, actor?: string): Promise<boolean>
  /** Offer an image's preview for its bytes; resolves once it is offered, or after the longest a publication waits for it. */
  preview?(original: Blob, contentType: string, sha256: string): Promise<void>
}) {
  /**
   * The folder a new file goes in, as every file tool names it: a path from the top, made all the way down when it is not
   * there; "" the top; not given, the attachments folder — wherever the file comes from, with a message or without one.
   */
  const folderIdOf = async (chatId: string, actor: string, folder: string | null | undefined) => {
    const path = folder ?? ATTACHMENTS_FOLDER
    if (path === '') return null
    const result = await deps.rpc('workspace_mkdir_as', { p_chat_id: chatId, p_as_user_id: actor, p_path: path })
    const row = (Array.isArray(result) ? result[0] : result) as { id?: string } | undefined
    if (!row?.id) throw new Error(`The folder ${path} was not found`)
    return row.id
  }
  type Published = Awaited<ReturnType<Publisher>> & { message?: Record<string, unknown> }
  /** A copy of the file in this device's store, hashed: its publication's arguments, and what follows once it is published. */
  const prepareFile = async (chatId: string, file: SelectedProjectFile, folder: string | null | undefined, actor: string, { message, next }: ProjectFilePublishOptions) => {
    const identity = await deps.identity()
    // The store as its copies are named (links resolved), so a copy's path is relative to it even when the store's own path has a link.
    const root = canonicalPath(await deps.store(identity.accountId))
    if (!isAbsolute(file.path)) throw new Error('Choose an original file on this computer')
    // A device publication is typed as an upload is (`@@@upload-type`): what was declared, else what the name says.
    file = { ...file, contentType: resolveAttachmentMimeType(file.name.split('/').at(-1)!, file.contentType), path: await importProjectFile(root, file) }
    const path = relative(root, file.path).split(sep).join('/')
    const { size, pixels, sha256 } = await hashImportedCopy(root, path, file)
    // A replacement stays where its file is.
    const parent = next ? null : await folderIdOf(chatId, actor, folder)
    const args = {
      p_item: next?.itemId ?? randomUUID(), p_chat: chatId, p_device: identity.deviceId,
      p_project: DEVICE_STORE, p_path: path, p_sha: sha256, p_size: size,
      p_filename: file.name.split('/').at(-1), p_type: file.contentType, p_parent: parent,
      ...(pixels && { p_width: pixels.width, p_height: pixels.height }),
      ...(next?.expectedAt && { p_expected_at: next.expectedAt }),
      // The device store has no project root.
      p_root: null,
      ...(message && { p_message: message }),
    }
    const finish = async (sent?: Record<string, unknown>): Promise<Published> => {
      if (message && !sent) throw new Error('Project attachment was not committed')
      const result = await deps.rpc('workspace_get_as', { p_item_id: args.p_item, p_as_user_id: actor })
      const row = (Array.isArray(result) ? result[0] : result) as NonNullable<Awaited<ReturnType<Publisher>>>
      if (!row || JSON.stringify(await deps.identity()) !== JSON.stringify(identity)) throw new Error('File publication account changed')
      const revision: FileRevision = { source: 'local', item_id: row.id, chat_id: row.chat_id, file_name: row.filename,
        content_type: row.content_type, size_bytes: size, sha256, host_account_id: identity.accountId, host_device_id: identity.deviceId, host_project_id: DEVICE_STORE, relative_path: path,
        workspace: { path: row.path, parent_id: row.parent_id, created_at: row.created_at, updated_at: row.updated_at, created_by: row.created_by, source_message_ids: row.source_message_ids ?? [] } }
      await rememberProjectFile(revision, identity.accountId, deps.accountEnv(identity.accountId))
      return { ...row, ...(sent && { message: sent }) }
    }
    // An image is read at a glance, often when this machine is off: its preview goes up with it, and is offered before
    // the publication lets anyone read the file (`@@@preview-before-original`).
    const previewed = file.contentType.startsWith('image/') && deps.preview
      ? openAsBlob(file.path).then(original => deps.preview!(original, file.contentType, sha256))
        .catch((error: unknown) => createLogger('project-file').warn({ item: args.p_item, error: String(error) }, 'image preview offer failed'))
      : undefined
    return { args, finish, previewed, accountId: identity.accountId }
  }
  /**
   * gugu#4903 Files published with their messages are one send: their messages are written together (the server's
   * chat.attachment_send, the entry every file send goes through), so a reader receives the send at once.
   */
  const sendPrepared = async (prepared: Awaited<ReturnType<typeof prepareFile>>[]): Promise<Published[]> => {
    await Promise.all(prepared.map(file => file.previewed))
    const rows = await deps.rpc('attachment_send', { p_files: prepared.map(file => ({ op: 'publish', ...file.args })), p_texts: {} }) as Record<string, unknown>[] | null
    return await Promise.all(prepared.map((file, index) => file.finish(rows?.[index])))
  }
  const publishFile = async (chatId: string, file: SelectedProjectFile, folder: string | null | undefined, actor: string, options: ProjectFilePublishOptions): Promise<Published> => {
    const prepared = await prepareFile(chatId, file, folder, actor, options)
    if (options.message) return (await sendPrepared([prepared]))[0]!
    await prepared.previewed
    // Keep the old wire shape for the signed-in account; a delegated file_put has no message carrying its actor.
    await deps.rpc('file_device_publish', { ...prepared.args, ...(actor !== prepared.accountId && { p_actor: actor }) })
    return await prepared.finish()
  }
  /**
   * A file as a path on this computer for as long as `use` runs. A pasted file, or an App's upload (its bytes, no path —
   * an agent's new text, the new content it wrote), has no original to point at: its bytes are parked in a private temp
   * file, imported like any external selection, never read as a project path named by its title.
   */
  const onDisk = async <T>(upload: AppUpload | SelectedProjectFile, use: (file: SelectedProjectFile) => Promise<T>): Promise<T> => {
    const file: SelectedProjectFile = 'bytes' in upload
      ? { name: upload.name, path: '', size: upload.bytes.byteLength, contentType: upload.contentType, data: upload.bytes }
      : upload
    if (!file.data) return use(file)
    if (file.path || file.data.byteLength !== file.size) throw new Error('Pasted file does not match its bytes')
    const { data, ...selected } = file, bytes = new Uint8Array(data)
    const directory = await mkdtemp(join(tmpdir(), 'gugu-pasted-'))
    try {
      const path = await requireAgentFileAccess(join(directory, attachmentDownloadName(sanitizeRemoteFileName(file.name), nameRoom(directory))))
      await writeFile(path, bytes, { mode: 0o600 })
      return await use({ ...selected, path })
    } finally { await rm(directory, { recursive: true, force: true }).catch(() => undefined) } // the message is already committed: a stuck temp file must not turn it into an error
  }
  /** `folder`: where a new file goes, a path from the top ("" the top); not given, the attachments folder. */
  const publish = async (chatId: string, upload: AppUpload | SelectedProjectFile, folder: string | null | undefined, actor: string,
    options: ProjectFilePublishOptions = {}) => {
    if (await deps.uploads(chatId, actor)) return null
    return await sendOrUpload(() => onDisk(upload, file => publishFile(chatId, file, folder, actor, options)))
  }
  /** Several files sent at once with their messages (one send); null when this device uploads what it sends. */
  const send = async (chatId: string, files: readonly { file: SelectedProjectFile; message: ProjectFileMessage }[], actor: string): Promise<Published[] | null> => {
    if (await deps.uploads(chatId, actor)) return null
    const prepared: Awaited<ReturnType<typeof prepareFile>>[] = []
    const next = async (index: number): Promise<Published[]> => index === files.length ? await sendPrepared(prepared)
      : await onDisk(files[index]!.file, async file => { prepared.push(await prepareFile(chatId, file, undefined, actor, { message: files[index]!.message })); return await next(index + 1) })
    return await sendOrUpload(() => next(0))
  }
  /** Before a file is chosen to go up (the composer plans its send): this device keeps what it sends. */
  return Object.assign(publish, { send, async local(chatId?: string, actor?: string) { return !await deps.uploads(chatId, actor) } })
}

// A storage requirement can change between planning and publishing. Only this explicit rejection
// means the local transaction did not commit and the caller should retry with the ordinary uploader.
async function sendOrUpload<T>(send: () => Promise<T>): Promise<T | null> {
  try { return await send() }
  catch (error) {
    if (error instanceof Error && error.message === 'managed_storage_required') return null
    throw error
  }
}
