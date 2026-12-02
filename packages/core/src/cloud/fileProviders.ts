import { egress } from '../shared/egress'
import { sha256 } from '@noble/hashes/sha2.js'
import { copyVerifiedFile, type FileSink } from '../shared/fileDigest'
// Signed-URL expiries are on the backend's clock (`@@@server-clock`).
import { serverNow } from '../shared/serverClock'
import { FILE_CHUNK_BYTES, FileNotUploadedError, FileReadRevokedError, MissingFileObjectError, fileRefKey, requireFileRange, parseFileMetadata, snapshotBlob, type FileBytes, type FileContext, type FileMetadata, type FilePreview, type FileProviders, type FileRevision, type FileUploadRequest } from '../shared/fileResolver'
import type { FileChunkCache } from '../shared/fileCache'
import { attachmentRequest, type AttachmentsEndpoint } from './attachmentsApi'
import { anySignal } from '../shared/anySignal'
import { isTransientFileReadError, retryFileDownload } from './fileDownloadRetry'
import { createFileDownloadTransport, fileDownloadSession, type FileDownloadSession } from './fileDownloadRouting'

export type { FileChunkCache } from '../shared/fileCache'
type Download = { status: string; code?: string; source?: string; url: string; expires_at?: string; origin_available?: boolean; download_id: string; sha256: string | null; size_bytes: number; bucket_id?: string; object_name?: string; message_id?: string }
type SignedDownload = { lease: Download; direct: boolean }
const missingObject = (row: { status: string; code?: string }) => row.status === 'missing' && row.code === 'object_not_found'
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const cacheKey = (context: FileContext, digest: string) => hex(sha256(new TextEncoder().encode(JSON.stringify([context.actor, fileRefKey(context.ref), digest]))))
const sameLegacyObject = (revision: FileRevision, row: { bucket_id?: string; object_name?: string; message_id?: string }) =>
  !revision.legacy_object || row.bucket_id === revision.legacy_object.bucket_id && row.object_name === revision.legacy_object.object_name && row.message_id === revision.legacy_object.message_id
// An unhashed historical object cannot authenticate persistent cached chunks between opens.
/** Where a preview's verified bytes are kept for this reader and reference (`imageCache`). */
export const filePreviewCacheKey = (context: FileContext, sha256: string) => `https://attachments.gugu.invalid/preview/${cacheKey(context, sha256)}`
const uncached: FileChunkCache = { get: async () => null, put: async () => {}, clear: async () => {} }

/** Bytes per download lane: a file gets one more parallel ranged GET per this many bytes, up to `DOWNLOAD_LANES`. */
const DOWNLOAD_LANE_BYTES = 8 * 1024 * 1024
// Three connections saturate the object store from one host (measured 11-22: 3 streams ≈ 11.7 MB/s, 6 add nothing).
const DOWNLOAD_LANES = 3

/**
 * Retain verified chunks; reconnect only the incomplete chunk, with the signer's authorized origin fallback.
 * @@@download-lanes - a large file is read as up to `lanes` contiguous byte ranges of the same signed URL at once. The
 * first lane streams to the reader; the others run ahead into the chunk cache, which is where every chunk already goes,
 * and the reader takes theirs from it in order. The whole-file digest is still checked by the reader, in order.
 */
