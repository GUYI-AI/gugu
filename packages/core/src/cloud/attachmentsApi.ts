// The attachments function (gugu-backend supabase/functions/attachments), one client for every host: the renderer, main,
// the agent inbox and the session MCP server all call these (#7290 gugu-3; 统筹 10-17: one copy, in core). Where the
// server is and whose token comes in, every time: the MCP server has its own (its context), the others read this
// build's config (`configuredEndpoint`).
//   upload → the bytes go straight to OSS (a signed form), then
//   commit → sent as a chat message (the file lands in the chat's 「附件」), or
//   place  → only put in the chat's folder (a new file, or new content for one) — no message;
//   forward → a new-kind attachment message forwarded (the server makes the target's item);
//   urls   → signed links for items or whisper messages.
import { EgressError, egress } from '../shared/egress'
import { FileDownloadFailure, isDownloadConnectionError, isTransientFileReadError, retryableStatus, retryFileDownload } from './fileDownloadRetry'
import { resourceLimitMessage } from './resourceLimit'
import { TRANSFER_NOT_CONFIGURED } from './transferBudget'
import { AttachmentDeadlineError, runAttachmentStage, waitForAttachmentRetry } from './attachmentDeadline'
import { serverNow } from '../shared/serverClock'
import type { FileKeep } from '../shared/fileStorage'
import { getSupabaseAnonKey, getSupabaseUrl } from './config'
import { blobSha256, fileSha256 } from '../shared/fileDigest'
import { resolveAttachmentMimeType } from '../shared/imageMime.mjs'

type AttachmentByteProgress = { loaded: number; total?: number }
export type AttachmentUploadTransport = (url: string, init: {
  method: 'POST' | 'PUT'; body: Blob | FormData; headers?: Record<string, string>; signal?: AbortSignal
}, onProgress?: (progress: AttachmentByteProgress) => void) => Promise<{ status: number; said?: string }>

export interface AttachmentsEndpoint {
  supabaseUrl: string
  anonKey: string
  token: string
  /** An account host rechecks its account and current credentials for every service request. */
  getAccessToken?(): Promise<string>
  fetch?: typeof globalThis.fetch
  upload?: AttachmentUploadTransport
  /**
   * This host can send a server-signed PUT straight to the object store, so it asks for multipart uploads. A main process
   * or the phone host can; a page cannot (the bucket's CORS does not allow signed PUTs from the app origin), so
   * `configuredEndpoint` leaves it unset and its uploads stay one form request.
   */
  signedParts?: boolean
  /** The owning outbox, not the object transport, budgets whole-file retries. */
  singleFormAttempt?: boolean
}

/** This build's server (config), with `token`. */
export function configuredEndpoint(token: string): AttachmentsEndpoint {
  return { supabaseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(), token }
}

/**
 * Every host process (desktop main, its file host, the headless server, the MCP host) uploads through this one endpoint:
 * the same signed-parts capability and the same streamed transport, so a proxy, a stall and progress read the same.
 */
export async function accountAttachmentsEndpoint(context: { supabaseUrl: string; anonKey: string; getAccessToken(): Promise<string> }, fetchImpl: typeof globalThis.fetch = egress.fetch): Promise<AttachmentsEndpoint> {
  return { supabaseUrl: context.supabaseUrl, anonKey: context.anonKey, token: await context.getAccessToken(),
    fetch: fetchImpl, signedParts: true, upload: streamedAttachmentUpload }
}

/**
 * A host's upload: the runtime's Request serializes the body (a form keeps its boundary), its length is sent, and the
 * bytes go as a stream the HTTP client pulls, so progress counts what was sent. The response header deadline is the
 * attachment stage's.
 */
const streamedAttachmentUpload: AttachmentUploadTransport = async (url, init, onProgress) => {
  const { method, signal } = init
  signal?.throwIfAborted()
  const request = new Request(url, init)
  const blob = init.body instanceof Blob ? init.body : await request.blob()
  request.headers.set('content-length', String(blob.size))
  let loaded = 0
  // With no prefetch, a pull means the HTTP client is ready for another chunk.
  const body = new ReadableStream({
    async pull(controller) {
      if (loaded === blob.size) return controller.close()
      signal?.throwIfAborted()
      const chunk = new Uint8Array(await blob.slice(loaded, loaded + 64 * 1024).arrayBuffer())
      signal?.throwIfAborted()
      controller.enqueue(chunk)
      loaded += chunk.byteLength
      onProgress?.({ loaded, total: blob.size })
    },
  }, { highWaterMark: 0 })
  const response = await egress.fetch(url, { method, body, headers: request.headers, signal, duplex: 'half', timeoutMs: 0 } as RequestInit & { timeoutMs: number })
  return { status: response.status, said: response.ok ? (await response.body?.cancel(), undefined) : await storeAnswer(url, response) }
}

/** What a store said when it refused: its host and the start of its answer (an XML or JSON error code), for the log. */
async function storeAnswer(url: string, response: Response): Promise<string> {
  const text = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)
  return `${new URL(url).host}: ${text}`
}

/** A refusal from the function, with its code (upload_used, version_conflict, too_large, denied, …) — said, never swallowed. */
export class AttachmentsError extends Error {
  /**
   * `details`: on recipient_not_member, the refused ids, comma-separated in to_user_ids order (gugu-supabase#242); on
   * upload_needed, the file kept on a device that its device uploads before it is copied (gugu-dev#2137).
   */
  /** `retryAfter`: only on upload_in_progress — when the other permit writing these bytes ends (server clock, ms). */
  /** `currentUpdatedAt`: only on version_conflict — the file's updated_at now, an opaque stamp (gugu-dev#1865). */
  /** `limitBytes`: only on a server's too_large — the size limit it hit, as the server names it (`limit_bytes`). */
  constructor(readonly route: string, readonly status: number, readonly code: string, readonly reason: string, readonly details?: string, readonly retryAfter?: number,
    readonly currentUpdatedAt?: string, readonly limitBytes?: number) {
    super(resourceLimitMessage(reason) ?? `attachments/${route}: ${reason}`)
    // not_configured also covers storage failures; only the database's missing-row hint means transfer is not set up.
    if (status === 503 && code === 'not_configured' && details === TRANSFER_NOT_CONFIGURED) {
      this.code = TRANSFER_NOT_CONFIGURED
    }
  }
}

/**
 * @@@answer-deadline - how long one ask of the function may take, its answer's body included: a body that never ends is a
 * timeout like headers that never come (egress bounds only those), asked again where the route is (`retryFileDownload`).
 * An upload's own stages bound it instead (`runAttachmentStage`).
 */
const ANSWER_DEADLINE_MS = 30_000
/**
 * `retrying`: a file read's request is asked again (the line or a busy server failed it): its reader says it waits.
 * `once`: a file read asked one time only, with its own deadline (`deadlineMs`), for a reader that cannot say it waits.
 */
