import { anySignal } from './anySignal'
import { copyVerifiedFile, fileSha256, type FileSink } from './fileDigest'
import { DEVICE_STORE, FILE_CHUNK_BYTES, FileIntegrityError, requireFileRange, requireFileRevision, type FileBytes, type FilePreview, type FileRevision } from './fileRevision'
export { DEVICE_STORE, FILE_CHUNK_BYTES, FileIntegrityError, requireFileRange, requireFileRevision }
export type { FileBytes, FilePreview, FileRevision }

/** One read-only entry point. Providers own byte acquisition; callers never select URLs or transports. */
export type FileRef = { item_id: string } | { message_id: string } | { attachment_id: string }
export type FileActor = { accountId: string; actorId: string }

export function fileRefKey(ref: FileRef): string {
  const keys = Object.keys(ref)
  for (const key of ['item_id', 'message_id', 'attachment_id'] as const) {
    const value = (ref as unknown as Record<string, unknown>)[key]
    if (keys.length === 1 && typeof value === 'string' && value) return `${key}:${value}`
  }
  throw new Error('Invalid file reference')
}

/**
 * `pending`: the message declared this file and its bytes are still on their way from the sender (`failed`: they did not
 * come, or were not the declared file). Its state is the file's alone; the message was delivered with its index.
 * `expired`: its cloud copy is gone; an image's preview outlives it. `denied`: the file stands, in a chat the reader is in,
 * but its message did not reach this reader (a whisper to others); `gone` is a file that is not there for the reader.
 */
export type FileMetadata = { status: 'ready'; revision: FileRevision } | { status: 'gone' | 'denied' | 'missing' | 'failed'; sha256: string | null }
  | { status: 'expired'; sha256: string | null; preview?: FilePreview }
  | { status: 'pending'; sha256: null; width?: number; height?: number }

/** The revision a file's metadata names, when it is ready. */
export const revisionSha = (metadata: FileMetadata | null | undefined): string | null => metadata?.status === 'ready' ? metadata.revision.sha256 : null

/** The authenticated server explicitly identified a physically missing object. */
export class MissingFileObjectError extends Error {
  constructor() { super('missing') }
}
/** The read acknowledgement found access withdrawn, the file gone or expired, or its content moved on: bytes already shown must be taken down. */
export class FileReadRevokedError extends Error {
  constructor(readonly reason: 'access' | 'revision' | 'gone' | 'expired') { super(reason === 'gone' || reason === 'expired' ? reason : 'File access or revision changed during download') }
}
/**
 * The server's refusal of a read (access withdrawn, the file gone, expired or missing, its content moved on, bytes that
 * are not its sha's): bytes already shown are taken down. Anything else (offline, a timeout, a 5xx) says nothing about them.
 */
export function isFileReadRefusal(error: unknown): boolean {
  return error instanceof FileReadRevokedError || error instanceof MissingFileObjectError || isFileIntegrityError(error)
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
  if (failure.name === 'FileNotUploadedError') return new FileNotUploadedError()
  const error = Object.assign(new Error(failure.message), { ...(failure.status !== undefined ? { status: failure.status } : {}), ...(failure.code !== undefined ? { code: failure.code } : {}) })
  if (failure.name === 'AbortError') error.name = 'AbortError'
  return error
}
/** How long an agent's read waits for bytes their sender is still uploading before saying so. */
export const ATTACHMENT_PENDING_WAIT_MS = 8_000
/** How long a reader waits, once it asked, for the device that keeps a file to upload it. */
export const DEVICE_UPLOAD_WAIT_MS = 600_000
/** The server tells a device of one reader's ask for one file at most this often: an ask sooner is not passed on. */
export const DEVICE_UPLOAD_ASK_MS = 30_000
/**
 * The answer to asking for a kept file (`chat.file_upload_request`): its device was told to upload it, or is offline; or
 * the file is no longer kept on a device (`answered`: the server's metadata of it now, already stored, or gone).
 */
export type FileUploadRequest = { status: 'requested' } | { status: 'offline'; host_label?: string | null } | { status: 'answered'; file: FileMetadata }
/** A download of a file still kept on a device: its device has not uploaded it yet (the server's `pending`). */
export class FileNotUploadedError extends Error {
  readonly code = 'device_upload_pending'
  // Named, so the class survives a read run in another process (fileReadFailure / fileReadError).
  constructor() { super('The file is kept on a device and not uploaded yet'); this.name = 'FileNotUploadedError' }
}
/** The device that keeps a file is offline, and nothing else holds its bytes. */
export function hostOfflineError(hostLabel: string | null | undefined) {
  return Object.assign(new Error(`The file is on ${hostLabel?.trim() || 'another device'}, which is offline.`), { code: 'host_offline' })
}