function remoteSource(size: number, key: string, cache: FileChunkCache, sign: (renew?: boolean, origin?: boolean) => Promise<SignedDownload>, fetcher: () => Promise<typeof globalThis.fetch>, session: FileDownloadSession, signal?: AbortSignal, progress?: FileContext['progress'], lanes = 1) {
  const count = Math.max(1, Math.ceil(size / FILE_CHUNK_BYTES))
  const width = Math.max(1, Math.min(lanes, Math.ceil(size / DOWNLOAD_LANE_BYTES)))
  const stop = new AbortController(), stopping = anySignal([signal, stop.signal])
  let lease: Download | undefined, origin = false, leasing: Promise<void> | undefined, renewal: Promise<void> | undefined, switching: Promise<void> | undefined
  let last: { index: number; bytes: Uint8Array } | undefined, received = 0, failure: unknown, failed: ((error: unknown) => void) | undefined
  const settled = new Set<number>()
  const failing = new Promise<never>((_, reject) => { failed = reject }); failing.catch(() => undefined)
  const apply = (signed: SignedDownload) => { lease = signed.lease; origin = signed.direct }
  // Only a genuinely expired lease can be renewed. Other lanes may have renewed it already.
  const shouldRenewLease = (response: Response, used: Download | undefined, expires: number) =>
    response.status === 403 && lease === used && !renewal && Number.isFinite(expires) && expires <= serverNow()
  const target = () => ({ stage: origin ? 'oss' as const : 'cdn' as const, url: lease!.url })
  const length = (index: number) => Math.min(FILE_CHUNK_BYTES, size - index * FILE_CHUNK_BYTES)
  const done = (index: number) => {
    if (settled.has(index)) return
    settled.add(index); received += length(index); progress?.(received, size)
  }
  const lane = (first: number, end: number) => {
    const transport = createFileDownloadTransport(target, fetcher, session, stopping)
    const stopByte = Math.min(end * FILE_CHUNK_BYTES, size)
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, buffered: Uint8Array = new Uint8Array(), next = -1, interrupted = false
    const reset = async () => { transport.cancel(reader); reader = undefined; buffered = new Uint8Array() }
    const open = (offset: number) => transport.open({ headers: stopByte !== size ? { Range: `bytes=${offset}-${stopByte - 1}` } : offset ? { Range: `bytes=${offset}-` } : {} })
    const hasExpectedRange = (response: Response, offset: number): response is Response & { body: NonNullable<Response['body']> } => {
      const ranged = offset || stopByte !== size
      return response.status === (ranged ? 206 : 200) && !!response.body
        && (!ranged || response.headers.get('content-range') === `bytes ${offset}-${stopByte - 1}/${size}`)
    }
    const chunk = async (index: number): Promise<Uint8Array> => {
      stopping.throwIfAborted()
      const offset = index * FILE_CHUNK_BYTES, bytes = new Uint8Array(length(index))
      const hit = await cache.get(key, index)
      if (hit && hit.length !== bytes.length) throw new Error('Invalid cached file chunk')
      if (hit && (!reader || index < next)) { done(index); return hit }
      try {
        if (!lease) await (leasing ??= sign().then(apply).finally(() => { leasing = undefined }))
      } catch (error) { interrupted = isTransientFileReadError(error); throw error }
      return retryFileDownload(target, async () => {
        try {
          if (!reader) {
            const used = lease
            let response = await open(offset)
            const expires = Date.parse(used!.expires_at ?? '')
            // A valid capability's 403 is a refusal. Only an actually expired lease may be renewed, once per read; a lane
            // whose lease another lane already renewed reopens with the new one.
            if (shouldRenewLease(response, used, expires)) renewal = sign(true, origin).then(apply)
            if (response.status === 403 && renewal) {
              void response.body?.cancel().catch(() => undefined)
              await renewal
              if (lease !== used) response = await open(offset)
            }
            if (!hasExpectedRange(response, offset)) {
              void response.body?.cancel().catch(() => undefined)
              return transport.refuse(Object.assign(new Error(`Invalid file range response (HTTP ${response.status})`), { status: response.status }))
            }
            reader = response.body.getReader(); next = index
          }
          if (index !== next) throw new Error('File transfer must continue from its cached prefix')
          for (let filled = 0; filled < bytes.length;) {
            if (!buffered.length) {
              const received = await transport.read(reader)
              if (received.done) throw new Error('Truncated file response')
              buffered = received.value
            }
            const take = Math.min(buffered.length, bytes.length - filled)
            bytes.set(buffered.subarray(0, take), filled); buffered = buffered.subarray(take); filled += take
          }
          if (offset + bytes.length === stopByte && (buffered.length || !(await transport.read(reader)).done)) throw new Error('File response has extra bytes')
          await cache.put(key, index, bytes); next++; interrupted = false
          done(index)
          return bytes
        } catch (error) { if (!stop.signal.aborted) interrupted = isTransientFileReadError(error); throw error }
      }, stopping, async () => {
        await reset()
        if (!origin && lease?.origin_available === true) await (switching ??= sign(false, true).then(apply))
      })
    }
    return { first, end, chunk, reset, interrupted: () => interrupted }
  }
  const all = Array.from({ length: width }, (_, k) => lane(Math.floor(k * count / width), Math.floor((k + 1) * count / width)))
  // Every lane but the first runs ahead on its own; the reader waits for its chunks in order.
  let ahead: Map<number, Promise<unknown>> | undefined
  const running: Promise<unknown>[] = []
  const start = () => {
    if (ahead) return ahead
    ahead = new Map()
    for (const runner of all.slice(1)) {
      let chain: Promise<unknown> = Promise.resolve()
      for (let index = runner.first; index < runner.end; index++) {
        chain = chain.then(() => runner.chunk(index).then(() => undefined))
        ahead.set(index, chain)
      }
      running.push(chain.catch((error: unknown) => { if (failure === undefined && !stop.signal.aborted) { failure = error; failed?.(error) } }))
    }
    return ahead
  }
  const chunk = async (index: number): Promise<Uint8Array> => {
    signal?.throwIfAborted()
    if (last?.index === index) return last.bytes
    const runner = all.find(candidate => index < candidate.end)!
    const pending = start().get(index)
    const bytes = await Promise.race([failing, pending ? pending.then(async () => {
      const hit = await cache.get(key, index)
      if (!hit || hit.length !== length(index)) throw new Error('Invalid cached file chunk')
      return hit
    }) : runner.chunk(index)])
    last = { index, bytes }
    return bytes
  }
  return { size, interrupted: () => all.some(runner => runner.interrupted()), async dispose() {
    // Lanes still reading ahead stop before the caller keeps or clears their chunks.
    stop.abort(); await Promise.all([...all.map(runner => runner.reset()), ...running])
  }, async read(offset: number, length: number) {
    requireFileRange(size, offset, length)
    if (!size) await chunk(0)
    const bytes = new Uint8Array(length)
    for (let filled = 0; filled < length;) {
      const at = offset + filled, part = await chunk(Math.floor(at / FILE_CHUNK_BYTES)), within = at % FILE_CHUNK_BYTES
      const take = Math.min(length - filled, part.length - within)
      bytes.set(part.subarray(within, within + take), filled); filled += take
    }
    return bytes
  } }
}

