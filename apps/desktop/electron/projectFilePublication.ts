import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary'
import { createHash, randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { inferDroppedBlobExtension, normalizeDroppedImageBytes } from './session/main/core/pty/persist-dropped-blob'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { DEVICE_STORE, FILE_CHUNK_BYTES, type FileRevision } from '@gugu/core/shared/fileResolver'
import { canonicalPath } from '@gugu/session-core/files'
import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { readWorkspaceChunk } from './session/main/core/files/workspace-transfer'
import { rememberProjectFile } from './sessionpage/sessionpage-project-groups'
import { importProjectFile } from './projectFileImport'
import { sanitizeRemoteFileName } from './remoteFileOpen'
import { createLogger } from './lib/logger'
import type { CommitArgs } from '@gugu/core/cloud/attachmentsApi'
import type { FileStorage } from '@gugu/core/shared/fileStorage'
import type { FilesPlatform } from '../src/session/shared/extensions/app-files-core'

export type ProjectFileMessage = Omit<CommitArgs, 'staging_key'>
/** `data` carries the bytes of a selection that has no disk path (a clipboard paste); `path` is then empty. */
export type SelectedProjectFile = { name: string; path: string; size: number; contentType: string; data?: ArrayBuffer }
/**
 * The file this publication is the next version of, and what it replaces: `expectedAt`, the stamp the writer read it at
 * (`file_device_publish`'s `p_expected_at`, gugu-dev#1865); `expectedVersion` only where a link named a version.
 */
export type ProjectFileNextVersion = { itemId: string; expectedAt?: string; expectedVersion?: number }
/**
 * `task`: a task's input attachment (the agent's DM folder). It stays on this device whatever the chat and the account's
 * upload setting (owner 10-31: a desktop task's attachments are fetched on demand); the agent works on `path`, never on
 * the version kept here. `itemId`: the id a new file takes, chosen by the sender beforehand (a new task's first turn
 * names its files before the agent's DM exists).
 */
export type ProjectFilePublishOptions = { message?: ProjectFileMessage; next?: ProjectFileNextVersion; task?: boolean; itemId?: string }
type Publisher = NonNullable<FilesPlatform['publishFile']>
type AppUpload = Parameters<Publisher>[1]
type Rpc = (name: string, args: Record<string, unknown>) => Promise<unknown>
/**
 * A project chat has no host: what this device sends into it stays on this device, as a copy in its device store found by
 * device and path alone (no project, no binding), and every member's device may send the next version of any file, which
 * it then keeps. Whether a file stays here or is uploaded is this account's own setting. The ordinary uploader stays shared.
 */
export function createProjectFilePublisher(deps: {
  identity(): Promise<{ accountId: string; deviceId: string }>
  /** This device's store (DEVICE_STORE), where every copy it sends is kept. */
  store(): Promise<string>
  rpc: Rpc; env?: NodeJS.ProcessEnv
  /** This account's own file storage setting. */
  storage(): Promise<FileStorage>
  /** This device's project bound to the chat (device_projects): such a chat keeps its files here. */
  project(chatId: string): Promise<string | undefined>
  /** Whether the chat is one of this account's projects (its project group), whatever folders its machines bind. */
  projectChat(chatId: string): Promise<boolean>
  /** Offer an image's preview for its bytes; the publication never waits for it. */
  preview?(original: Blob, contentType: string, sha256: string): Promise<void>
}) {
  /** Null: not a project chat, so the ordinary upload decides. */
  const place = async (chatId: string, task = false) => {
    const identity = await deps.identity()
    if (task) return { identity, storage: null }
    if (!await deps.project(chatId) && !await deps.projectChat(chatId)) return null
    return { identity, storage: await deps.storage() }
  }
  const publishFile = async (chatId: string, file: SelectedProjectFile, parentId: string | null, actor: string,
    store?: Parameters<Publisher>[4], { message, next, task, itemId }: ProjectFilePublishOptions = {}): Promise<Awaited<ReturnType<Publisher>> & { message?: Record<string, unknown>; path?: string } | null> => {
    const here = await place(chatId, task)
    if (!here) return null
    if (here.storage?.proactive_upload) return store ? store() : null
    const handed = file.path
    const { identity } = here
    // The store as its copies are named (links resolved), so a copy's path is relative to it even when the store's own path has a link.
    const root = canonicalPath(await deps.store())
    if (!isAbsolute(file.path)) throw new Error('Choose an original file on this computer')
    file = { ...file, path: await importProjectFile(root, file) }
    const path = relative(root, file.path).split(sep).join('/')
    const first = await readWorkspaceChunk(root, { path, offset: 0, length: 0 }), hash = createHash('sha256')
    if (first.size !== file.size) throw new Error('Selected file changed before it was sent')
    let pixels: { width: number; height: number } | null = null
    for (let offset = 0; offset < first.size; offset += FILE_CHUNK_BYTES) {
      const length = Math.min(FILE_CHUNK_BYTES, first.size - offset), part = await readWorkspaceChunk(root, { path, offset, length })
      const bytes = Buffer.from(part.data, 'base64')
      if (part.etag !== first.etag || bytes.length !== length) throw new Error('Project file changed during publication')
      if (offset === 0 && file.contentType.startsWith('image/')) pixels = imagePixelSize(bytes)
      hash.update(bytes)
    }
    const sha256 = hash.digest('hex')
    const receipt = await deps.rpc('file_device_publish', { p_item: next?.itemId ?? itemId ?? randomUUID(), p_chat: chatId, p_device: identity.deviceId,
      p_project: DEVICE_STORE, p_path: path, p_sha: sha256, p_size: first.size, p_filename: file.name.split('/').at(-1), p_type: file.contentType, p_parent: parentId,
      ...(pixels ? { p_width: pixels.width, p_height: pixels.height } : {}),
      ...(next?.expectedAt ? { p_expected_at: next.expectedAt } : {}), ...(next?.expectedVersion !== undefined ? { p_expected: next.expectedVersion } : {}),
      ...(message ? { p_message: message } : {}) }) as { item_id: string; message?: Record<string, unknown> }
    const sent = receipt.message
    if (message && !sent) throw new Error('Project attachment was not committed')
    const result = await deps.rpc('workspace_get_as', { p_item_id: receipt.item_id, p_as_user_id: actor })
    const row = (Array.isArray(result) ? result[0] : result) as NonNullable<Awaited<ReturnType<Publisher>>>
    if (!row || JSON.stringify(await deps.identity()) !== JSON.stringify(identity)) throw new Error('File publication account changed')
    const revision: FileRevision = { source: 'local', item_id: row.id, version: row.version, chat_id: row.chat_id, file_name: row.filename,
      content_type: row.content_type, size_bytes: first.size, sha256, host_account_id: identity.accountId, host_device_id: identity.deviceId, host_project_id: DEVICE_STORE, relative_path: path,
      workspace: { path: row.path, parent_id: row.parent_id, created_at: row.created_at, updated_at: row.updated_at, created_by: row.created_by, source_message_ids: row.source_message_ids ?? [] } }
    await rememberProjectFile(revision, identity.accountId, deps.env)
    // An image is read at a glance, often when this machine is off: its preview goes up with it.
    if (file.contentType.startsWith('image/') && deps.preview) {
      void openAsBlob(file.path).then(original => deps.preview!(original, file.contentType, sha256))
        .catch((error: unknown) => createLogger('project-file').warn({ item: row.id, error: String(error) }, 'image preview offer failed'))
    }
    const published = sent ? { ...row, message: sent } : row
    return task ? { ...published, path: handed } : published
  }
  /**
   * A pasted file, or an App's upload (its bytes, no path — an agent's new text, the next version it wrote), has no
   * original to point at: park its bytes in a private temp file and import that like any external selection. Never read
   * as a project path named by its title.
   */
  const publish = async (chatId: string, upload: AppUpload | SelectedProjectFile, parentId: string | null, actor: string,
    store?: Parameters<Publisher>[4], options: ProjectFilePublishOptions = {}) => {
    const file: SelectedProjectFile = 'bytes' in upload
      ? { name: upload.name, path: '', size: upload.bytes.byteLength, contentType: upload.contentType, data: upload.bytes }
      : upload
    if (!file.data) return publishFile(chatId, file, parentId, actor, store, options)
    if (file.path || file.data.byteLength !== file.size) throw new Error('Pasted file does not match its bytes')
    const { data, ...selected } = file, bytes = new Uint8Array(data)
    const directory = await mkdtemp(join(tmpdir(), 'gugu-pasted-'))
    try {
      const path = await requireAgentFileAccess(join(directory, sanitizeRemoteFileName(file.name)))
      await writeFile(path, bytes, { mode: 0o600 })
      return await publishFile(chatId, { ...selected, path }, parentId, actor, store, options)
    } finally { await rm(directory, { recursive: true, force: true }).catch(() => undefined) } // the message is already committed: a stuck temp file must not turn it into an error
  }
  return Object.assign(publish, { async local(chatId: string) { const here = await place(chatId); return !!here && !here.storage?.proactive_upload } })
}

/**
 * A task attachment that has no file of its own to hand the agent — a paste, or an image the agent cannot read as it is
 * (HEIC/HEIF, turned into PNG here as the old task-attachments path did) — written once, where agents' downloads land. It
 * is the agent's copy; the version kept in the DM folder is cloned from it when published (`importProjectFile`).
 */
export async function writeTaskCopy(directory: string, name: string, bytes: Uint8Array, mimeType?: string): Promise<{ path: string; name: string; size: number; mimeType?: string }> {
  const normalized = await normalizeDroppedImageBytes(bytes, { name, mimeType })
  const declared = inferDroppedBlobExtension(name, mimeType)
  const converted = !!normalized.ext && normalized.ext !== declared
  const named = converted ? `${name.replace(/\.[^.]+$/, '')}${normalized.ext}` : name
  const target = await requireAgentFileAccess(join(directory, randomUUID()))
  await mkdir(target, { recursive: true, mode: 0o700 })
  const path = await requireAgentFileAccess(join(target, sanitizeRemoteFileName(named)))
  await writeFile(path, normalized.bytes, { mode: 0o600 })
  return { path, name: named, size: normalized.bytes.byteLength, mimeType: converted ? 'image/png' : mimeType }
}