/** A declared attachment whose sender is still uploading its bytes, past the reader's wait: said with the file's name. */
export class AttachmentUploadPendingError extends Error {
  readonly code = 'upload_pending'
  constructor(fileName: string) { super(`${fileName}：发送方仍在上传，稍后用 download_file 再读`) }
}
export type ResolvedFile = Exclude<FileMetadata, { status: 'ready' }> | {
  status: 'ready'
  purpose: 'file'
  reader: Readonly<FileActor>
  revision: FileRevision
  read(offset: number, length: number): Promise<Uint8Array>
  stream(): AsyncIterable<Uint8Array>
  verifiedBlob?(): Promise<Blob | undefined>
  /** Opened with `showFirst`: rejects (FileReadRevokedError) when what was read must be taken down. Otherwise already settled by the first read. */
  acknowledgement?(): Promise<void>
  dispose(): Promise<void>
  /** `store`: into the shared file store (`fileStoreDirectory`): read-only, one sha once. */
  saveTo?(directory: string, name: string, store?: boolean): Promise<SavedFile>
}
export type SavedFile = { file_path: string; file_name: string; size_bytes: number; sha256: string; content_type: string; read_only?: true }
/** Display-only pixels/playback never confer a capability to download, open or re-upload the original. */
export type FileHandle = Extract<ResolvedFile, { status: 'ready' }>
type FilePreviewContent = Blob | { url: string; expiresAt: number }
/** An expired image's `content`: the preview its sender uploaded with it, which outlives the original's cloud copy. */
type ResolvedPreview = Exclude<FileMetadata, { status: 'ready' | 'expired' }> | { status: 'expired'; sha256: string | null; content?(): Promise<Blob> } | {
  status: 'ready'; purpose: 'preview'; revision: FileRevision
  content(): Promise<FilePreviewContent>; dispose(): Promise<void>
  /** The preview its sender uploaded with it, without reading the file (a video's frame); null when it has none. */
  stored(): Promise<Blob | null>
}
/**
 * How far a read has come, from the provider that carries its bytes (a slow machine's line shows it). `stalled`: no bytes
 * for a while — the line is stuck, and the read picks up where it stopped once they flow again; the next report clears it.
 */
export type FileProgress = (done: number, total: number, stalled?: true) => void
/** `reader`: whom a read goes for when it goes as this device's owner (`actor`), an agent's read of a file held here. */
/** `save`: a person is keeping this file, not looking at it: the download request says so. */
export type FileContext = { ref: FileRef; actor: FileActor; reader?: FileActor; signal?: AbortSignal; download?: true; save?: true; progress?: FileProgress }
export interface FileProviders {
  saveTo?(revision: FileRevision, context: FileContext, directory: string, name: string, store?: boolean): Promise<SavedFile>
  download?(revision: FileRevision, context: FileContext, sink: import('./fileDigest').FileSink): Promise<FileBytes>
  /**
   * This machine's own bytes of a sha (its store, a file it holds, its file cache), verified, without the network. `path`:
   * where they are, for a copy to clone them rather than write them again.
   */
  here?(sha256: string, context: FileContext): Promise<FileBytes & { path?: string } | null>
  /** Local records check account, device and project binding, including against a supplied authorized revision. */
  local(context: FileContext, authorized?: FileRevision): Promise<{ revision: FileRevision; open(): Promise<FileBytes> } | null>
  metadata(context: FileContext): Promise<FileMetadata>
  managed(revision: FileRevision, context: FileContext): Promise<FileBytes>
  /** Only an already-held owner SSH link. Null means unavailable; ACL/integrity failures must throw. */
  ssh(revision: FileRevision, context: FileContext): Promise<FileBytes | null>
  /** Ask the device that keeps the file to upload it (`chat.file_upload_request`). A reader with no such request has none. */
  requestUpload?(context: FileContext): Promise<FileUploadRequest>
  preview?(revision: FileRevision, context: FileContext, full: () => Promise<FileBytes>): Promise<FilePreviewContent>
  /** The preview its sender uploaded with a file, signed through the same reference: it outlives the original's cloud copy. */
  expiredPreview?(preview: FilePreview, context: FileContext): Promise<Blob>
}

