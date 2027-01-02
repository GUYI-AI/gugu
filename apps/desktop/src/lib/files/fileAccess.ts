import type { FileOption, FilePick } from '../../../shared/chat-file-actions'
import { attachmentFileRef, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { anySignal } from '@gugu/core/shared/anySignal'
import { cloudFileProviders, filePreviewCacheKey, requestFileUpload } from '@gugu/core/cloud/fileProviders'
import { createFileMetadataLoader } from '@gugu/core/cloud/fileMetadata'
import { attachmentRequest, attachmentSha256 } from '@gugu/core/cloud/attachmentsApi'
import { setFileReadsOffline } from '@gugu/core/cloud/fileDownloadRetry'
import { link } from '../connection/link'
import { blobBytes, createBlobFileSink, type FileChunkCache } from '@gugu/core/shared/fileCache'
import { createFileResolver, fileReadError, parseFileMetadata, requireFileRange, snapshotBlob, FILE_CHUNK_BYTES, type FileBytes, type FileContext, type FileMetadata, type FilePreview, type FileProviders, type FileReadFailure, type FileRevision } from '@gugu/core/shared/fileResolver'
import { attachmentsEndpoint } from '../attachmentServer'
import { budgetedCacheWriter } from '../attachmentCacheBudget'
import { rendererLogger } from '../log'
import { currentInteractionPolicy } from '../interactionPolicy'
import { getRendererSession, observeRendererSession } from '../sessionPublication'

const CACHE_NAME = 'gugu-attachments-v1'
export const attachmentCache = () => caches.open(CACHE_NAME)
export const matchAttachment = (request: string) => caches.match(request, { cacheName: CACHE_NAME })
export const attachmentCacheOrigin = 'https://attachments.gugu.invalid'
export const fullKey = (accountId: string, sha: string) => `${attachmentCacheOrigin}/account/${encodeURIComponent(accountId)}/sha256/${sha}`
const log = rendererLogger('attachments')
export const ATTACHMENT_CACHE_BYTES = 10 * 1024 ** 3
const CHUNK_PREFIX = `${attachmentCacheOrigin}/chunks/`
/** 续传分片带写入时刻:一天内的是读到一半的(不计入、不删,别的窗口也可能正在读),更早的是崩溃留下的(删)。 */
const CHUNK_WRITTEN_AT = 'x-gugu-written-at'
const CHUNK_ORPHAN_MS = 24 * 60 * 60_000
/**
 * On the desktop main keeps every file this machine reads (its file cache): the page cache holds only what the page draws
 * from (previews, which revision a source was last read at). Originals and chunks an earlier build kept here are dropped.
 */
export const mainKeepsFiles = !!globalThis.window?.electronAPI
const ORIGINAL = new RegExp(`^${attachmentCacheOrigin}/account/[^/]+/sha256/`)
const attachmentWriter = budgetedCacheWriter(attachmentCache, ATTACHMENT_CACHE_BYTES,
  (url, response) => mainKeepsFiles && (ORIGINAL.test(url) || url.startsWith(CHUNK_PREFIX)) ? 'drop' : !url.startsWith(CHUNK_PREFIX) ? 'budget'
    : Date.now() - Number(response.headers.get(CHUNK_WRITTEN_AT) ?? 0) < CHUNK_ORPHAN_MS ? 'keep' : 'drop',
  (error) => log.warn({ error }, 'attachment cache trim failed'))
/** 写进附件缓存的唯一入口(打开的原图、预览、发送时留的本机副本)。 */
export const putAttachment = attachmentWriter.put
let account = getRendererSession()?.user.id, generation = new AbortController()
observeRendererSession(({ session }) => {
  if (session?.user.id === account) return
  generation.abort(new Error('File reader account changed')); generation = new AbortController(); account = session?.user.id
})
export function fileReader(as?: string | null) {
  const accountId = getRendererSession()?.user.id
  if (!accountId) throw new Error('File reader is not signed in')
  return { accountId, actorId: as ?? accountId }
}
export const fileReadSignal = () => generation.signal
const endpoint = async (context: FileContext) => {
  context.signal?.throwIfAborted()
  if (context.actor.accountId !== fileReader().accountId) throw new Error('File reader account changed')
  return attachmentsEndpoint()
}
const key = (id: string, index: number) => `${CHUNK_PREFIX}${id}/${index}`
const chunks: FileChunkCache = {
  async get(id, index) { const hit = await matchAttachment(key(id, index)); return hit ? new Uint8Array(await hit.arrayBuffer()) : null },
  async put(id, index, bytes) { requireFileRange(FILE_CHUNK_BYTES, 0, bytes.length); await (await attachmentCache()).put(key(id, index), new Response(new Uint8Array(bytes), { headers: { [CHUNK_WRITTEN_AT]: String(Date.now()) } })) },
  async clear(id) { const cache = await attachmentCache(); await Promise.all((await cache.keys()).filter(request => request.url.startsWith(`${attachmentCacheOrigin}/chunks/${id}/`)).map(request => cache.delete(request))) },
}
// @@@offline-now: the page's file reads (the web, the phone, the window's own requests) are offline when its link is down.
setFileReadsOffline(() => link.state() === 'down', { before: true })
/**
 * The line is back for file reads: the link's return here, or (on the desktop) main's backend answering again, since main
 * carries the transfer and may have judged itself offline after this page's link came back. Each says one edge only.
 */
export function onFileReadsBack(listener: () => void): () => void {
  const offLink = link.onReadAgain(listener)
  const offMain = globalThis.window?.electronAPI?.eventOn('files:back', () => listener())
  return () => { offLink(); offMain?.() }
}
const metadata = createFileMetadataLoader(async (context, refs) => attachmentRequest(await endpoint(context), 'file-resolve', { refs, as: context.actor.actorId }, context.signal,
  () => context.progress?.(0, 0, true)))
/** A failure main hands back as a value (`fileReadFailure`) is the same error here (`fileReadError`): its kind survives IPC. */
const native = async (op: string, context: FileContext, args = {}): Promise<unknown> => {
  if (!window.electronAPI) return null
  const answer = await window.electronAPI.invoke('files:read', { op, actor: context.actor, ref: context.ref, ...(context.reader && { reader: context.reader }), ...args })
  const failed = answer && typeof answer === 'object' && !(answer instanceof Uint8Array) ? (answer as { failed?: FileReadFailure }).failed : undefined
  if (failed) throw fileReadError(failed)
  return answer
}
/** A read whose bytes the main process carries (this computer's copy, or one over the SSH link): how far it has come, while it runs. */
async function nativeWithProgress(op: 'open' | 'ssh' | 'cloud', context: FileContext, args: Record<string, unknown>): Promise<unknown> {
  const electron = window.electronAPI
  if (!context.progress || !electron) return native(op, context, args)
  const id = crypto.randomUUID(), progress = context.progress
  const off = electron.eventOn('files:read-progress', (row) => {
    const { id: of, done, total, stalled } = row as { id: string; done: number; total: number; stalled?: true }
    if (of === id) progress(done, total, stalled)
  })
  try { return await native(op, context, { ...args, progress: id }) } finally { off() }
}
const nativeBytes = (context: FileContext, file: { id: string; size: number }): FileBytes => ({
  size: file.size,
  async read(offset, length) { context.signal?.throwIfAborted(); return new Uint8Array(await native('read', context, { id: file.id, offset, length }) as Uint8Array) },
  async dispose() { await native('dispose', context, { id: file.id }) },
})
/** This machine's bytes, at the address main serves them (`gugu-preview://<id>/<sha>`): one response for a Blob, ranges for random access. */
type ServedFile = { id: string; size: number; url: string }
async function fetchServed(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, init)
  if (!response.ok) throw new Error(`This machine's copy could not be read (${response.status})`)
  return response
}
async function servedBlob(file: ServedFile, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const blob = await (await fetchServed(file.url, { signal })).blob()
  signal?.throwIfAborted()
  if (blob.size !== file.size) throw new Error("This machine's copy changed while it was read")
  return blob
}
const servedBytes = (context: FileContext, file: ServedFile): FileBytes => ({
  size: file.size,
  verifiedBlob: () => servedBlob(file, context.signal),
  async read(offset, length) {
    context.signal?.throwIfAborted()
    requireFileRange(file.size, offset, length)
    if (length === 0) return new Uint8Array()
    const bytes = new Uint8Array(await (await fetchServed(file.url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, signal: context.signal })).arrayBuffer())
    if (bytes.byteLength !== length) throw new Error('This machine\'s copy changed while it was read')
    return bytes
  },
  async dispose() { await native('dispose', context, { id: file.id }) },
})
const imageCache = { match: matchAttachment, put: async (request: string, response: Response) => putAttachment(request, await response.blob()) }
type CloudProviders = Pick<FileProviders, 'metadata' | 'managed' | 'requestUpload' | 'preview' | 'expiredPreview'>
/**
 * On the desktop main reads and saves every cloud file (`files:read` ops `cloud`…, `download`): it signs, reads, verifies
 * and keeps the bytes in this machine's file cache. The window downloads and hashes nothing: it reads the kept copy at its
 * address, like this machine's own files, and a `<video>` its signed address, which main signs. A failure comes back as a
 * value and is the same error here (`fileReadError`); a read this side lets go is stopped in main. Hosts with no main
 * process (the web, the phone) read in the page.
 */
