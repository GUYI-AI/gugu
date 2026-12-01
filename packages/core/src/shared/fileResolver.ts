import { anySignal } from './anySignal'
import { copyVerifiedFile, fileSha256, type FileSink } from './fileCipher'

/** One read-only entry point. Providers own byte acquisition; callers never select URLs or transports. */
export type FileRef = { item_id: string; version?: number } | { message_id: string } | { attachment_id: string }
export type FileActor = { accountId: string; actorId: string }
export const FILE_CHUNK_BYTES = 512 * 1024
/**
 * The project id a local revision names when its device has no project bound to the chat: the files that device sent
 * are kept in its own device store, which it serves like a project root.
 */
export const DEVICE_STORE = 'device-store'

export function fileRefKey(ref: FileRef): string {
  const keys = Object.keys(ref)
  if ('item_id' in ref && typeof ref.item_id === 'string' && ref.item_id && keys.every(key => key === 'item_id' || key === 'version') &&
    (ref.version === undefined || Number.isSafeInteger(ref.version) && ref.version >= 1)) return `item:${ref.item_id}@${ref.version ?? 'current'}`
  for (const key of ['message_id', 'attachment_id'] as const) {
    const value = (ref as unknown as Record<string, unknown>)[key]
    if (keys.length === 1 && typeof value === 'string' && value) return `${key}:${value}`
  }
  throw new Error('Invalid file reference')
}

export interface FileRevision {
  source: 'local' | 'managed-object'
  item_id?: string
  version?: number
  chat_id?: string
  file_name: string
  content_type: string
  size_bytes: number
  sha256: string | null
  /** Only server-identified historical chat-media messages lack a stored digest. */
  legacy_object?: { bucket_id: 'chat-media'; object_name: string; message_id: string }
  width?: number | null
  height?: number | null
  /** An image's small copy, uploaded by its sender and kept in the cloud for as long as the version is. */
  preview?: FilePreview
  /** The device that keeps this version: the one that sent it. */
  host_device_id?: string
  host_project_id?: string
  host_account_id?: string
  /** That device's name and whether it is online now, as the backend resolved them (readers of other accounts included). */
  host_label?: string | null
  host_online?: boolean
  relative_path?: string
  temporary_transfer?: boolean
  /**
   * For a reference with no version (the file as it is now): the moment its content last changed, the stamp a writer names
   * to replace it (gugu-dev#1865). An opaque string, never a Date (it is exact to the microsecond).
   */
  updated_at?: string
  /** Actual workspace metadata kept at publication in the existing local revision index. */
  workspace?: { path: string; parent_id: string | null; created_at: string | null; updated_at: string | null; created_by: string | null; source_message_ids: string[] }
}
/**
 * `pending`: the message declared this file and its bytes are still on their way from the sender (`failed`: they did not
 * come, or were not the declared file). Its state is the file's alone; the message was delivered with its index.
 */
export type FilePreview = { sha256: string; size_bytes: number; content_type: string }
/** `expired`: its cloud copy is gone; an image's preview outlives it. */
export type FileMetadata = { status: 'ready'; revision: FileRevision } | { status: 'gone' | 'missing' | 'failed'; sha256: string | null }
  | { status: 'expired'; sha256: string | null; preview?: FilePreview }
  | { status: 'pending'; sha256: null; width?: number; height?: number }
/** The authenticated server explicitly identified a physically missing object. */
export class MissingFileObjectError extends Error {
  constructor() { super('missing') }
}
/** The read acknowledgement found access withdrawn, the file gone or expired, or the version moved on: bytes already shown must be taken down. */
export class FileReadRevokedError extends Error {
  constructor(readonly reason: 'access' | 'revision' | 'gone' | 'expired') { super(reason === 'gone' || reason === 'expired' ? reason : 'File access or revision changed during download') }
}
/**
 * The server's refusal of a read (access withdrawn, the file gone, expired or missing, the version moved on, bytes that are
 * not the version's): bytes already shown are taken down. Anything else (offline, a timeout, a 5xx) says nothing about them.
 */