type FileMetadataRow = Omit<FileRevision, 'sha256'> & { sha256: string | null; status: string; code?: string; upload?: string; live_document?: boolean }

/** The resolver response and an authorized message projection carry the same display metadata. */
export function parseFileMetadata(value: unknown, ref?: FileRef): FileMetadata {
  if (!value || typeof value !== 'object') throw new Error('Invalid file metadata')
  const row = value as FileMetadataRow
  // Released clients recognize object_not_found; upload distinguishes pending bytes from a failed copy.
  if (row.status === 'missing' && row.code === 'object_not_found') {
    if (row.upload === 'pending') return { status: 'pending', sha256: null, ...(row.width! > 0 && row.height! > 0 ? { width: row.width!, height: row.height! } : {}) }
    if (row.upload === 'failed') return { status: 'failed', sha256: null }
    return { status: 'missing', sha256: row.sha256 ?? null }
  }
  if (row.status === 'gone') return { status: row.status, sha256: row.sha256 ?? null }
  if (row.status === 'denied') return { status: row.status, sha256: null }
  if (row.status === 'expired') return { status: row.status, sha256: row.sha256 ?? null, ...(row.preview ? { preview: row.preview } : {}) }
  if (row.status === 'ready') return { status: row.status, revision: readyRevision(row, ref) }
  throw new Error('Invalid file metadata')
}

function readyRevision(row: FileMetadataRow, ref?: FileRef): FileRevision {
  // A text document: the attachments function names it `live-document`; the resolver (and so a message's file_metadata)
  // names it `managed-object` with `live_document: true`, so that clients released before `live-document` still open it.
  const source = row.live_document === true ? 'live-document' : row.source
  const { item_id, chat_id, file_name, content_type, size_bytes, sha256, width, height, preview, host_device_id, host_project_id, host_account_id, host_root, host_label, host_online, relative_path, updated_at, read_only } = row
  const revision = { source, item_id, chat_id, file_name, content_type, size_bytes, sha256, width, height, preview, host_device_id, host_project_id, host_account_id, host_root, host_label, host_online, relative_path,
    ...(typeof updated_at === 'string' && ref && 'item_id' in ref ? { updated_at } : {}), ...(typeof read_only === 'boolean' ? { read_only } : {}) }
  requireFileRevision(revision)
  return revision
}

const sameRevision = (a: FileRevision, b: FileRevision) => a.item_id === b.item_id && a.sha256 === b.sha256 && a.size_bytes === b.size_bytes

/** Why the server names no file to read now: it is missing, gone, expired, or otherwise not ready. */
function unreadableNow(now: Exclude<FileMetadata, { status: 'ready' }>): Error {
  if (now.status === 'missing') return new MissingFileObjectError()
  if (now.status === 'gone' || now.status === 'expired') return new FileReadRevokedError(now.status)
  if (now.status === 'denied') return new FileReadRevokedError('access')
  return new Error('File is no longer available')
}

/** The server no longer names the file as the reader resolved it: it is gone, expired, missing, or other content now. */
function refusedNow(now: FileMetadata, revision: FileRevision): Error | null {
  if (now.status !== 'ready') return unreadableNow(now)
  return now.revision.sha256 !== revision.sha256 || now.revision.size_bytes !== revision.size_bytes ? new FileReadRevokedError('revision') : null
}

const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal?.throwIfAborted()
  const aborted = () => { clearTimeout(timer); reject(signal!.reason) }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', aborted); resolve() }, ms)
  signal?.addEventListener('abort', aborted, { once: true })
})

/**
 * A file kept on a device this reader cannot read it on: that device is asked to upload it, and the reader waits until
 * the server names it in the cloud (a stored object, or the live document its text became), which it then reads like any
 * other (and so does everyone after it). The ask is
 * made again every DEVICE_UPLOAD_ASK_MS while the file is still on the device (a device that missed it hears it again;
 * the server passes no more on). The server answers at once when the device is offline; a device that goes offline
 * while asked is said the same way. A file too large to upload is refused by the server (`file_transfer_too_large`).
 */