type CloudFileDependencies = {
  endpoint(context: FileContext): Promise<AttachmentsEndpoint>
  sink(size: number, context: FileContext): Promise<FileSink>
  cache: FileChunkCache; fetch?: typeof globalThis.fetch
  downloadSession?: FileDownloadSession
  metadata?(context: FileContext): Promise<unknown>
  imageCache?: Pick<Cache, 'match' | 'put'>
}

function createCloudFileTransport(deps: CloudFileDependencies) {
  const session = deps.downloadSession ?? fileDownloadSession
  const request = async (context: FileContext, route: string, body: Record<string, unknown>) => {
    context.signal?.throwIfAborted()
    const endpoint = await deps.endpoint(context)
    context.signal?.throwIfAborted()
    return attachmentRequest(endpoint, route, body, context.signal)
  }
  const download = async (context: FileContext, body: Record<string, unknown>, prefer: boolean) => {
    context.signal?.throwIfAborted()
    const endpoint = await deps.endpoint(context)
    context.signal?.throwIfAborted()
    const direct = body.origin === true || prefer !== false && session.prefersOrigin(endpoint.supabaseUrl)
    const lease = await attachmentRequest(endpoint, 'file-download', { ...body, ...(direct ? { origin: true } : {}) }, context.signal) as Download
    return { lease, direct, scope: endpoint.supabaseUrl }
  }
  const advertised = (signed: SignedDownload & { scope: string }) => {
    if (!signed.direct && signed.lease.origin_available === true) {
      session.advertise(signed.scope, signed.lease.url)
    }
  }
  const objectTransport = async (context: FileContext) => {
    context.signal?.throwIfAborted()
    const fetcher = deps.fetch ?? (await deps.endpoint(context)).fetch ?? egress.fetch
    context.signal?.throwIfAborted()
    return fetcher
  }
  const metadata = deps.metadata ?? ((context: FileContext) => request(context, 'file-resolve', { ref: context.ref, as: context.actor.actorId }))
  return { session, request, download, advertised, objectTransport, metadata }
}