export function isFileReadRefusal(error: unknown): boolean {
  return error instanceof FileReadRevokedError || error instanceof MissingFileObjectError || isFileIntegrityError(error)
}
/** Of those, the ones that refuse this reader the version (access withdrawn, the file gone or expired): it is forgotten. */
export function isFileAccessRefusal(error: unknown): boolean {
  return error instanceof FileReadRevokedError && error.reason !== 'revision'
}
/**
 * A file's sha256 is its uploader's claim (the server names the object after it and never hashes it). Bytes that do not
 * match the pinned sha are refused whole: nothing is delivered, saved or shown.
 */
export class FileIntegrityError extends Error {
  readonly code = 'integrity_failed'
  constructor(what = 'File') { super(`integrity_failed: ${what} SHA-256 mismatch`) }
}
/** Across a process or native boundary (Electron invoke, a Capacitor plugin) only the message arrives: it carries the code. */
export function isFileIntegrityError(error: unknown): boolean {
  return error instanceof FileIntegrityError || error instanceof Error && error.message.includes('integrity_failed')
}
/**
 * A file read's failure as a plain value, for a read run in another process (main for the desktop renderer): what the
 * reader branches on (the class of a revocation or a missing object, an HTTP status, a code, the message) survives.
 */
export type FileReadFailure = { name: string; message: string; reason?: string; status?: number; code?: string }
export function fileReadFailure(error: unknown): FileReadFailure {
  const { message = String(error), reason, status, code } = (error ?? {}) as Partial<FileReadFailure>
  const name = error instanceof FileReadRevokedError ? 'FileReadRevokedError' : error instanceof MissingFileObjectError ? 'MissingFileObjectError'
    : error instanceof Error ? error.name : 'Error'
  return { name, message, ...(typeof reason === 'string' ? { reason } : {}), ...(typeof status === 'number' ? { status } : {}), ...(typeof code === 'string' ? { code } : {}) }
}
export function fileReadError(failure: FileReadFailure): Error {
  if (failure.name === 'FileReadRevokedError') return new FileReadRevokedError(failure.reason as FileReadRevokedError['reason'])
  if (failure.name === 'MissingFileObjectError') return new MissingFileObjectError()
  const error = Object.assign(new Error(failure.message), { ...(failure.status !== undefined ? { status: failure.status } : {}), ...(failure.code !== undefined ? { code: failure.code } : {}) })
  if (failure.name === 'AbortError') error.name = 'AbortError'
  return error
}
/** How long an agent's read waits for bytes their sender is still uploading before saying so. */
export const ATTACHMENT_PENDING_WAIT_MS = 8_000
const RELAY_QUOTA_FULL = new Set(['account_storage_full', 'group_storage_full', 'global_storage_full'])
/** A relay request ended with a reason (read-contract §2.8): the holder's own words, or the server's code for a refusal. */
export function relayRefusedError(reason: string) {
  return RELAY_QUOTA_FULL.has(reason)
    ? Object.assign(new Error(`The computer that keeps this file could not send it: its account's storage is full (quota_full). Free storage on that account, then read the file again.`), { code: 'quota_full' })
    : Object.assign(new Error(`The computer that keeps this file could not send it (upload_failed: ${reason}). Ask the sender to send it again.`), { code: 'upload_failed' })
}