async function uploadedRevision(providers: FileProviders, revision: FileRevision, context: FileContext): Promise<FileRevision> {
  const { requestUpload } = providers
  if (!requestUpload) throw new Error('This reader cannot ask for a file kept on a device')
  const stored = (now: FileMetadata): FileRevision | null => {
    const refused = refusedNow(now, revision)
    if (refused) throw refused
    const current = (now as Extract<FileMetadata, { status: 'ready' }>).revision
    if (current.source !== 'local') return current
    if (current.host_online === false) throw hostOfflineError(current.host_label)
    return null
  }
  const ask = async () => {
    const asked = await requestUpload(context)
    if (asked.status === 'offline') throw hostOfflineError(asked.host_label ?? revision.host_label)
    return asked.status === 'answered' ? stored(asked.file) : null
  }
  let askedAt = Date.now()
  const now = await ask()
  if (now) return now
  for (let waited = 0, wait = 500; ; waited += wait, wait = Math.min(wait * 2, 5_000)) {
    if (waited >= DEVICE_UPLOAD_WAIT_MS) {
      throw Object.assign(new Error(`${revision.host_label?.trim() || 'The device that keeps this file'} did not upload it in time. Read the file again.`), { code: 'upload_timeout' })
    }
    await pause(wait, context.signal)
    const current = stored(await providers.metadata(context))
    if (current) return current
    if (Date.now() - askedAt >= DEVICE_UPLOAD_ASK_MS) {
      askedAt = Date.now()
      const answered = await ask()
      if (answered) return answered
    }
  }
}

/**
 * Authorization is already resolved; this is the sole byte selection: this machine, then (a file kept by a device of this
 * account, whether or not the cloud holds a copy) that device here or over its SSH link, then the cloud — a kept file with
 * no cloud copy is uploaded by its device first, and a
 * text document's bytes are its text, which the cloud answers inline.
 */
export async function openFileBytes(providers: FileProviders, revision: FileRevision, context: FileContext,
  local?: Awaited<ReturnType<FileProviders['local']>>, destination?: FileSink): Promise<FileBytes> {
  const consume = async (source: FileBytes) => {
    if (!destination) return source
    // A copy written to a sink cannot be taken back: it waits for the read acknowledgement.
    try { await source.acknowledged; return await copyVerifiedFile(revision, source, destination, context.signal) }
    finally { await source.dispose() }
  }
  if (local) return consume(await local.open())
  const kept = revision.sha256 ? await providers.here?.(revision.sha256, context) : null
  if (kept) return consume(kept)
  // A file a device of this account keeps is read on that device first, here or over its SSH link: also while the cloud
  // holds a copy of it, which the server answers as that copy with where the device keeps it alongside (GUYI-AI/gugu-dev#2115).
  const onDevice = revision.host_device_id && context.actor.accountId === revision.host_account_id
    ? (revision.source === 'local' ? revision : { ...revision, source: 'local' as const }) : null
  if (onDevice) {
    // The file's own id, however it was asked for (a message, an attachment): this device keeps files by item. Without it
    // an agent's read of a file on this very disk would miss, and have its own device upload it.
    const ref = revision.item_id ? Object.freeze({ item_id: revision.item_id }) : context.ref
    const own = { ...context, ref, actor: Object.freeze({ accountId: context.actor.accountId, actorId: context.actor.accountId }), reader: context.actor }
    const here = await providers.local(own, onDevice)
    if (here && sameRevision(here.revision, revision)) return consume(await here.open())
    context.signal?.throwIfAborted()
    const ssh = await providers.ssh(onDevice, own)
    if (ssh) return consume(ssh)
  }
  const read = async (stored: FileRevision) => destination && providers.download
    ? providers.download(stored, context, destination) : consume(await providers.managed(stored, context))
  if (revision.source === 'local') return read(await uploadedRevision(providers, revision, context))
  // Named a stored object, the file went back to a device (new content published there) before its download was signed.
  try { return await read(revision) } catch (error) {
    if (!(error instanceof FileNotUploadedError)) throw error
    return read(await uploadedRevision(providers, revision, context))
  }
}