async function call(endpoint: AttachmentsEndpoint, route: string, body: Record<string, unknown>, signal?: AbortSignal, retrying?: () => void,
  once?: { deadlineMs: number }): Promise<unknown> {
  signal?.throwIfAborted()
  const url = `${endpoint.supabaseUrl.replace(/\/+$/, '')}/functions/v1/attachments/${route}`
  const ask = async (signal?: AbortSignal) => {
    const response = await (endpoint.fetch ?? egress.fetch)(url, {
      method: 'POST',
      headers: { apikey: endpoint.anonKey, Authorization: `Bearer ${endpoint.getAccessToken ? await endpoint.getAccessToken() : endpoint.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
      timeoutMs: 0,
    })
    const text = await response.text()
    let json: unknown = null
    try { json = JSON.parse(text) } catch { /* not json: said below as it is */ }
    if (!response.ok) {
      const said = (json ?? {}) as { error?: unknown; message?: unknown; details?: unknown; retry_after?: unknown; current_updated_at?: unknown; limit_bytes?: unknown }
      const retryAfter = typeof said.retry_after === 'string' ? Date.parse(said.retry_after) : NaN
      throw new AttachmentsError(route, response.status, typeof said.error === 'string' ? said.error : 'failed',
        typeof said.message === 'string' ? said.message : `HTTP ${response.status} ${text.slice(0, 200)}`,
        typeof said.details === 'string' ? said.details : undefined, Number.isFinite(retryAfter) ? retryAfter : undefined,
        typeof said.current_updated_at === 'string' ? said.current_updated_at : undefined,
        Number.isSafeInteger(said.limit_bytes) && (said.limit_bytes as number) > 0 ? said.limit_bytes as number : undefined)
    }
    return json
  }
  const request = () => route.startsWith('upload-') ? ask(signal)
    : runAttachmentStage(route, ask, signal, { timeoutMs: once?.deadlineMs ?? ANSWER_DEADLINE_MS, timeoutError: () => new EgressError('timeout', new URL(url).host) })
  return (route === 'file-download' || route === 'file-resolve') && !once
    ? retryFileDownload(() => ({ stage: route === 'file-download' ? 'signature' : 'metadata', url }), request, signal, retrying && (async () => retrying()))
    : request()
}

/**
 * @@@upload-type - the one place an upload's declared type is decided: what the caller declared, unless it says nothing
 * specific (empty or `application/octet-stream`), then what the file's name says (`resolveAttachmentMimeType`, the one
 * table). The server keeps a declared non-image type as the stored blob's, and a reader streams only a video/* blob: a
 * caller that declared bytes (a device uploading a file it keeps for a reader) stored every video as unplayable.
 */
function typedByName<F extends { name: string; contentType: string }>(file: F): F {
  return { ...file, contentType: resolveAttachmentMimeType(file.name, file.contentType) }
}
/**
 * A row that names a new file's bytes (`file_name`: a commit, a place, an owner's send): its `content_type` typed the same
 * way, declared or not (an omitted one is what the name says, ❌ left to the server, which stores octet-stream). A row
 * with no name (a replacement keeps its own) is as given.
 */
function typedRow<R>(row: R): R {
  const { file_name: name, content_type: declared } = row as { file_name?: unknown; content_type?: unknown }
  return typeof name === 'string' && name ? { ...row, content_type: resolveAttachmentMimeType(name, typeof declared === 'string' ? declared : undefined) } : row
}

/**
 * The server's scoped plan for one upload (its upload key), before any byte goes up. The file's sha256 is this uploader's
 * claim: the server names the object after it (`stored` when this account already keeps these bytes) and every reader
 * checks the bytes against it.
 */
async function planAttachmentUpload(endpoint: AttachmentsEndpoint, file: { size: number; contentType: string; sha256: string },
  scope: { chat_id: string | null; as: string; request_id?: string }, signal?: AbortSignal): Promise<AttachmentUploadPlan & { staging_key: string }> {
  if (!/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error('Invalid upload SHA-256')
  return await call(endpoint, 'upload', {
    size_bytes: file.size, sha256: file.sha256, content_type: file.contentType, as: scope.as, chat_id: scope.chat_id, request_id: scope.request_id ?? crypto.randomUUID(),
    // A host that can send signed part PUTs asks for parts; the server gives them for a file over one part.
    ...(endpoint.signedParts ? { parts: true } : {}),
  }, signal) as AttachmentUploadPlan & { staging_key: string }
}

type UploadOptions = { onPlan?: (plan: AttachmentUploadPlan) => void; retry?: boolean; onProgress?: (progress: AttachmentByteProgress) => void; signal?: AbortSignal }

/**
 * Every non-declared upload: the file's sha256 first, then the server-issued scoped plan, then `use` with its upload key
 * (commit, place, session-commit). An endpoint with `signedParts` asks for a multipart upload, which the server gives
 * when its store signs parts and the file is more than one part; the same `request_id` then resumes it, sending only the
 * parts not yet stored. `use` looks at the object itself: `upload_missing` (the bytes are not there) sends them again
 * under the same permit, while `upload_changed` (not the declared size) and `expired` (the permit closed) ask for the
 * next permit, derived from the closed one's ID. Each happens at most once. An image offers its preview
 * (offerImagePreviewOf) under the sha already computed, beside its bytes and before `use`.
 */
export async function withUploadedAttachment<T>(
  endpoint: AttachmentsEndpoint,
  given: { bytes: Uint8Array | Blob; name: string; contentType: string; sha256?: string },
  scope: { chat_id: string | null; as: string; request_id?: string },
  use: (uploadKey: string) => Promise<T>,
  options?: UploadOptions,
): Promise<T> {
  const file = typedByName(given)
  previewDrawerFor(file.contentType)
  const sha256 = file.sha256 ?? await attachmentSha256(file.bytes)
  options?.signal?.throwIfAborted()
  offerImagePreviewOf(endpoint, file.bytes, file.contentType, sha256, scope.as, options?.signal)
  return uploadThen(endpoint, { ...file, sha256 }, scope, async uploadKey => {
    await previewOffered(sha256, options?.signal)
    return use(uploadKey)
  }, options)
}

/** withUploadedAttachment without the preview offer: an image's preview itself goes up through here. */
async function uploadThen<T>(endpoint: AttachmentsEndpoint, file: { bytes: Uint8Array | Blob; name: string; contentType: string; sha256: string },
  scope: { chat_id: string | null; as: string; request_id?: string }, use: (uploadKey: string) => Promise<T>, options?: UploadOptions): Promise<T> {
  const upload: DeclaredUploadState = { requestId: scope.request_id ?? crypto.randomUUID(), mayRollOver: !!scope.request_id }
  const retried = new Set<string>()
  // The last key the server gave: asking again under a live permit whose bytes are up says upload_used, and the server
  // (finish / place / commit) decides from the object, as for a store refusing to overwrite it.
  let given: AttachmentUploadPlan | undefined
  for (;;) {
    let plan: AttachmentUploadPlan | undefined
    try {
      plan = await storeManagedAttachment(endpoint, upload, file, scope, {
        signal: options?.signal, onProgress: options?.onProgress,
        onPlan: next => { given = next; options?.onPlan?.(next) },
        allowExisting: attempt => mayReuseUpload(attempt, retried, options, upload, scope),
        objectMissing: () => retried.has('upload_missing'),
      })
    } catch (error) {
      if (!ownsUsedUploadPermit(error, given, upload.requestId)) throw error
      plan = given
    }
    if (!plan?.staging_key) throw new AttachmentsError('upload', 502, 'invalid', 'upload plan has no staging key')
    try {
      return await retryWhileOtherUploads(() => use(plan!.staging_key!), options?.signal)
    } catch (error) {
      const code = objectRefusal(error)
      if (!code || retried.has(code) || endpoint.singleFormAttempt && plan.status !== 'stored' && !plan.parts) throw error
      retried.add(code)
      // A stored answer has no permit to send under: ask again, which uploads when the bytes are gone.
      if (code === 'upload_missing') { if (plan.status === 'stored') upload.plan = undefined; continue }
      if (upload.mayRollOver) await advanceUploadPermit(upload)
      else { upload.requestId = crypto.randomUUID(); upload.plan = undefined }
    }
  }
}

function mayReuseUpload(
  attempt: number, retried: ReadonlySet<string>, options: UploadOptions | undefined,
  upload: DeclaredUploadState, scope: { request_id?: string },
): boolean {
  return attempt > 1 || retried.size > 0 || options?.retry === true && upload.requestId === scope.request_id
}

function ownsUsedUploadPermit(
  error: unknown, given: AttachmentUploadPlan | undefined, requestId: string,
): given is AttachmentUploadPlan {
  const used = error instanceof AttachmentsError && error.route === 'upload' && error.status === 409 && error.code === 'upload_used'
  return Boolean(used && given?.staging_key && isDirectKey(given.staging_key) && given.staging_key.endsWith(`/${requestId}`))
}

/** `use` on a `stored` key whose bytes another permit is still writing waits for them (waitForOtherUpload). */
async function retryWhileOtherUploads<T>(use: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const otherUpload = { ms: 1_000 }
  for (;;) {
    try { return await use() } catch (error) { if (!await waitForOtherUpload(error, otherUpload, signal)) throw error }
  }
}

/** This process's image decoder: an image's preview (560 px wide at most); a format it cannot decode rejects, and is warned. */
/** `videos`: this process can also draw a video's frame. */
type ImagePreviewDrawer = { draw(original: Blob, contentType: string): Promise<Blob>; warn(error: unknown): void; videos?: true }
let previews: ImagePreviewDrawer | null = null
/**
 * Every image this process uploads or declares offers a preview drawn here, whichever entry sent it (composer, agent,
 * App). Each process that uploads registers one, by its runtime: a renderer its canvas, Electron main nativeImage, a
 * plain-Node process sharp (local/files/nodeImagePreview). Sending an image from a process that registered none throws
 * before any byte goes up.
 */
export function drawImagePreviews(drawer: ImagePreviewDrawer): void { previews = drawer }

function previewDrawerFor(contentType: string): ImagePreviewDrawer | null {
  if (contentType.startsWith('video/')) return previews?.videos ? previews : null
  if (!contentType.startsWith('image/')) return null
  if (!previews) throw new Error('This process uploads an image but registered no preview drawer (drawImagePreviews)')
  return previews
}

/**
 * An image's preview: a small image its sender uploads with no chat and offers for the original's bytes (`sha256`), so
 * any file of those bytes shows it. A failure is warned, never thrown.
 *
 * @@@preview-before-original - A reader who finds a file readable without its preview downloads the original, and keeps
 * showing that copy. So the original's bytes go up beside the preview, and the call that makes them readable (finish for a
 * declared upload, `use` for the others) first waits for the offer to settle (`previewOffered`), PREVIEW_WAIT_MS at most:
 * a preview that never does must not keep its original unreadable.
 */
const offeringPreviews = new Map<string, Promise<void>>()
const PREVIEW_WAIT_MS = 5_000
export async function previewOffered(sha256: string, signal?: AbortSignal): Promise<void> {
  const offer = offeringPreviews.get(sha256)
  if (offer) await Promise.race([offer, waitForAttachmentRetry(PREVIEW_WAIT_MS, signal)])
}
/** `cancel`: the sender's own cancel of the original, which stops its preview too. ❌ A deadline or stage signal: the
 *  preview goes up after that stage has ended. */
export function offerImagePreviewOf(endpoint: AttachmentsEndpoint, original: Uint8Array | Blob, contentType: string, sha256: string, as: string, cancel?: AbortSignal): void {
  const drawer = previewDrawerFor(contentType)
  if (!drawer) return
  const { draw, warn } = drawer
  const offer: Promise<void> = draw(original instanceof Blob ? original : new Blob([original as Uint8Array<ArrayBuffer>], { type: contentType }), contentType).then(async preview => {
    cancel?.throwIfAborted()
    await uploadThen(endpoint, { bytes: preview, name: 'preview', contentType: preview.type, sha256: await attachmentSha256(preview) }, { chat_id: null, as },
      staging_key => call(endpoint, 'file-preview', { staging_key, sha256 }, cancel), { signal: cancel })
  }).catch((error: unknown) => { if (!cancel?.aborted) warn(error) }).finally(() => { if (offeringPreviews.get(sha256) === offer) offeringPreviews.delete(sha256) })
  offeringPreviews.set(sha256, offer)
}

/** The same request id for the same content from the same sender to the same place, so a later call resumes the upload. */
export async function contentRequestId(...identity: string[]): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity.join('\n'))))
  const hex = Array.from(digest.subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
  // A version 8 (name-based, custom hash) UUID: the server only needs the UUID shape.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${(8 | parseInt(hex[16]!, 16) & 3).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

type SignedPart = { n: number; bytes: number; url: string; headers: Record<string, string> }
type PartAttempts = Map<number, { used: number; resigned: boolean }>
const PART_CONCURRENCY = 3
const MAX_STORAGE_ATTEMPTS = 3

function isTransientStorageError(error: unknown): boolean {
  if (error instanceof AttachmentsError) return retryableStatus(error.status, error.code)
  const chromium = error instanceof Error && /^net::ERR_(?:CONNECTION_(?:RESET|CLOSED|ABORTED|REFUSED|FAILED|TIMED_OUT)|EMPTY_RESPONSE|TIMED_OUT|INTERNET_DISCONNECTED|NETWORK_CHANGED|CONTENT_LENGTH_MISMATCH)$/.test(error.message)
  return error instanceof AttachmentDeadlineError || chromium || isDownloadConnectionError(error)
}

/** Retry interrupted transfers and busy services; ordinary authorization refusals stay terminal. */
export function retryableAttachmentError(error: unknown): boolean {
  return error instanceof TypeError || isTransientStorageError(error) || error instanceof FileDownloadFailure && isTransientFileReadError(error)
    // Another permit of this account still holds these bytes past the wait bound: a later attempt finds them or uploads.
    || error instanceof AttachmentsError && error.code === 'upload_in_progress'
}

async function retryUploadRequest<T extends { status: number }>(upload: () => Promise<T>, attempts: { used: number }, signal?: AbortSignal) {
  for (;;) {
    signal?.throwIfAborted()
    attempts.used++
    try {
      const response = await upload()
      if (attempts.used >= MAX_STORAGE_ATTEMPTS || !retryableStatus(response.status)) return response
    } catch (error) {
      signal?.throwIfAborted()
      if (attempts.used >= MAX_STORAGE_ATTEMPTS || !isTransientStorageError(error)) throw error
    }
    await waitForAttachmentRetry(500 * 2 ** (attempts.used - 1) * Math.random(), signal)
  }
}

/**
 * Sends the parts the server signs and joins them. State lives on the server: a part that is stored is never sent again,
 * including by a later call. A part whose signature expired (403) is signed again; its retry budget follows it across
 * signatures.
 *
 * @@@rolling-parts - PART_CONCURRENCY parts are always on the wire. Each `upload-parts` call reports the parts finished
 * since the last one and answers signatures for the lowest parts not stored (PARTS_PER_ANSWER = 6 on the server). With at
 * most 3 parts sending, an answer normally holds parts not yet started. It is asked again while fewer than PART_CONCURRENCY
 * signed parts wait, so the next part starts the moment one finishes. A batch never drains first. Three because raw
 * uploads to the store measured ~4 MB/s per connection: 3 connections reached ~11.7 MB/s, and 6 added nothing.
 */
async function uploadAttachmentParts(endpoint: AttachmentsEndpoint, key: string, plan: { part_bytes: number; count: number },
  file: { bytes: Uint8Array | Blob; name: string; contentType: string }, attempts: PartAttempts, onProgress?: (progress: AttachmentByteProgress) => void, signal?: AbortSignal) {
  const blob = file.bytes instanceof Blob ? file.bytes : new Blob([file.bytes as BlobPart], { type: file.contentType })
  for (let joins = 0; ; joins++) {
    await uploadPartRound(endpoint, key, plan, blob, attempts, onProgress, signal)
    try {
      await call(endpoint, 'upload-complete', { staging_key: key }, signal)
      return
    } catch (error) {
      // The server says which parts it has not recorded: send those, then join again.
      if (!(error instanceof AttachmentsError) || error.code !== 'upload_incomplete' || joins >= 2) throw error
    }
  }
}

type UploadPartRound = {
  done: Set<number>
  sending: Map<number, number>
  running: Set<Promise<void>>
  ready: SignedPart[]
  report: number[]
  signing?: Promise<void>
  failure?: unknown
  // The last answer signed nothing new, so asking again waits until a part finishes.
  fruitless: boolean
}

async function uploadPartRound(
  endpoint: AttachmentsEndpoint, key: string, plan: { part_bytes: number; count: number },
  blob: Blob, attempts: PartAttempts, onProgress?: (progress: AttachmentByteProgress) => void, signal?: AbortSignal,
): Promise<void> {
  const round: UploadPartRound = {
    done: new Set(), sending: new Map(), running: new Set(), ready: [], report: [], fruitless: false,
  }
  const { done, sending, running, ready } = round
  const partSize = (n: number) => n < plan.count ? plan.part_bytes : blob.size - (plan.count - 1) * plan.part_bytes
  const progress = () => onProgress?.({
    loaded: [...done].reduce((sum, n) => sum + partSize(n), 0) + [...sending.values()].reduce((a, b) => a + b, 0),
    total: blob.size,
  })
  for (;;) {
    if (!round.failure) while (running.size < PART_CONCURRENCY && ready.length) {
      startScheduledPart(endpoint, ready.shift()!, plan.part_bytes, blob, attempts, round, progress, signal)
    }
    if (shouldSignUploadParts(round, plan.count)) void signUploadPartRound(endpoint, key, round, signal)
    const pending = [...running, ...(round.signing ? [round.signing] : [])]
    if (!pending.length) break
    await Promise.race(pending)
  }
  if (round.failure) {
    // Report committed parts before giving up. Keep the original failure when the report also fails.
    if (round.report.length) await call(endpoint, 'upload-parts', { staging_key: key, done: round.report }, signal).catch(() => undefined)
    throw round.failure
  }
}

function shouldSignUploadParts(round: UploadPartRound, count: number): boolean {
  const { done, sending, running, ready, failure, fruitless, report } = round
  const unsigned = count - done.size - sending.size - ready.length
  const allSent = !unsigned && !ready.length && !running.size
  return Boolean(!failure && (unsigned > 0 && ready.length < PART_CONCURRENCY && (!fruitless || report.length) || allSent && report.length))
}

function signUploadPartRound(endpoint: AttachmentsEndpoint, key: string, round: UploadPartRound, signal?: AbortSignal): Promise<void> {
  return round.signing ??= (async () => {
    const told = round.report
    round.report = []
    try {
      const answer = await call(endpoint, 'upload-parts', { staging_key: key, done: told }, signal) as { done: number[]; todo: SignedPart[] }
      for (const n of answer.done) round.done.add(n)
      const fresh = answer.todo.filter(part => !round.done.has(part.n) && !round.sending.has(part.n) && !round.ready.some(held => held.n === part.n))
      round.ready.push(...fresh)
      round.fruitless = !fresh.length
    } catch (error) {
      round.report.unshift(...told)
      round.failure ??= error
    } finally {
      round.signing = undefined
    }
  })()
}

function startScheduledPart(
  endpoint: AttachmentsEndpoint, part: SignedPart, partBytes: number, blob: Blob, attempts: PartAttempts,
  round: UploadPartRound, progress: () => void, signal?: AbortSignal,
): void {
  const budget = attempts.get(part.n) ?? { used: 0, resigned: false }
  attempts.set(part.n, budget)
  round.sending.set(part.n, 0)
  const start = (part.n - 1) * partBytes
  const sent = putScheduledPart(endpoint, part, blob, start, budget, round, progress, signal)
    .catch(error => { round.failure ??= error })
    .finally(() => { round.sending.delete(part.n); round.running.delete(sent); progress() })
  round.running.add(sent)
}

async function putScheduledPart(
  endpoint: AttachmentsEndpoint, part: SignedPart, blob: Blob, start: number,
  budget: { used: number; resigned: boolean }, round: UploadPartRound, progress: () => void, signal?: AbortSignal,
): Promise<void> {
  if (budget.used >= MAX_STORAGE_ATTEMPTS) throw new AttachmentsError('upload', 409, 'upload_incomplete', `Storage retry limit reached for part ${part.n}`)
  const { status, said } = await retryUploadRequest(() => putPart(endpoint, part, blob.slice(start, start + part.bytes), loaded => {
    round.sending.set(part.n, loaded)
    progress()
  }, signal), budget, signal)
  if (status === 403) {
    // Not stored, not sending, not held: the next answer signs it again.
    if (budget.resigned || budget.used >= MAX_STORAGE_ATTEMPTS) throw new AttachmentsError('upload', 403, 'failed', `Storage refused a fresh part signature for part ${part.n}`)
    budget.resigned = true
    return
  }
  if (status !== 200) throw new AttachmentsError('upload', status, 'failed', `storing part ${part.n} of ${part.bytes} bytes failed: HTTP ${status}${said ? ` (${said})` : ''}`)
  round.done.add(part.n)
  round.report.push(part.n)
}

async function putPart(endpoint: AttachmentsEndpoint, part: SignedPart, body: Blob, onLoaded: (loaded: number) => void, signal?: AbortSignal) {
  // The runtime sets content-length from the body, which is exactly the signed length; a hand-set one is refused by fetch.
  const headers = Object.fromEntries(Object.entries(part.headers).filter(([name]) => name.toLowerCase() !== 'content-length'))
  const init = { method: 'PUT' as const, body, headers, signal }
  return sendAttachmentRequest(endpoint, part.url, init, part.bytes, progress => onLoaded(progress.loaded))
}

async function sendAttachmentRequest(endpoint: AttachmentsEndpoint, url: string, init: Parameters<AttachmentUploadTransport>[1],
  size: number, onProgress?: (progress: AttachmentByteProgress) => void): Promise<{ status: number; said?: string }> {
  const upload = endpoint.upload
  if (!upload) {
    const response = await (endpoint.fetch ?? egress.fetch)(url, init)
    return { status: response.status, said: response.ok ? (await response.body?.cancel(), undefined) : await storeAnswer(url, response) }
  }
  return runAttachmentStage('upload', (signal, _capDeadline, advance) => upload(url, { ...init, signal }, progress => {
    advance(progress.loaded, progress.total || size)
    onProgress?.(progress)
  }), init.signal, { timeoutMs: null, watchUpload: size > 0 || init.method === 'POST' })
}

export type AttachmentUploadPlan = { expires_at?: string; url: string; fields: Record<string, string>; max_bytes: number; method?: 'POST' | 'PUT'; headers?: Record<string, string>
  /** A multipart plan (no url or fields): its staging key and the parts the server asks for. */
  staging_key?: string; parts?: { part_bytes: number; count: number }
  /**
   * Only on a plan asked with the file's sha256. `stored`: this account already keeps these bytes; nothing goes up and
   * the key goes straight to finish / commit / place. `upload`: one upload straight to the final object.
   */
  status?: 'stored' | 'upload' }

/** A permit for the final object (asked with sha256), as opposed to a legacy staging copy. */
const isDirectKey = (key: string | undefined) => !!key?.startsWith('direct/')

// No limitBytes: a plan's max_bytes is the declared size (a direct permit) or a storage ceiling, not the product's limit.
function requireUploadSize(size: number, maximum: number, name = 'file'): void {
  if (size > maximum) throw new AttachmentsError('upload', 413, 'too_large', `${name} is ${size} bytes; a file is at most ${maximum}`)
}

/**
 * The size limit a too-large refusal hit, for people (`256 MB`, `1.5 GB`): the server's own number, never one the client
 * assumes. Rounded down to one decimal, so the limit is never said to be larger than it is.
 */
export function attachmentSizeLimit(error: unknown): string | null {
  if (!(error instanceof AttachmentsError) || error.limitBytes === undefined) return null
  return sizeLimitText(error.limitBytes)
}

export function sizeLimitText(bytes: number): string {
  const [unit, size] = bytes >= 1024 ** 3 ? ['GB', 1024 ** 3] : bytes >= 1024 ** 2 ? ['MB', 1024 ** 2] : ['KB', 1024]
  return `${Math.floor(bytes / size * 10) / 10} ${unit}`
}

/** One upload under a plan the server already gave; signing remains server-side. */
export async function uploadAttachmentPlan(endpoint: AttachmentsEndpoint, form: AttachmentUploadPlan, file: { bytes: Uint8Array | Blob; name: string; contentType: string }, allowExisting = false, onProgress?: (progress: AttachmentByteProgress) => void, signal?: AbortSignal): Promise<void> {
  await uploadWithPermit(endpoint, form, file, allowExisting, new Map(), onProgress, signal)
}

async function uploadWithPermit(endpoint: AttachmentsEndpoint, form: AttachmentUploadPlan, file: { bytes: Uint8Array | Blob; name: string; contentType: string },
  allowExisting: boolean, attempts: PartAttempts, onProgress?: (progress: AttachmentByteProgress) => void, signal?: AbortSignal): Promise<void> {
  const expired = () => new AttachmentsError('upload', 410, 'expired', 'Upload permit expired')
  if (form.expires_at && Date.parse(form.expires_at) <= serverNow()) throw expired()
  return runAttachmentStage('upload', async (planSignal, capDeadline) => {
    capDeadline(form.expires_at)
    await sendAttachmentPlan(endpoint, form, file, allowExisting, attempts, onProgress, planSignal)
  }, signal, { timeoutMs: null, timeoutError: expired })
}

async function sendAttachmentPlan(endpoint: AttachmentsEndpoint, form: AttachmentUploadPlan, file: { bytes: Uint8Array | Blob; name: string; contentType: string },
  allowExisting: boolean, partAttempts: PartAttempts, onProgress: ((progress: AttachmentByteProgress) => void) | undefined, signal: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const size = file.bytes instanceof Blob ? file.bytes.size : file.bytes.byteLength
  requireUploadSize(size, form.max_bytes, file.name)
  if (form.parts) {
    if (!form.staging_key) throw new AttachmentsError('upload', 502, 'invalid', 'a multipart upload plan without its staging key')
    return uploadAttachmentParts(endpoint, form.staging_key, form.parts, file, partAttempts, onProgress, signal)
  }
  const init = objectUploadRequest(form, file, signal)
  const attempts = { used: 0 }
  const post = () => sendAttachmentRequest(endpoint, form.url, init, size, onProgress)
  const posted = endpoint.singleFormAttempt ? await post() : await retryUploadRequest(post, attempts, signal)
  // The final object is never overwritten. Its store refusing (OSS 409, Supabase 409 or 400 "Duplicate") goes on to
  // finish, which looks at the object itself: there and the declared size → registered; gone → upload_missing; another
  // size → upload_changed. Once finish has said the object is missing, a refusal is the store's own: said with its status.
  const exists = isDirectKey(form.staging_key) ? allowExisting && (posted.status === 409 || posted.status === 400) : (allowExisting || attempts.used > 1) && posted.status === 409
  if (posted.status !== 200 && posted.status !== 204 && !exists) {
    throw new AttachmentsError('upload', posted.status, 'failed', `storing ${file.name} failed: HTTP ${posted.status}${posted.said ? ` (${posted.said})` : ''}`)
  }
}

function objectUploadRequest(
  form: AttachmentUploadPlan, file: { bytes: Uint8Array | Blob; name: string; contentType: string }, signal: AbortSignal,
): Parameters<AttachmentUploadTransport>[1] {
  const method = form.method ?? 'POST'
  if (method !== 'POST' && method !== 'PUT') throw new AttachmentsError('upload', 502, 'invalid', 'unsupported upload method')
  const blob = file.bytes instanceof Blob ? file.bytes : new Blob([file.bytes as BlobPart], { type: file.contentType })
  let body: Blob | FormData = blob
  if (method === 'POST') {
    body = new FormData()
    for (const [key, value] of Object.entries(form.fields)) body.append(key, value)
    body.append('file', blob, file.name)
  }
  return { method, body, headers: method === 'PUT' ? { 'content-type': file.contentType, ...form.headers } : form.headers, signal }
}

/** The SHA-256 (hex) an upload claims for its file, read in chunks (natively where the host has node:crypto). */
export async function attachmentSha256(bytes: Uint8Array | Blob): Promise<string> {
  if (!(bytes instanceof Uint8Array)) return blobSha256(bytes)
  const hash = fileSha256.create()
  try {
    hash.update(bytes)
    return Array.from(hash.digest(), byte => byte.toString(16).padStart(2, '0')).join('')
  } finally { hash.destroy() }
}

/**
 * Every send of a new file, a person's or an agent's (owner 11-15): the file's index (sha256, size) and its upload plan,
 * for the message's commit. The message is complete with them; its bytes follow it (`finishDeclaredAttachment`).
 */
export type DeclaredAttachment = { staging_key: string; sha256: string; size_bytes: number; plan?: AttachmentUploadPlan }
export async function declareAttachment(endpoint: AttachmentsEndpoint, given: { bytes: Uint8Array | Blob; name: string; contentType: string; sha256?: string },
  scope: { chat_id: string | null; as: string; request_id?: string }, signal?: AbortSignal): Promise<DeclaredAttachment> {
  const file = typedByName(given)
  previewDrawerFor(file.contentType)
  const size = file.bytes instanceof Uint8Array ? file.bytes.byteLength : file.bytes.size
  const upload = { requestId: scope.request_id ?? crypto.randomUUID(), mayRollOver: !!scope.request_id }
  // A host that already hashed these bytes (to keep them locally under their sha) passes it: one hash per send.
  const sha256 = file.sha256 ?? await attachmentSha256(file.bytes)
  const plan = await readManagedUploadPlan(endpoint, { size, contentType: file.contentType, sha256 }, scope, upload, signal)
  if (plan.status !== 'stored') requireUploadSize(size, plan.max_bytes)
  offerImagePreviewOf(endpoint, file.bytes, file.contentType, sha256, scope.as)
  return { staging_key: plan.staging_key, sha256, size_bytes: size, plan }
}

export type DeclaredUploadState = { requestId: string; plan?: AttachmentUploadPlan; mayRollOver: boolean }

const nextUploadRequestId = (id: string) => contentRequestId('attachment-upload-permit', id)

/**
 * What a call that looks at the uploaded object (finish, commit, place, session-commit) says about it: the bytes are not
 * there (`upload_missing`: send them again under the same permit), not the declared size (`upload_changed`), or the
 * permit closed (`expired`): the next permit.
 */
function objectRefusal(error: unknown): 'upload_missing' | 'upload_changed' | 'expired' | undefined {
  if (!(error instanceof AttachmentsError) || error.route === 'upload') return undefined
  if (isExpiredPermit(error)) return 'expired'
  return error.status === 409 && (error.code === 'upload_missing' || error.code === 'upload_changed') ? error.code : undefined
}

function isExpiredPermit(error: unknown): boolean {
  return error instanceof AttachmentsError && error.status === 410 && error.code === 'expired'
}

async function advanceUploadPermit(upload: DeclaredUploadState): Promise<void> {
  upload.requestId = await nextUploadRequestId(upload.requestId)
  upload.plan = undefined
}

/**
 * 409 upload_in_progress: another permit of this account is writing the same bytes (or its leftovers are being removed).
 * Not a failure, from upload, finish or a call that registers the object. `retry_after` is that permit's release,
 * minutes away, while it usually registers in seconds. Wait 1 s, 2 s, 4 s … 15 s, never past retry_after, then ask
 * again, for at most OTHER_UPLOAD_WAIT_MS in all: past it the caller gets the upload_in_progress itself (retryable),
 * so a send says the upload is still pending instead of hanging. False for any other error.
 */
const OTHER_UPLOAD_WAIT_MS = 60_000
async function waitForOtherUpload(error: unknown, wait: { ms: number; since?: number }, signal?: AbortSignal): Promise<boolean> {
  if (!(error instanceof AttachmentsError) || error.status !== 409 || error.code !== 'upload_in_progress') return false
  wait.since ??= Date.now()
  if (Date.now() - wait.since >= OTHER_UPLOAD_WAIT_MS) return false
  const remaining = (error.retryAfter ?? 0) - serverNow()
  await waitForAttachmentRetry(remaining > 0 ? Math.min(wait.ms, remaining) : wait.ms, signal)
  wait.ms = Math.min(wait.ms * 2, 15_000)
  return true
}

async function readManagedUploadPlan(endpoint: AttachmentsEndpoint, file: { size: number; contentType: string; sha256: string },
  scope: { chat_id: string | null; as: string }, upload: DeclaredUploadState, signal?: AbortSignal) {
  const otherUpload = { ms: 1_000 }
  for (;;) {
    try {
      const request = { ...scope, request_id: upload.requestId }
      const { plan } = await retryUploadRequest(async () => ({ status: 200, plan: await planAttachmentUpload(endpoint, file, request, signal) }), { used: 0 }, signal)
      return plan
    } catch (error) {
      if (await waitForOtherUpload(error, otherUpload, signal)) continue
      if (!upload.mayRollOver || !isExpiredPermit(error)) throw error
      // After a restart or a lost signing response, each confirmed expiry leads to the same successor.
      await advanceUploadPermit(upload)
    }
  }
}

/** How a sender follows its declared bytes up (all optional: an agent just waits for them). */
type DeclaredUploadHooks = {
  signal?: AbortSignal
  /** The queue keeps the current plan between attempts. A new host can recover it from the original staging key. */
  upload?: DeclaredUploadState
  onProgress?: (progress: AttachmentByteProgress, attempt: number) => void
  /** Bytes can beat their message's commit: finish waits this long for the declaration (by default not at all). */
  declarationWaitMs?: number
  /** Nobody wants these bytes any more (their message was discarded): stop at the next step, finishing nothing. */
  stopped?: () => boolean
}
/**
 * The declared bytes go up under the same staging key while its permit is live. The server checks them against
 * the message's declaration. False when stopped before finishing.
 */
export async function finishDeclaredAttachment(endpoint: AttachmentsEndpoint, declared: Pick<DeclaredAttachment, 'staging_key' | 'sha256' | 'size_bytes' | 'plan'>,
  given: { bytes: Uint8Array | Blob; name: string; contentType: string }, message: { id: string; chat_id: string | null; as: string }, hooks: DeclaredUploadHooks = {}): Promise<boolean> {
  const file = typedByName(given)
  const scope = { chat_id: message.chat_id, as: message.as }
  const upload = hooks.upload ?? declaredUploadState(declared.staging_key, message.id, declared.plan)
  const prefix = isPermitKey(declared.staging_key) ? declared.staging_key.slice(0, declared.staging_key.lastIndexOf('/') + 1) : undefined
  const requestKey = () => prefix && prefix + upload.requestId

  const finish = (uploadKey: string) => finishDeclaredStagingKey(endpoint, declared, file, message, hooks, uploadKey)

  // Finish looks at the object: `upload_missing` sends the bytes again under the same permit (a stored answer has none:
  // ask again), `upload_changed` and `expired` move to the next permit. Each at most once.
  const redone = new Set<string>()
  const redoAfterFinish = (error: unknown, plan: AttachmentUploadPlan | undefined) =>
    retryDeclaredUpload(error, plan, upload, redone)

  // A restarted sender may still hold the file after its bytes reached storage. Finish can verify those bytes
  // before we ask for a signature, which an immutable store cannot issue after a successful write.
  const knownKey = upload.plan?.staging_key ?? (requestKey() === declared.staging_key ? declared.staging_key : undefined)
  if (!declared.plan && knownKey) {
    try {
      return await finish(knownKey)
    } catch (error) {
      if (!await redoAfterFinish(error, upload.plan)) throw error
    }
  }

  for (;;) {
    let plan: AttachmentUploadPlan | undefined
    try {
      plan = await storeManagedAttachment(endpoint, upload, { ...file, name: file.name || 'file', sha256: declared.sha256 }, scope, {
        ...hooks, declaredSize: declared.size_bytes,
        allowExisting: attempt => mayReuseDeclaredUpload(attempt, declared, upload, redone),
        objectMissing: () => redone.has('upload_missing'),
      })
    } catch (error) {
      const key = requestKey()
      // A successor or a concurrent attempt may already have written these bytes.
      if (!confirmedUsedKey(error, key)) throw error
      return finish(key)
    }
    if (!plan) return false
    try {
      return await finish(plan.staging_key ?? declared.staging_key)
    } catch (error) {
      if (!await redoAfterFinish(error, plan)) throw error
    }
  }
}

function mayReuseDeclaredUpload(
  attempt: number, declared: Pick<DeclaredAttachment, 'plan'>, upload: DeclaredUploadState, redone: ReadonlySet<string>,
): boolean {
  return attempt > 1 || redone.size > 0 || !declared.plan || upload.plan !== declared.plan
}

function confirmedUsedKey(error: unknown, key: string | undefined): key is string {
  return Boolean(key && error instanceof AttachmentsError && error.route === 'upload' && error.status === 409 && error.code === 'upload_used')
}

async function finishDeclaredStagingKey(
  endpoint: AttachmentsEndpoint, declared: Pick<DeclaredAttachment, 'staging_key' | 'sha256'>,
  file: { name: string; contentType: string }, message: { id: string }, hooks: DeclaredUploadHooks, uploadKey: string,
): Promise<boolean> {
  await previewOffered(declared.sha256, hooks.signal)
  const until = Date.now() + (hooks.declarationWaitMs ?? 0)
  let finishFailures = 0
  const otherUpload = { ms: 1_000 }
  for (let wait = 500; ; wait = Math.min(wait * 2, 8000)) {
    if (hooks.stopped?.()) return false
    try {
      await finishAttachment(endpoint, { staging_key: declared.staging_key, ...(uploadKey !== declared.staging_key ? { upload_key: uploadKey } : {}),
        file_name: file.name, content_type: file.contentType, message_id: message.id }, hooks.signal)
      return true
    } catch (error) {
      // A `stored` key whose bytes another permit is still writing: they settle both declarations when they land.
      if (await waitForOtherUpload(error, otherUpload, hooks.signal)) continue
      // If the response was lost, repeat the idempotent finish with the same keys and no new storage writes.
      if (error instanceof AttachmentsError && error.code === 'upload_not_found') {
        if (Date.now() + wait > until) throw error
      } else if (!isTransientStorageError(error) || ++finishFailures >= MAX_STORAGE_ATTEMPTS) throw error
      await waitForAttachmentRetry(wait, hooks.signal)
    }
  }
}

async function retryDeclaredUpload(
  error: unknown, plan: AttachmentUploadPlan | undefined, upload: DeclaredUploadState, redone: Set<string>,
): Promise<boolean> {
  const code = objectRefusal(error)
  if (!code || redone.has(code) || code !== 'upload_missing' && !upload.mayRollOver) return false
  redone.add(code)
  if (code !== 'upload_missing') await advanceUploadPermit(upload)
  else if (plan?.status === 'stored') upload.plan = undefined
  return true
}

async function storeManagedAttachment(endpoint: AttachmentsEndpoint, upload: DeclaredUploadState, file: { bytes: Uint8Array | Blob; name: string; contentType: string; sha256: string },
  scope: { chat_id: string | null; as: string }, hooks: Pick<DeclaredUploadHooks, 'signal' | 'onProgress' | 'stopped'> & {
    declaredSize?: number; allowExisting: (attempt: number) => boolean; onPlan?: (plan: AttachmentUploadPlan) => void
    /** Finish said the final object is not there: a direct store refusing now is a failure, not "already stored". */
    objectMissing?: () => boolean
  }): Promise<AttachmentUploadPlan | undefined> {
  const size = hooks.declaredSize ?? (file.bytes instanceof Blob ? file.bytes.size : file.bytes.byteLength)
  const partAttempts: PartAttempts = new Map()
  let revalidated: { requestId: string; expiresAt?: string } | undefined
  let reopened = false, rolled = false, attempt = 1
  for (;;) {
    if (hooks.stopped?.()) return
    const requestId = upload.requestId
    if (!upload.plan) {
      upload.plan = await readManagedUploadPlan(endpoint, { size, contentType: file.contentType, sha256: file.sha256 }, scope, upload, hooks.signal)
      hooks.onPlan?.(upload.plan)
    }
    const plan = upload.plan
    if (upload.requestId !== requestId) { partAttempts.clear(); reopened = false }
    // This account already keeps these bytes: nothing goes up, the key goes to finish / commit / place.
    if (plan.status === 'stored') return plan
    try {
      const mayExist = isDirectKey(plan.staging_key) ? !hooks.objectMissing?.() : hooks.allowExisting(attempt)
      await uploadWithPermit(endpoint, plan, file, mayExist, partAttempts, progress => hooks.onProgress?.(progress, attempt), hooks.signal)
      return plan
    } catch (error) {
      if (!(error instanceof AttachmentsError) || hooks.stopped?.() || endpoint.singleFormAttempt && !plan.parts) throw error
      const retry = managedUploadRetry(error, upload, plan, { revalidated, reopened, rolled })
      if (retry === 'revalidate') {
        revalidated = { requestId: upload.requestId, expiresAt: plan.expires_at }
      } else if (retry === 'roll-over') {
        await advanceUploadPermit(upload)
        partAttempts.clear(); reopened = false; rolled = true
      } else {
        partAttempts.clear()
        reopened = true
      }
      upload.plan = undefined
      attempt++
    }
  }
}

function managedUploadRetry(
  error: AttachmentsError, upload: DeclaredUploadState, plan: AttachmentUploadPlan,
  state: { revalidated?: { requestId: string; expiresAt?: string }; reopened: boolean; rolled: boolean },
): 'revalidate' | 'roll-over' | 'reopen' {
  if (isExpiredPermit(error)) {
    if (error.route === 'upload') {
      // The local cap may be stale after completed parts extended it. Check the same permit with the server.
      if (state.revalidated?.requestId === upload.requestId && state.revalidated.expiresAt === plan.expires_at) throw error
      return 'revalidate'
    }
    // The multipart control routes confirm that this permit ended or its bytes were already registered.
    if (state.rolled || !upload.mayRollOver) throw error
    return 'roll-over'
  }
  if (error.code === 'upload_changed' && isDirectKey(plan.staging_key)) {
    // Only the next permit may write after the server removes a final object of another size.
    if (state.rolled || !upload.mayRollOver) throw error
    return 'roll-over'
  }
  if (state.reopened || !(error.code === 'upload_changed' || error.route === 'upload-parts' && error.code === 'upload_incomplete')) throw error
  return 'reopen'
}

/** A per-permit upload key, `staging/<account>/<request id>` (legacy) or `direct/<account>/<request id>`. */
const isPermitKey = (key: string) => key.startsWith('staging/') || isDirectKey(key)

export function declaredUploadState(stagingKey: string, messageId: string, plan?: AttachmentUploadPlan): DeclaredUploadState {
  return { requestId: isPermitKey(stagingKey) ? stagingKey.split('/').at(-1)! : messageId, plan, mayRollOver: true }
}

export interface CommitArgs {
  staging_key: string
  /** The bytes this message declares (their SHA-256, hex, and size): it is sent now and they follow (`finishAttachment`). */
  sha256?: string
  size_bytes?: number
  /** A declared image's size, so readers draw its place at that size while its bytes come. */
  width?: number
  height?: number
  message_id: string
  chat_id: string
  sender_user_id: string
  file_name: string
  content_type?: string
  to_user_ids?: string[]
  reply_to_message_id?: string | null
  thread_root_id?: string | null
  is_thread_root?: boolean
  is_whisper?: boolean
  via_app?: string | null
  /** 图配文字:服务端接在信封后面(首尾空白去掉;空的就没有)。 */
  caption?: string
  /**
   * The upload is this folder file's new content. `expected_updated_at`: the stamp the writer read it at, as given (a
   * change since ⇒ refused, version_conflict, with the stamp now; gugu-dev#1865).
   */
  item_id?: string
  expected_updated_at?: string
  /** A new file that refuses every change once sent (refused with `item_id`). */
  read_only?: boolean
  /** How long this copy stays: part of its declaration (temporary | permanent); not given, the chat's rule. */
  keep?: FileKeep
  /** #2581 Files sent at once: one id for the send and how many files it holds (2–SEND_GROUP_MAX_FILES). Not given, a file sent on its own. */
  send_group_id?: string
  send_group_size?: number
  /** Same group file and permissions; readers present the image as a sticker. */
  is_sticker?: boolean
  /** The comments sent beside the caption, on the captioned file only. */
  annotations?: import('../shared/turnAnnotations').TurnAnnotation[]
}
/** The most files one send holds (the backend refuses a larger send_group_size); more files at once go as consecutive sends. */
export const SEND_GROUP_MAX_FILES = 10

/**
 * One send's files as messages, written together (the server's chat.attachment_send): a reader receives the whole send
 * at once. `files` are one send's, in order (one file is a send of one); answers their rows as `messages_view` has them,
 * in the same order.
 */
export async function sendAttachments<Args extends { message_id: string }>(endpoint: AttachmentsEndpoint, route: 'commit' | 'forward' | 'share',
  files: readonly Args[], signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  // A forward or share copies a stored file: its rows carry no type of their own.
  const answer = await call(endpoint, route, { files: route === 'commit' ? files.map(typedRow) : files }, signal) as { messages?: (Record<string, unknown> | null)[] }
  return files.map((file, index) => {
    const message = answer.messages?.[index]
    if (!message) throw new AttachmentsError(route, 500, 'failed', `no message came back for ${file.message_id}`)
    return message
  })
}

/** Sends the upload as an attachment message: the message row as `messages_view` has it. */
export async function commitAttachment(endpoint: AttachmentsEndpoint, args: CommitArgs): Promise<Record<string, unknown>> {
  return (await sendAttachments(endpoint, 'commit', [args]))[0]!
}

/**
 * A declared attachment's bytes are up: under its own staging key, or `upload_key` when they went up again under a new
 * plan (a resumed send). The server hashes them against the declaration; other bytes are refused (upload_mismatch).
 */
async function finishAttachment(endpoint: AttachmentsEndpoint, args: { staging_key: string; upload_key?: string; file_name: string; content_type: string; message_id: string; keep?: FileKeep }, signal?: AbortSignal): Promise<void> {
  await call(endpoint, 'finish', { ...args }, signal)
}

/** A declared attachment whose bytes have not reached the server, as its uploader's account lists them. */
type PendingAttachmentUpload = { staging_key: string; message_id: string; chat_id: string; as: string; sha256: string; size_bytes: number; content_type: string; file_name: string | null }

/** The caller's declared attachments still waiting for their bytes: a restarted sender resumes those it still holds. */
export async function pendingAttachmentUploads(endpoint: AttachmentsEndpoint): Promise<PendingAttachmentUpload[]> {
  return ((await call(endpoint, 'pending', {})) as { uploads: PendingAttachmentUpload[] }).uploads
}

interface OwnerSendArgs {
  staging_key: string
  friend_user_id: string
  agent_user_id: string
  request_id: string
  file_name: string
  content_type?: string
  caption?: string
}

/** An agent sends a file to its owner's friend as the owner (message_send_as_owner with file_path): the send, as the server answers it. */
export async function sendFileAsOwner(endpoint: AttachmentsEndpoint, args: OwnerSendArgs): Promise<{ chat_id: string; message_id: string; sender_user_id: string; sent_by_agent: boolean }> {
  const answer = await call(endpoint, 'commit', { ...typedRow(args) }) as { message: { chat_id: string; message_id: string; sender_user_id: string; sent_by_agent: boolean } | null }
  if (!answer.message) throw new AttachmentsError('commit', 500, 'failed', `no send came back for ${args.request_id}`)
  return answer.message
}

type PlaceArgs =
  | { staging_key: string; chat_id: string; file_name: string; folder?: string | null; as_user_id?: string | null; source_message_ids?: string[]; content_type?: string; keep?: FileKeep; read_only?: boolean }
  | { staging_key: string; item_id: string; expected_updated_at?: string; as_user_id?: string | null; content_type?: string; keep?: FileKeep }

/** Puts the upload in a chat's folder — a new file (`read_only`: one that refuses every change), or (item_id) new content for one: the item row, as the *_as functions answer. */
export async function placeAttachment(endpoint: AttachmentsEndpoint, args: PlaceArgs): Promise<Record<string, unknown>> {
  const answer = await call(endpoint, 'place', typedRow(args)) as { item: Record<string, unknown> | null }
  if (!answer.item) throw new AttachmentsError('place', 500, 'failed', 'no item came back')
  return answer.item
}

/**
 * A device that keeps a file uploaded its bytes for a reader who asked (`files.upload`): the file takes them and from now on
 * is what any upload of them makes it, by the one upload classifier (`workspaceUpload`): text within the live-text limit a
 * live document, anything else a stored file; the same content either way (its stamp and read-only unchanged). Only the
 * account of the device that keeps the file settles it, with the bytes it published; settled again, it answers the file
 * as it is.
 */
export async function settleDeviceUpload(endpoint: AttachmentsEndpoint, args: { item_id: string; staging_key: string }): Promise<{ status: 'stored'; item_id: string; updated_at: string }> {
  const answer = await call(endpoint, 'file-upload-settle', { ...args }) as { status?: string; item_id?: string; updated_at?: string }
  if (answer?.status !== 'stored' || answer.item_id !== args.item_id) throw new AttachmentsError('file-upload-settle', 500, 'failed', `${args.item_id} was not settled as stored`)
  return answer as { status: 'stored'; item_id: string; updated_at: string }
}

export interface ForwardArgs {
  source_message_id: string
  message_id: string
  chat_id: string
  sender_user_id: string
  to_user_ids?: string[]
  thread_root_id?: string | null
  is_thread_root?: boolean
  is_whisper?: boolean
  /** #2581 Files forwarded together land as one send: the same group on each copy, and how many copies it holds. */
  send_group_id?: string
  send_group_size?: number
}

export interface ShareArgs {
  item_id: string
  /**
   * Sent as a file that refuses every change: in the same chat, a writable file is sent as a read-only copy of it; in
   * another chat the new file is read-only (it inherits a read-only source's either way).
   */
  read_only?: boolean
  message_id: string
  chat_id: string
  sender_user_id: string
  to_user_ids?: string[]
  reply_to_message_id?: string | null
  thread_root_id?: string | null
  /** The message's text under the file card (首尾空白去掉;空的就没有). */
  caption?: string
  /** Presentation only; ordinary forwards inherit the source on the server instead. */
  is_sticker?: boolean
  /** #2581 Files sent at once by reference: one id for the send and how many files it holds, as on commit and forward. */
  send_group_id?: string
  send_group_size?: number
}

/** Sends a file of a chat's folder by reference — no bytes from here; the one way a folder file becomes a file card: the new message row. */
export async function shareAttachment(endpoint: AttachmentsEndpoint, args: ShareArgs): Promise<Record<string, unknown>> {
  return (await sendAttachments(endpoint, 'share', [args]))[0]!
}

/** Shared authenticated transport for additional private attachment scopes. */
export { call as attachmentRequest }