/** A declared attachment whose sender is still uploading its bytes, past the reader's wait: said with the file's name. */
export class AttachmentUploadPendingError extends Error {
  readonly code = 'upload_pending'
  constructor(fileName: string) { super(`${fileName}：发送方仍在上传，稍后用 message_download_file 再读`) }
}
export interface FileBytes {
  /** An authorized immutable snapshot with exact length; stored digests are verified when present. */
  readonly size: number
  read(offset: number, length: number): Promise<Uint8Array>
  dispose(): Promise<void>
  /** Bytes returned before the server acknowledged the read: this settles that acknowledgement. */
  readonly acknowledged?: Promise<void>
  /** The private file these bytes were read into, on this machine's disk (never handed out). */
  readonly path?: string
}
export type ResolvedFile = Exclude<FileMetadata, { status: 'ready' }> | {
  status: 'ready'
  purpose: 'file'
  reader: Readonly<FileActor>
  revision: FileRevision
  read(offset: number, length: number): Promise<Uint8Array>
  stream(): AsyncIterable<Uint8Array>
  /** Opened with `showFirst`: rejects (FileReadRevokedError) when what was read must be taken down. Otherwise already settled by the first read. */
  acknowledgement?(): Promise<void>
  dispose(): Promise<void>
  /** `store`: into the shared file store (`fileStoreDirectory`): read-only, one sha once. */
  saveTo?(directory: string, name: string, store?: boolean): Promise<SavedFile>
}
export type SavedFile = { file_path: string; file_name: string; size_bytes: number; sha256: string; content_type: string; read_only?: true }
/** Display-only pixels/playback never confer a capability to download, open or re-upload the original. */
export type FileHandle = Extract<ResolvedFile, { status: 'ready' }>
export type FilePreviewContent = Blob | { url: string; expiresAt: number }
/** An expired image's `content`: the preview its sender uploaded with it, which outlives the original's cloud copy. */
export type ResolvedPreview = Exclude<FileMetadata, { status: 'ready' | 'expired' }> | { status: 'expired'; sha256: string | null; content?(): Promise<Blob> } | {
  status: 'ready'; purpose: 'preview'; revision: FileRevision
  content(): Promise<FilePreviewContent>; dispose(): Promise<void>
}
/**
 * How far a read has come, from the provider that carries its bytes (a slow machine's line shows it). `stalled`: no bytes
 * for a while — the line is stuck, and the read picks up where it stopped once they flow again; the next report clears it.
 */
export type FileProgress = (done: number, total: number, stalled?: true) => void
/** `reader`: whom a read goes for when it goes as this device's owner (`actor`), an agent's read of a file held here. */
export type FileContext = { ref: FileRef; actor: FileActor; reader?: FileActor; signal?: AbortSignal; download?: true; progress?: FileProgress }
export interface FileProviders {
  saveTo?(revision: FileRevision, context: FileContext, directory: string, name: string, store?: boolean): Promise<SavedFile>
  download?(revision: FileRevision, context: FileContext, sink: import('./fileCipher').FileSink): Promise<FileBytes>
  /** This machine's own bytes of a sha (its store, a version it holds, its file cache), verified, without the network. */
  here?(sha256: string, context: FileContext): Promise<FileBytes | null>
  /**
   * This device's own version, from its records alone (never a lookup): checks the current account, device and project
   * binding locally. `authorized`: the version a metadata lookup named, checked against them even when the records lack it.
   */
  local(context: FileContext, authorized?: FileRevision): Promise<{ revision: FileRevision; open(): Promise<FileBytes> } | null>
  metadata(context: FileContext): Promise<FileMetadata>
  managed(revision: FileRevision, context: FileContext): Promise<FileBytes>
  /** Only an already-held owner SSH link. Null means unavailable; ACL/integrity failures must throw. */
  ssh(revision: FileRevision, context: FileContext): Promise<FileBytes | null>
  temporary(revision: FileRevision, context: FileContext): Promise<FileBytes>
  preview?(revision: FileRevision, context: FileContext, full: () => Promise<FileBytes>): Promise<FilePreviewContent>
  /** The preview of a version whose original expired, signed through the same reference. */
  expiredPreview?(preview: FilePreview, context: FileContext): Promise<Blob>
}

export function requireFileRange(size: number, offset: number, length: number): void {
  if (![size, offset, length].every(Number.isSafeInteger) || size < 0 || offset < 0 || length < 0 ||
    length > FILE_CHUNK_BYTES || offset > size || length > size - offset) throw new Error('Invalid file range')
}