async function mainRead(op: 'cloud' | 'cloud-preview' | 'cloud-expired-preview' | 'download' | 'open-with', context: FileContext, args: Record<string, unknown>) {
  context.signal?.throwIfAborted()
  const read = crypto.randomUUID(), cancel = () => { void native('cancel', context, { read }) }
  context.signal?.addEventListener('abort', cancel, { once: true })
  try {
    return await (op === 'cloud' ? nativeWithProgress(op, context, { ...args, read }) : native(op, context, { ...args, read })) as Record<string, unknown>
  } finally { context.signal?.removeEventListener('abort', cancel) }
}
function mainCloudProviders(): CloudProviders {
  const read = async (revision: FileRevision, context: FileContext): Promise<FileBytes> => {
    const file = await mainRead('cloud', context, { revision }) as { id: string; size: number; url?: string; ack?: true }
    const bytes = file.url ? servedBytes(context, file as ServedFile) : nativeBytes(context, file)
    if (!file.ack) return bytes
    const acknowledged = native('ack', context, { id: file.id }).then(() => undefined)
    acknowledged.catch(() => undefined)
    return { ...bytes, acknowledged }
  }
  // A preview's bytes, kept in the page's attachment cache under the same key a page read keeps them.
  const cachedPreview = async (context: FileContext, sha256: string, contentType: string, fetchBytes: () => Promise<Uint8Array>) => {
    const key = filePreviewCacheKey(context, sha256), hit = await imageCache.match(key)
    if (hit) return hit.blob()
    const blob = new Blob([await fetchBytes() as Uint8Array<ArrayBuffer>], { type: contentType })
    await imageCache.put(key, new Response(blob)); return blob
  }
  return {
    metadata: async (context): Promise<FileMetadata> => {
      context.signal?.throwIfAborted()
      const row = await metadata(context)
      context.signal?.throwIfAborted()
      return parseFileMetadata(row, context.ref)
    },
    managed: read,
    // Asked from the page: the server tells the device that keeps the file, and the read waits for it like any reader.
    requestUpload: async context => requestFileUpload(await endpoint(context), context),
    async preview(revision, context, full) {
      const video = revision.content_type.startsWith('video/')
      if (!video && !revision.content_type.startsWith('image/')) throw new Error('File has no media preview')
      // An image without a preview of its own is shown from the file itself, read like any file.
      if (!video && !revision.preview) return snapshotBlob(await full(), revision.content_type)
      const shown = () => mainRead('cloud-preview', context, { revision })
      if (video) return await shown() as { url: string; expiresAt: number }
      return cachedPreview(context, revision.preview!.sha256, revision.preview!.content_type, async () => (await shown()).bytes as Uint8Array)
    },
    expiredPreview: (preview: FilePreview, context) => cachedPreview(context, preview.sha256, preview.content_type,
      async () => (await mainRead('cloud-expired-preview', context, { preview })).bytes as Uint8Array),
  }
}
const cloud: CloudProviders = mainKeepsFiles ? mainCloudProviders()
  : cloudFileProviders({ endpoint, metadata, cache: chunks, sink: async size => createBlobFileSink(size), imageCache })