type CloudFileTransport = ReturnType<typeof createCloudFileTransport>

type FileReadRequest = {
  context: FileContext
  revision: FileRevision
  ref: FileContext['ref']
}

type FileReadLease = {
  lease?: Download
  direct: boolean
}

function validateDownloadLease(row: Download, revision: FileRevision) {
  if (missingObject(row)) throw new MissingFileObjectError()
  // A file kept on a device has no object to sign until its device uploads it.
  if (row.status === 'pending' && row.source === 'local') throw new FileNotUploadedError()
  if (row.status !== 'ready' || typeof row.url !== 'string' || row.size_bytes !== revision.size_bytes || row.sha256 !== revision.sha256 || !sameLegacyObject(revision, row) ||
    row.origin_available !== undefined && typeof row.origin_available !== 'boolean') throw new Error('File download commitment changed')
}

function createFileReadSigner(transport: CloudFileTransport, { context, ref, revision }: FileReadRequest, authorization: FileReadLease, accept: (lease: Download) => void) {
  return async (renew = false, origin = false): Promise<SignedDownload> => {
    const signed = await transport.download(context, { ref, as: context.actor.actorId,
      request_id: origin && !renew && authorization.lease ? authorization.lease.download_id : crypto.randomUUID(), ...(origin ? { origin: true } : {}) },
    !revision.legacy_object)
    accept(signed.lease)
    transport.advertised(signed)
    authorization.direct = signed.direct
    return { lease: signed.lease, direct: authorization.direct }
  }
}

function openFileReadSource(deps: CloudFileDependencies, transport: CloudFileTransport, { context, revision }: FileReadRequest, key: string, authorization: FileReadLease, sign: ReturnType<typeof createFileReadSigner>) {
  // An unhashed historical object keeps no chunks, so it has nowhere to put bytes read ahead: one lane.
  return remoteSource(
    revision.size_bytes,
    key,
    revision.legacy_object ? uncached : deps.cache,
    async (renew, origin) => renew || origin ? sign(renew, origin) : authorization.lease ? { lease: authorization.lease, direct: authorization.direct } : sign(),
    () => transport.objectTransport(context),
    transport.session,
    context.signal,
    context.progress,
    revision.legacy_object ? 1 : DOWNLOAD_LANES,
  )
}

function writeBeforePublication(sink: FileSink, revision: FileRevision, destination?: FileSink): FileSink {
  // Downloads publish only after the final authorization read; private snapshot readers retain their existing sink.
  return destination ? {
    ...sink,
    commit: async (): Promise<FileBytes> => ({
      size: revision.size_bytes,
      read: async () => { throw new Error('Download is not committed') },
      dispose: async () => {},
    }),
  } : sink
}