export function requireFileRevision(revision: FileRevision): void {
  requireFileRange(revision.size_bytes, 0, 0)
  const legacy = revision.sha256 === null && revision.source === 'managed-object' && !revision.item_id && revision.version == null &&
    revision.legacy_object?.bucket_id === 'chat-media' && typeof revision.legacy_object.object_name === 'string' && !!revision.legacy_object.object_name &&
    typeof revision.legacy_object.message_id === 'string' && !!revision.legacy_object.message_id
  if (!(typeof revision.sha256 === 'string' && /^[0-9a-f]{64}$/.test(revision.sha256) || legacy) || revision.legacy_object && !legacy || typeof revision.file_name !== 'string' || !revision.file_name || typeof revision.content_type !== 'string' || !revision.content_type ||
    !['local', 'managed-object'].includes(revision.source)) throw new Error('Invalid file revision')
  if (revision.source === 'local' && (!revision.item_id || !Number.isSafeInteger(revision.version) || revision.version! < 1 ||
    !revision.host_device_id || !revision.host_project_id || !revision.host_account_id || typeof revision.relative_path !== 'string' || !revision.relative_path ||
    /(^\/|\/\/|\/$|:|\\|\p{Cc}|(^|\/)\.\.?($|\/))/u.test(revision.relative_path))) throw new Error('Invalid local file revision')
}

/** The resolver response and an authorized message projection carry the same display metadata. */
export function parseFileMetadata(value: unknown, ref?: FileRef): FileMetadata {
  if (!value || typeof value !== 'object') throw new Error('Invalid file metadata')
  const row = value as FileRevision & { status: string; code?: string; bucket_id?: string; object_name?: string; message_id?: string; upload?: string }
  // A declared file whose bytes have not arrived reads, for released clients, as an object not found; `upload` says which.
  if (row.status === 'missing' && row.code === 'object_not_found' && row.upload === 'pending') return { status: 'pending', sha256: null, ...(row.width! > 0 && row.height! > 0 ? { width: row.width!, height: row.height! } : {}) }
  if (row.status === 'missing' && row.code === 'object_not_found' && row.upload === 'failed') return { status: 'failed', sha256: null }
  if (row.status === 'missing' && row.code === 'object_not_found') return { status: 'missing', sha256: row.sha256 ?? null }
  if (row.status === 'gone') return { status: row.status, sha256: row.sha256 ?? null }
  if (row.status === 'expired') return { status: row.status, sha256: row.sha256 ?? null, ...(row.preview ? { preview: row.preview } : {}) }
  if (row.status !== 'ready') throw new Error('Invalid file metadata')
  const { source, item_id, version, chat_id, file_name, content_type, size_bytes, sha256, width, height, preview, host_device_id, host_project_id, host_account_id, host_label, host_online, relative_path, temporary_transfer, updated_at } = row
  const revision = { source, item_id, version, chat_id, file_name, content_type, size_bytes, sha256, width, height, preview, host_device_id, host_project_id, host_account_id, host_label, host_online, relative_path, temporary_transfer,
    ...(typeof updated_at === 'string' && ref && 'item_id' in ref && ref.version === undefined ? { updated_at } : {}) }
  if (source === 'managed-object' && sha256 === null && row.bucket_id === 'chat-media' && typeof row.object_name === 'string' && row.object_name &&
    ref && 'message_id' in ref && row.message_id === ref.message_id) {
    Object.assign(revision, { legacy_object: Object.freeze({ bucket_id: 'chat-media', object_name: row.object_name, message_id: row.message_id }) })
  }
  requireFileRevision(revision)
  return { status: 'ready', revision }
}

/** Resolving metadata never signs or reads. The first byte read opens exactly one authorized snapshot. */
const sameRevision = (a: FileRevision, b: FileRevision) => a.item_id === b.item_id && a.version === b.version && a.sha256 === b.sha256 && a.size_bytes === b.size_bytes