export const resolveFile = createFileResolver({ ...cloud,
  // @@@phone-kept-copy - With no main process (the phone, the web) this machine's bytes of a sha are the copy the page kept;
  // without it, sharing or opening a file already on screen downloaded all of it again.
  async here(sha256, context) {
    if (mainKeepsFiles) {
      const file = await storedBytes(context, sha256)
      return file ? servedBytes(context, file) : null
    }
    const kept = await keptAttachmentCopy(sha256, '')
    return kept ? blobBytes(kept) : null
  },
  async local(context) {
    const revision = await native('local', context) as FileRevision | null
    return revision ? { revision, async open() { return servedBytes(context, await nativeWithProgress('open', context, { revision }) as ServedFile) } } : null
  },
  async ssh(revision, context) {
    const file = await nativeWithProgress('ssh', context, { revision }) as { id: string; size: number } | null
    return file ? nativeBytes(context, file) : null
  },
})

/** Where there is no main process, the page's own kept copy, checked against the sha. On the desktop main keeps every copy. */
export async function keptAttachmentCopy(sha256: string, contentType: string): Promise<Blob | null> {
  if (mainKeepsFiles) return null
  const hit = await matchAttachment(fullKey(fileReader().accountId, sha256))
  if (!hit) return null
  const blob = await hit.blob()
  return await attachmentSha256(blob) === sha256 ? blob.slice(0, blob.size, contentType || blob.type) : null
}