function adoptStagedRead(staging: FileChunkCache, key: string, { context, revision }: FileReadRequest, sink: FileSink, writing: FileSink, openSource: () => ReturnType<typeof remoteSource>): FileSink | undefined {
  // @@@adopt-staged-file - chunks kept in one file (`FileChunkCache.take`) are the content itself: once the
  // reader has checked them in order, the sink makes that file its own, and nothing is written a second time.
  const chunks = Math.max(1, Math.ceil(revision.size_bytes / FILE_CHUNK_BYTES))
  return !revision.legacy_object && staging.take && sink.adopt ? {
    write: async () => {}, abort: () => writing.abort(),
    async commit() {
      const staged = await staging.take!(key, chunks)
      const adopted = staged !== null && await sink.adopt!(staged).then(() => true, (error: { readonly code?: unknown } | null | undefined) => { if (error?.code !== 'ENOENT') throw error; return false })
      if (adopted) return writing.commit()
      // Another read of this same file ended first and took or cleared the chunks: read once more, into the sink.
      const again = openSource()
      try { return await copyVerifiedFile(revision, again, writing, context.signal) } finally { await again.dispose() }
    },
  } : undefined
}

function validateFinalRevision(revision: FileRevision, current: Download) {
  if (missingObject(current)) throw new MissingFileObjectError()
  if (current.status !== 'ready') throw new FileReadRevokedError(current.status === 'gone' || current.status === 'expired' ? current.status : 'access')
  if (current.sha256 !== revision.sha256 || current.size_bytes !== revision.size_bytes || !sameLegacyObject(revision, current)) throw new FileReadRevokedError('revision')
}

/** The read is checked against the server once its bytes are in: the file still stands, as the bytes read. */
async function acknowledgeRead(transport: CloudFileTransport, { context, ref, revision }: FileReadRequest) {
  validateFinalRevision(revision, await transport.metadata({ ...context, ref }) as Download)
}

function displayFileRead(file: FileBytes, acknowledged: Promise<void>): FileBytes {
  acknowledged.catch(() => undefined)
  return { ...file, acknowledged }
}

function fileReadCacheKey({ context, revision }: FileReadRequest) {
  return cacheKey(context, revision.sha256 ?? crypto.randomUUID())
}

function releaseFileReadCache(deps: CloudFileDependencies, source: ReturnType<typeof remoteSource>, context: FileContext, key: string) {
  // The sink holds the bytes once read. Only an interrupted or abandoned read keeps its chunks, to resume from them.
  if (!source.interrupted() && !context.signal?.aborted) return deps.cache.clear(key)
  return deps.cache.rest?.(key)
}

const textBytes = (bytes: Uint8Array): FileBytes => ({ size: bytes.byteLength, read: async (offset, length) => bytes.slice(offset, offset + length), dispose: async () => {} })

/**
 * A text document holds no object: file-download answers its text as it is now, inline (no link, nothing signed). Its
 * UTF-8 bytes are the file's bytes, checked against the sha the reader resolved and written to the reader's sink as any
 * download's are, so they are kept and found by that sha like any bytes. Text that moved on since is the file moving on.
 */
async function readLiveDocument(deps: CloudFileDependencies, transport: CloudFileTransport, revision: FileRevision, context: FileContext, destination?: FileSink): Promise<FileBytes> {
  const now = await transport.request(context, 'file-download', { ref: context.ref, as: context.actor.actorId, request_id: crypto.randomUUID() }) as Download & { text?: unknown }
  validateFinalRevision(revision, now)
  if (now.source !== 'live-document' || typeof now.text !== 'string') throw new Error('File download commitment changed')
  const bytes = new TextEncoder().encode(now.text)
  return copyVerifiedFile(revision, textBytes(bytes), destination ?? await deps.sink(bytes.byteLength, context), context.signal)
}