/** Authorization is already resolved; this is the sole local / held SSH / object-store byte selection. */
export async function openFileBytes(providers: FileProviders, revision: FileRevision, context: FileContext,
  local?: Awaited<ReturnType<FileProviders['local']>>, destination?: FileSink): Promise<FileBytes> {
  const consume = async (source: FileBytes) => {
    if (!destination) return source
    // A copy written to a sink cannot be taken back: it waits for the read acknowledgement.
    try { await source.acknowledged; return await copyVerifiedFile(revision, source, destination, context.signal) }
    finally { await source.dispose() }
  }
  if (local) return consume(await local.open())
  // Bytes this machine already has are read here: nothing is signed or fetched for them.
  const kept = revision.sha256 ? await providers.here?.(revision.sha256, context) : null
  if (kept) return consume(kept)
  if (revision.source !== 'managed-object' && context.actor.accountId === revision.host_account_id) {
    // The file's own id, however it was asked for (a message, an attachment): this device keeps versions by item. Without it
    // an agent's read of a file on this very disk would miss, and go up to the cloud and back as a temporary transfer.
    const ref = revision.item_id ? Object.freeze({ item_id: revision.item_id, version: revision.version! }) : context.ref
    const own = { ...context, ref, actor: Object.freeze({ accountId: context.actor.accountId, actorId: context.actor.accountId }), reader: context.actor }
    const here = await providers.local(own, revision)
    if (here && sameRevision(here.revision, revision)) return consume(await here.open())
    context.signal?.throwIfAborted()
    const ssh = await providers.ssh(revision, own)
    if (ssh) return consume(ssh)
  }
  if (revision.source === 'local' && !revision.temporary_transfer) throw Object.assign(new Error('Cloud transfer is disabled for this file'), { code: 'transfer_disabled' })
  if (destination && providers.download) return providers.download(revision, context, destination)
  return consume(await (revision.source === 'managed-object' ? providers.managed(revision, context) : providers.temporary(revision, context)))
}