/**
 * The one way to the bytes of `sha256` the main process holds on this machine (its file store, an original this machine sent,
 * its file cache, a file it holds), checked against the sha: their address, until disposed. No network.
 */
const storedBytes = (context: FileContext, sha256: string, contentType = '') =>
  native('stored', context, { sha256, contentType }) as Promise<ServedFile | null>

/** Main's record of the chat-folder files this account read or sent here: `itemId` as last read, when its bytes are here. */
const recordContext = (itemId: string): FileContext => ({ ref: { item_id: itemId }, actor: fileReader() })
export const knownFileRecord = async (itemId: string) => await native('known', recordContext(itemId)) as FileRevision | null
/** Refused this reader, or its content moved on: what was read of it no longer opens offline. */
export const forgetFileRecord = async (itemId: string) => { await native('refused', recordContext(itemId)) }
/** A file this account just sent, recorded so it opens offline from the bytes it was sent from. */
export async function recordSentFile(revision: FileRevision): Promise<void> {
  await native('sent', recordContext(revision.item_id!), { revision })
}

/** The same bytes for a reader that holds no revision, a thumbnail or a sent copy (`localAttachmentCopy`). */
export async function nativeLocalBytes(sha256: string, contentType = ''): Promise<{ url: string; size: number; blob(): Promise<Blob>; release(): Promise<void> } | null> {
  if (!globalThis.window?.electronAPI) return null
  const context: FileContext = { ref: { attachment_id: sha256 }, actor: fileReader(), signal: fileReadSignal() }
  const file = await storedBytes(context, sha256, contentType)
  if (!file) return null
  return {
    url: file.url, size: file.size,
    async blob() { const blob = await servedBlob(file, context.signal); return contentType ? blob.slice(0, blob.size, contentType) : blob },
    async release() { await native('dispose', context, { id: file.id }) },
  }
}