async function readCloudFile(deps: CloudFileDependencies, transport: CloudFileTransport, revision: FileRevision, context: FileContext, destination?: FileSink): Promise<FileBytes> {
  if (revision.source === 'live-document') return readLiveDocument(deps, transport, revision, context, destination)
  const input = { context, revision, ref: context.ref }
  const authorization: FileReadLease = { direct: false }
  const accept = (row: Download) => {
    validateDownloadLease(row, revision)
    authorization.lease = row
  }
  const sign = createFileReadSigner(transport, input, authorization, accept)
  const key = fileReadCacheKey(input)
  const openSource = () => openFileReadSource(deps, transport, input, key, authorization, sign)
  const source = openSource()
  // @@@save-through-cache - a save to disk reads through the same chunk cache as a read for display, so a read that dies
  // halfway (the process stops, the retry window runs out) resumes from the chunks it has; once it ends they are dropped.
  let sink: FileSink | undefined
  try {
    sink = destination ?? await deps.sink(revision.size_bytes, context)
    if (!revision.size_bytes) await source.read(0, 0)
    const writing = writeBeforePublication(sink, revision, destination)
    const adopting = adoptStagedRead(deps.cache, key, input, sink, writing, openSource)
    const file = await copyVerifiedFile(revision, source, adopting ?? writing, context.signal)
    // Display can return an acknowledgement in flight; a saved copy is published only after it succeeds.
    const acknowledged = acknowledgeRead(transport, input)
    if (!destination) return displayFileRead(file, acknowledged)
    await acknowledged
    context.signal?.throwIfAborted()
    return await sink.commit()
  } catch (error) {
    await sink?.abort()
    throw error
  } finally {
    await source.dispose()
    await releaseFileReadCache(deps, source, context, key)
  }
}

async function readCloudImagePreview(deps: CloudFileDependencies, transport: CloudFileTransport, preview: FilePreview, ref: FileContext['ref'], context: FileContext) {
  const key = filePreviewCacheKey(context, preview.sha256)
  const hit = await deps.imageCache?.match(key)
  if (hit) return hit.blob()
  let lease: Download | undefined
  const sign = async (renew = false, origin = false): Promise<SignedDownload> => {
    const signed = await transport.download(context, { ref, as: context.actor.actorId, preview: true,
      request_id: origin && !renew && lease ? lease.download_id : crypto.randomUUID(), ...(origin ? { origin: true } : {}) }, true)
    if (signed.lease.status !== 'ready' || signed.lease.sha256 !== preview.sha256) throw new Error('File preview changed')
    transport.advertised(signed); lease = signed.lease
    return { lease, direct: signed.direct }
  }
  const source = remoteSource(preview.size_bytes, key, uncached, sign, () => transport.objectTransport(context), transport.session, context.signal)
  try {
    // Read in chunks like every reader: a preview may be larger than one chunk (a 560 px PNG of a photo is ~1 MB).
    const blob = await snapshotBlob(source, preview.content_type)
    if (hex(sha256(new Uint8Array(await blob.arrayBuffer()))) !== preview.sha256) throw new Error('File preview bytes changed')
    await deps.imageCache?.put(key, new Response(blob)); return blob
  } finally { await source.dispose() }
}

function videoPreviewLease(transport: CloudFileTransport, revision: FileRevision, signed: SignedDownload & { scope: string }) {
  const lease = signed.lease
  if (missingObject(lease)) throw new MissingFileObjectError()
  if (lease.status !== 'ready' || lease.sha256 !== revision.sha256 || lease.size_bytes !== revision.size_bytes || !sameLegacyObject(revision, lease)) throw new Error('File preview commitment changed')
  transport.advertised(signed)
  const expiresAt = Date.parse(lease.expires_at ?? '')
  if (typeof lease.url !== 'string' || !lease.url || !Number.isFinite(expiresAt) || expiresAt <= serverNow()) throw new Error('Invalid video preview lease')
  return { url: lease.url, expiresAt } // Every renewal goes through the same ACL and quota signer.
}