export function createFileResolver(providers: FileProviders) {
  function resolveFile(ref: FileRef, actor: FileActor, options: { localOnly: true; purpose?: 'file'; signal?: AbortSignal }): Promise<ResolvedFile | null>
  function resolveFile(ref: FileRef, actor: FileActor, options: { purpose: 'preview'; metadata?: FileMetadata; signal?: AbortSignal }): Promise<ResolvedPreview>
  /**
   * `lastKnown`: the version the caller already holds (a message's file, a version it read before). When this machine has
   * its bytes they are read at once, as this machine's own bytes are, and the server is asked once, behind them
   * (`acknowledgement`): expiry and revocation are not all pushed. A reader that shows them takes them down only if the
   * server refuses (`isFileReadRefusal`). Not here: the file is resolved as ever.
   */
  function resolveFile(ref: FileRef, actor: FileActor, options?: { purpose?: 'file'; signal?: AbortSignal; progress?: FileContext['progress']; showFirst?: true; lastKnown?: FileRevision }): Promise<ResolvedFile>
  async function resolveFile(ref: FileRef, actor: FileActor, options: { purpose?: 'file' | 'preview'; metadata?: FileMetadata; localOnly?: boolean; signal?: AbortSignal; progress?: FileContext['progress']; showFirst?: true; lastKnown?: FileRevision } = {}): Promise<ResolvedFile | ResolvedPreview | null> {
    if (!actor.accountId || !actor.actorId) throw new Error('File reader is not signed in')
    fileRefKey(ref)
    const cancellation = new AbortController()
    const context: FileContext = { ref: Object.freeze({ ...ref }), actor: Object.freeze({ ...actor }), signal: options.signal, ...(options.progress ? { progress: options.progress } : {}) }
    context.signal?.throwIfAborted()
    // Which version is current is the server's to say: this device's records answer a named version, a message's, or a probe.
    const local = options.localOnly || !('item_id' in ref && ref.version === undefined) ? await providers.local(context) : null
    if (options.localOnly && !local) return null
    if (local && (local.revision.source !== 'local' || local.revision.host_account_id !== context.actor.accountId)) throw new Error('Local file is not owned by this account')
    // A message supplies display metadata only. Full-file reads always re-resolve authorization.
    // An expired row without a preview may be one a client before previews parsed and stored: it is asked again.
    const projected = options.purpose === 'preview' && !(options.metadata?.status === 'expired' && !options.metadata.preview) ? options.metadata : undefined
    const unavailable = (file: Exclude<FileMetadata, { status: 'ready' }>) => options.purpose === 'preview' && file.status === 'expired' && file.preview && providers.expiredPreview
      ? { status: file.status, sha256: file.sha256, content: () => providers.expiredPreview!(file.preview!, context) } : file
    if (projected && projected.status !== 'ready') return unavailable(projected)
    if (projected?.status === 'ready' && 'item_id' in ref && (projected.revision.item_id !== ref.item_id ||
      ref.version !== undefined && projected.revision.version !== ref.version)) throw new Error('File preview reference changed')
    const known = !local && options.purpose !== 'preview' && options.lastKnown?.sha256 ? options.lastKnown : undefined
    const kept = known ? await providers.here?.(known.sha256!, context) ?? null : null
    const metadata = local ? { status: 'ready' as const, revision: local.revision } : kept ? { status: 'ready' as const, revision: known! } : projected ?? await providers.metadata(context)
    if (metadata.status !== 'ready') return unavailable(metadata)
    const revision = Object.freeze({ ...metadata.revision })
    requireFileRevision(revision)
    if (revision.legacy_object && (!('message_id' in context.ref) || context.ref.message_id !== revision.legacy_object.message_id)) throw new Error('Historical file reference changed')
    context.signal = anySignal([options.signal, cancellation.signal])
    let disposed = false
    let opened: Promise<FileBytes> | undefined
    const check = () => {
      context.signal?.throwIfAborted()
      if (disposed) throw new Error('File handle is disposed')
    }
    /**
     * Bytes of a version the caller knew, read here without asking: the one question, whether that version still stands.
     * Asked once, at the handle's start, under no reader's signal: a page closed or a handle let go before the answer
     * still hears a refusal.
     */
    const stillStands = async () => {
      const now = await providers.metadata({ ...context, signal: undefined }).catch((error: unknown) => {
        throw [403, 404].includes((error as { status?: number } | null)?.status ?? 0) ? new FileReadRevokedError('access') : error
      })
      if (now.status === 'missing') throw new MissingFileObjectError()
      if (now.status === 'gone' || now.status === 'expired') throw new FileReadRevokedError(now.status)
      if (now.status === 'ready' && (now.revision.sha256 !== revision.sha256 || now.revision.size_bytes !== revision.size_bytes)) throw new FileReadRevokedError('revision')
    }
    const standing = kept ? stillStands() : undefined
    standing?.catch(() => undefined)
    const open = async (): Promise<FileBytes> => kept ? { ...kept, acknowledged: standing } : openFileBytes(providers, revision, context, local)
    const get = () => opened ??= open().then(async file => {
      try {
        check()
        if (file.size !== revision.size_bytes) throw new Error('File snapshot size changed')
        // Only a reader that can take its display down reads before the acknowledgement; this machine's own bytes are read.
        if (!options.showFirst && !kept) { await file.acknowledged; check() }
        return file
      } catch (error) { await file.dispose(); throw error }
    })
    const read = async (offset: number, length: number) => {
      requireFileRange(revision.size_bytes, offset, length)
      check()
      if (!length) return new Uint8Array()
      const bytes = await (await get()).read(offset, length)
      check()
      if (bytes.byteLength !== length) throw new Error('File snapshot length changed')
      return bytes
    }
    if (kept) get().catch(() => undefined) // held from now, so a handle disposed unread lets them go
    const dispose = async () => {
      if (disposed) return
      disposed = true
      cancellation.abort(new Error('File handle is disposed'))
      await opened?.then(file => file.dispose(), () => undefined)
    }
    if (options.purpose === 'preview') {
      let image: Promise<FilePreviewContent> | undefined
      return { status: 'ready', purpose: 'preview', revision, dispose, content() {
        check()
        if (!providers.preview) throw new Error('File preview is unavailable')
        const load = () => providers.preview!(revision, context, get).then(content => { check(); return content })
        // A video may request a new short lease after a late Range request expires; never extend a signed URL.
        return revision.source === 'managed-object' && revision.content_type.startsWith('video/') ? load() : image ??= load()
      } }
    }
    return { status: 'ready', purpose: 'file', reader: context.actor, revision, read, dispose, acknowledgement: async () => { await (standing ?? (await get()).acknowledged) },
      ...(providers.saveTo ? { saveTo: async (directory: string, name: string, store?: boolean) => {
        check()
        if (standing) await standing // a saved copy cannot be taken back
        try { return await providers.saveTo!(revision, context, directory, name, store) }
        finally { await dispose() }
      } } : {}),
      async *stream() {
        check()
        await get() // Empty files still authenticate their final frame when deliberately opened.
        for (let offset = 0; offset < revision.size_bytes; offset += FILE_CHUNK_BYTES) {
          yield await read(offset, Math.min(FILE_CHUNK_BYTES, revision.size_bytes - offset))
        }
        check()
      },
    }
  }
  return resolveFile
}