/**
 * A chat file saved to this computer by main: the save dialog asks where, and the bytes come from this machine's copy, read
 * into its file cache first when they are not here. `sha256`: the bytes this window already knows, saved from this
 * machine without asking the server when they are here. `saved: false`: the person cancelled; `revision`: the file as
 * the server named it. `open`: opened in its system app instead, with no dialog, as the person's own copy in
 * `<Downloads>/咕咕/<folder>/` (`folder`: the chat it is in). Null where the page saves (the web, the phone).
 */
type Unavailable = Exclude<FileMetadata['status'], 'ready'>
export async function nativeDownload(ref: FileContext['ref'], actor: FileContext['actor'], fileName: string, sha256?: string | null, open?: { folder?: string }): Promise<{ saved: boolean; revision?: FileRevision } | { status: Unavailable } | null> {
  if (!mainKeepsFiles) return null
  return await mainRead(open ? 'open-with' : 'download', { ref, actor, signal: fileReadSignal() }, { name: fileName, ...(sha256 ? { sha256 } : {}), ...(open?.folder ? { folder: open.folder } : {}) }) as { saved: boolean; revision?: FileRevision } | { status: Unavailable }
}

/**
 * @@@tell-saves - A person kept a copy of a chat file: saved on a device, opened in its app, or shared out. Said after it
 * happened and apart from however its bytes came (most are already on this machine, so no request would carry it), and
 * only where the account's organization records it; looking at a file says nothing.
 */
export function tellFileSaved(ref: FileContext['ref'], by?: FileContext['actor']): void {
  if (!currentInteractionPolicy()?.recordsSaves) return
  const actor = by ?? fileReader()
  void endpoint({ ref, actor }).then(at => attachmentRequest(at, 'file-download', { ref, as: actor.actorId, request_id: crypto.randomUUID(), save: true }))
    .catch((error: unknown) => log.warn({ error }, 'saved file not recorded'))
}
// The desktop's main saves from its own menus and for an App; the window that asked says it.
globalThis.window?.electronAPI?.eventOn('files:saved', data => { const { ref, actor } = data as Pick<FileContext, 'ref' | 'actor'>; tellFileSaved(ref, actor) })

/** Where a chat file's bytes are kept, from the same metadata batch the resolver reads: no bytes, no transfer. */
export const fileMetadata = (itemId: string) => cloud.metadata({ ref: { item_id: itemId }, actor: fileReader(), signal: fileReadSignal() })
/** An explicit copy flow needs live server permission, not a remembered preview or a local-file shortcut. */
export const freshFileMetadata = (ref: FileContext['ref'], local: AbortSignal) =>
  cloud.metadata({ ref, actor: fileReader(), signal: anySignal([fileReadSignal(), local]) })


/** The UI's placement and recent-open tracking share the resolver's no-network local probe. */
export async function localFileRevision(itemId: string): Promise<FileRevision | null> {
  if (!globalThis.window?.electronAPI) return null
  const file = await resolveFile({ item_id: itemId }, fileReader(), { localOnly: true, signal: fileReadSignal() })
  if (file?.status !== 'ready') return null
  try { return file.revision } finally { await file.dispose() }
}

/** Preserve the original reader through a menu pick. No URL or local path crosses this boundary. */
export function desktopFileOptions(source: AttachmentSource) {
  const ref = attachmentFileRef(source)
  if (!ref || !mainKeepsFiles || !getRendererSession()?.user.id) return null
  const actor = fileReader(source.kind === 'message' ? source.as : null)
  const signal = fileReadSignal()
  return async (pick?: FilePick | 'menu'): Promise<FileOption[]> => {
    signal.throwIfAborted()
    const options = await native('file-actions', { actor, ref }, { pick })
    signal.throwIfAborted()
    return options as FileOption[]
  }
}