export function createFileResolver(providers: FileProviders) {
  function resolveFile(ref: FileRef, actor: FileActor, options: { localOnly: true; purpose?: 'file'; signal?: AbortSignal }): Promise<ResolvedFile | null>
  function resolveFile(ref: FileRef, actor: FileActor, options: { purpose: 'preview'; metadata?: FileMetadata; signal?: AbortSignal }): Promise<ResolvedPreview>
  /**
   * `lastKnown`: the revision the caller already holds (a message's file, one it read before). When this machine has
   * its bytes they are read at once, as this machine's own bytes are, and the server is asked once, behind them
   * (`acknowledgement`): expiry and revocation are not all pushed. A reader that shows them takes them down only if the
   * server refuses (`isFileReadRefusal`). Not here: the file is resolved as ever.
   */
  function resolveFile(ref: FileRef, actor: FileActor, options?: { purpose?: 'file'; signal?: AbortSignal; progress?: FileContext['progress']; save?: true; showFirst?: true; lastKnown?: FileRevision }): Promise<ResolvedFile>
  async function resolveFile(ref: FileRef, actor: FileActor, options: { purpose?: 'file' | 'preview'; metadata?: FileMetadata; localOnly?: boolean; signal?: AbortSignal; progress?: FileContext['progress']; save?: true; showFirst?: true; lastKnown?: FileRevision } = {}): Promise<ResolvedFile | ResolvedPreview | null> {
    if (!actor.accountId || !actor.actorId) throw new Error('File reader is not signed in')
    fileRefKey(ref)
    const cancellation = new AbortController()
    const context: FileContext = { ref: Object.freeze({ ...ref }), actor: Object.freeze({ ...actor }), signal: options.signal, ...(options.progress ? { progress: options.progress } : {}), ...(options.save ? { save: true as const } : {}) }
    context.signal?.throwIfAborted()
    // The server names a folder file as it is now. This device can answer a message's or an attachment's file, or a local probe.
    const local = options.localOnly || !('item_id' in ref) ? await providers.local(context) : null
    if (options.localOnly && !local) return null
    if (local && (local.revision.source !== 'local' || local.revision.host_account_id !== context.actor.accountId)) throw new Error('Local file is not owned by this account')
    const { metadata, kept } = await authorizeSnapshot()
    if (metadata.status !== 'ready') return unavailable(metadata)
    const revision = Object.freeze({ ...metadata.revision })
    requireFileRevision(revision)
    context.signal = anySignal([options.signal, cancellation.signal])
    return snapshot()

    /** Resolving metadata never signs or reads. The first byte read opens exactly one authorized snapshot. */
    function snapshot(): FileHandle | ResolvedPreview {
      let disposed = false
      let opened: Promise<FileBytes> | undefined
      const check = () => {
        context.signal?.throwIfAborted()
        if (disposed) throw new Error('File handle is disposed')
      }
      /**
       * Bytes of the file as the caller knew it, read here without asking: the one question, whether its sha still stands.
       * Asked once, at the handle's start, under no reader's signal: a page closed or a handle let go before the answer
       * still hears a refusal.
       */
      const standing = kept ? confirmKnownRevision() : undefined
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
        return { status: 'ready', purpose: 'preview', revision, dispose, async stored() {
          check()
          if (!revision.preview || !providers.expiredPreview) return null
          const blob = await providers.expiredPreview(revision.preview, context)
          check()
          return blob
        }, content() {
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
        async verifiedBlob() {
          check()
          const file = await get()
          check()
          const blob = await file.verifiedBlob?.()
          check()
          return blob
        },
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

    function unavailable(file: Exclude<FileMetadata, { status: 'ready' }>) {
      return options.purpose === 'preview' && file.status === 'expired' && file.preview && providers.expiredPreview
        ? { status: file.status, sha256: file.sha256, content: () => providers.expiredPreview!(file.preview!, context) } : file
    }

    async function authorizeSnapshot() {
      // A message supplies display metadata only. Full-file reads always re-resolve authorization.
      // An expired row without a preview may be one a client before previews parsed and stored: it is asked again.
      const projected = options.purpose === 'preview' && !(options.metadata?.status === 'expired' && !options.metadata.preview) ? options.metadata : undefined
      if (projected && projected.status !== 'ready') return { metadata: projected, kept: null }
      if (projected && 'item_id' in ref && projected.revision.item_id !== ref.item_id) throw new Error('File preview reference changed')
      const known = !local && options.purpose !== 'preview' && options.lastKnown?.sha256 ? options.lastKnown : undefined
      const kept = known ? await providers.here?.(known.sha256!, context) ?? null : null
      const metadata = local ? { status: 'ready' as const, revision: local.revision }
        : kept ? { status: 'ready' as const, revision: known! } : projected ?? await providers.metadata(context)
      return { metadata, kept }
    }

    /** Confirm once without the reader's abort signal so closing the view does not swallow a refusal. */
    async function confirmKnownRevision() {
      const now = await providers.metadata({ ...context, signal: undefined }).catch((error: unknown) => {
        const status = (error as { status?: number } | null)?.status
        throw status === 403 || status === 404 ? new FileReadRevokedError('access') : error
      })
      // A pending or failed answer says nothing against bytes this machine already has.
      if (now.status === 'pending' || now.status === 'failed') return
      const refused = refusedNow(now, revision)
      if (refused) throw refused
    }
  }
  /**
   * A file kept on a device, sent or copied elsewhere: the copy is made from its cloud copy, so while it has none that
   * can be read (the server answers `upload_needed`) its device uploads it, as it does for a reader who cannot reach it
   * (`uploadedRevision`). Resolves once the server names the file as a stored object; a stored file resolves at once.
   */
  async function uploadKept(ref: FileRef, actor: FileActor, signal?: AbortSignal): Promise<void> {
    const context: FileContext = { ref: Object.freeze({ ...ref }), actor: Object.freeze({ ...actor }), signal }
    const now = await providers.metadata(context)
    if (now.status !== 'ready') throw unreadableNow(now)
    if (now.revision.source === 'local') await uploadedRevision(providers, now.revision, context)
  }
  return Object.assign(resolveFile, { uploadKept })
}

type BlobSource = { pull(controller: { enqueue(bytes: Uint8Array): void; close(): void }): Promise<void>; cancel?(): Promise<void> }
/**
 * @@@blob-keeps-error - a body stream that errors reaches `Response.blob()` as a bare TypeError ("Failed to fetch"): the
 * reader's own error (its code: OFFLINE, a refusal, an integrity failure) is what the caller is told instead.
 */
async function streamedBlob(source: BlobSource, contentType: string): Promise<Blob> {
  let failure: { error: unknown } | undefined
  try {
    const blob = await new Response(new ReadableStream<Uint8Array>({ async pull(controller) {
      try { await source.pull(controller) } catch (error) { failure = { error }; throw error }
    }, ...(source.cancel ? { cancel: () => source.cancel!() } : {}) })).blob()
    return blob.slice(0, blob.size, contentType)
  } catch (error) { throw failure ? failure.error : error }
}
const handleBlob = async (file: FileHandle) => {
  const original = await file.verifiedBlob?.()
  if (original) return original.slice(0, original.size, file.revision.content_type)
  const chunks = file.stream()[Symbol.asyncIterator]()
  return streamedBlob({ async pull(controller) {
    const next = await chunks.next()
    if (next.done) controller.close(); else controller.enqueue(next.value)
  }, async cancel() { await chunks.return?.(); } }, file.revision.content_type)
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
  if (file.verifiedBlob) return (await file.verifiedBlob()).slice(0, file.size, contentType)
  let offset = 0
  return streamedBlob({ async pull(controller) {
    if (offset === file.size) { controller.close(); return }
    const length = Math.min(FILE_CHUNK_BYTES, file.size - offset), bytes = await file.read(offset, length)
    if (bytes.length !== length) throw new Error('File snapshot length changed')
    offset += bytes.length; controller.enqueue(bytes)
  } }, contentType)
}

type FileStageSource = { revision: { size_bytes: number; sha256?: string; content_type: string }; stream(): AsyncIterable<Uint8Array>; dispose(): Promise<void> }
export type FileStageCommand = { op: 'begin'; name: string; revision: FileStageSource['revision'] } | { op: 'chunk'; id: string; bytes: Uint8Array } | { op: 'commit'; id: string; sha256?: string } | { op: 'abort'; id: string }
/**
 * Native caches receive a file's or a generated Blob's bounded frames, then verify and atomically publish a private file token.
 * A source that knows no digest before it is read (a file arriving from another computer, a generated Blob) is hashed as its
 * frames go, and the commit carries that digest: nothing has to hold the whole file to name it first.
 */
export async function stageFileSource(file: FileStageSource, name: string, send: (command: FileStageCommand) => Promise<unknown>): Promise<string> {
  let id: string | undefined, written = 0
  const hash = file.revision.sha256 === undefined ? fileSha256.create() : null
  try {
    const { id: stageId } = (await send({ op: 'begin', name, revision: file.revision }) as { id?: unknown } | null) ?? {}
    if (typeof stageId !== 'string' || !stageId) throw new Error('Invalid native file stage')
    id = stageId
    for await (const bytes of file.stream()) { requireFileRange(file.revision.size_bytes, written, bytes.length); hash?.update(bytes); await send({ op: 'chunk', id, bytes }); written += bytes.length }
    if (written !== file.revision.size_bytes) throw new Error('Incomplete native file stage')
    await send({ op: 'commit', id, ...(hash ? { sha256: Array.from(hash.digest(), byte => byte.toString(16).padStart(2, '0')).join('') } : {}) }); return id
  } catch (error) { if (id) await send({ op: 'abort', id }); throw error }
  finally { hash?.destroy(); await file.dispose() }
}