const handleBlob = (file: FileHandle) => {
  const chunks = file.stream()[Symbol.asyncIterator]()
  return new Response(new ReadableStream({ async pull(controller) {
    const next = await chunks.next()
    if (next.done) controller.close(); else controller.enqueue(next.value)
  }, async cancel() { await chunks.return?.(); } })).blob().then(blob => blob.slice(0, blob.size, file.revision.content_type))
}
/** A browser Blob consumes only the original capability; previews cannot be passed here. */
export async function fileBlob(file: FileHandle): Promise<Blob> {
  try { return await handleBlob(file) } finally { await file.dispose() }
}
/** A handle opened with `showFirst`: the Blob now, and the acknowledgement that may take it back. Disposes once settled. */
export async function shownFileBlob(file: FileHandle): Promise<{ blob: Blob; acknowledged: Promise<void> }> {
  let blob: Blob
  try { blob = await handleBlob(file) } catch (error) { await file.dispose(); throw error }
  const acknowledged = (file.acknowledgement?.() ?? Promise.resolve()).finally(() => file.dispose())
  acknowledged.catch(() => undefined)
  return { blob, acknowledged }
}

/** Only already-verified snapshots reach this display adapter. */
export async function snapshotBlob(file: FileBytes, contentType: string): Promise<Blob> {
  let offset = 0
  return new Response(new ReadableStream({ async pull(controller) {
    if (offset === file.size) { controller.close(); return }
    const length = Math.min(FILE_CHUNK_BYTES, file.size - offset), bytes = await file.read(offset, length)
    if (bytes.length !== length) throw new Error('File snapshot length changed')
    offset += bytes.length; controller.enqueue(bytes)
  } })).blob().then(blob => blob.slice(0, blob.size, contentType))
}

type FileStageSource = { revision: Pick<FileRevision, 'size_bytes' | 'sha256' | 'content_type'>; stream(): AsyncIterable<Uint8Array>; dispose(): Promise<void> }
export type FileStageCommand = { op: 'begin'; name: string; revision: FileStageSource['revision'] } | { op: 'chunk'; id: string; bytes: Uint8Array } | { op: 'commit' | 'abort'; id: string }
/** Existing native caches receive bounded frames, then verify and atomically publish a private file token. */
export async function stageFileHandle(file: FileHandle, name: string, send: (command: FileStageCommand) => Promise<unknown>): Promise<string> {
  if (file.revision.sha256 !== null) return stageFileSource(file, name, send)
  // A historical source has no server digest. Bind the native copy to the already-authorized
  // immutable snapshot with a local checksum; the historical revision itself stays unhashed.
  const hash = fileSha256.create()
  let observedSha: string
  try {
    requireFileRevision(file.revision)
    for await (const bytes of file.stream()) hash.update(bytes)
    observedSha = Array.from(hash.digest(), byte => byte.toString(16).padStart(2, '0')).join('')
  } catch (error) { await file.dispose(); throw error } finally { hash.destroy() }
  return stageFileSource({ revision: { size_bytes: file.revision.size_bytes, content_type: file.revision.content_type, sha256: observedSha },
    stream: () => file.stream(), dispose: () => file.dispose() }, name, send)
}
/** Generated Blob saves use the same sink protocol, without inventing a message/file authority. */
export async function stageFileSource(file: FileStageSource, name: string, send: (command: FileStageCommand) => Promise<unknown>): Promise<string> {
  let id: string | undefined, written = 0
  try {
    const opened = await send({ op: 'begin', name, revision: file.revision }) as { id?: string }
    if (!opened?.id || typeof opened.id !== 'string') throw new Error('Invalid native file stage')
    id = opened.id
    for await (const bytes of file.stream()) { requireFileRange(file.revision.size_bytes, written, bytes.length); await send({ op: 'chunk', id, bytes }); written += bytes.length }
    if (written !== file.revision.size_bytes) throw new Error('Incomplete native file stage')
    await send({ op: 'commit', id }); return id
  } catch (error) { if (id) await send({ op: 'abort', id }); throw error }
  finally { await file.dispose() }
}