async function readCloudMediaPreview(deps: CloudFileDependencies, transport: CloudFileTransport, revision: FileRevision, context: FileContext, full: () => Promise<FileBytes>) {
  const video = revision.content_type.startsWith('video/')
  if (!video && !revision.content_type.startsWith('image/')) throw new Error('File has no media preview')
  if (video && revision.source === 'managed-object') {
    const signed = await transport.download(context, { ref: context.ref, as: context.actor.actorId, request_id: crypto.randomUUID() }, !revision.legacy_object)
    return videoPreviewLease(transport, revision, signed)
  }
  // A video kept on a machine has no preview of its own: it is read whole, like the file it is.
  if (video) throw new Error('Local media preview is unavailable')
  // An image shows the preview its sender uploaded with it; without one, the original, read like any file.
  if (!revision.preview) return snapshotBlob(await full(), revision.content_type)
  return readCloudImagePreview(deps, transport, revision.preview, context.ref, context)
}

/**
 * Ask the device that keeps a file to upload it (`chat.file_upload_request`): the server tells that device on its channel
 * (`files.upload`), or answers that it is offline. A file no longer kept on a device is answered as the resolver answers
 * it. A file larger than an upload carries is refused (`file_transfer_too_large`).
 */
export async function requestFileUpload(endpoint: AttachmentsEndpoint, context: FileContext): Promise<FileUploadRequest> {
  const answer = await postgrest(endpoint, 'chat', context.signal).rpc('file_upload_request', { p_ref: context.ref, p_as: context.actor.actorId }) as { status?: unknown; host_label?: string | null }
  if (answer?.status === 'requested') return { status: 'requested' }
  if (answer?.status === 'offline') return { status: 'offline', host_label: answer.host_label ?? null }
  return { status: 'answered', file: parseFileMetadata(answer, context.ref) }
}

/**
 * One database function, called as the endpoint's reader, in `schema`. A refusal throws with the database's message and
 * its code: the HINT the function raised it with (`file_transfer_too_large`), else PostgREST's.
 */
function postgrest(endpoint: AttachmentsEndpoint, schema: string, signal?: AbortSignal) {
  return {
    async rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
      const token = endpoint.getAccessToken ? await endpoint.getAccessToken() : endpoint.token
      const response = await (endpoint.fetch ?? egress.fetch)(`${endpoint.supabaseUrl.replace(/\/+$/, '')}/rest/v1/rpc/${name}`, {
        method: 'POST', signal, body: JSON.stringify(args),
        headers: { apikey: endpoint.anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Profile': schema, 'Accept-Profile': schema },
      })
      const body = await response.json().catch(() => null) as { message?: string; code?: string; hint?: string | null } | null
      const code = body?.hint || body?.code
      if (!response.ok) throw Object.assign(new Error(body?.message ?? `${name} failed: HTTP ${response.status}`), { status: response.status, ...(code ? { code } : {}) })
      return body
    },
  }
}

export function cloudFileProviders(deps: CloudFileDependencies): Pick<FileProviders, 'metadata' | 'managed' | 'requestUpload' | 'preview' | 'expiredPreview' | 'download'> {
  const transport = createCloudFileTransport(deps)
  const { metadata } = transport
  return {
    download: (revision, context, sink) => readCloudFile(deps, transport, revision, context, sink),
    async metadata(context): Promise<FileMetadata> {
      context.signal?.throwIfAborted()
      const result = await metadata(context)
      context.signal?.throwIfAborted()
      return parseFileMetadata(result, context.ref)
    },
    managed: (revision, context) => readCloudFile(deps, transport, revision, context),
    requestUpload: async context => {
      context.signal?.throwIfAborted()
      return requestFileUpload(await deps.endpoint(context), context)
    },
    preview: (revision, context, full) => readCloudMediaPreview(deps, transport, revision, context, full),
    expiredPreview: (preview, context) => readCloudImagePreview(deps, transport, preview, context.ref, context),
  }
}
