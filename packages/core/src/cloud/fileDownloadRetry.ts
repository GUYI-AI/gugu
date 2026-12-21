import { coreLogger } from '../log'
import { isTransientNetworkError, transientNetworkErrorCode } from '../shared/networkError'
import { TRANSFER_NOT_CONFIGURED } from './transferBudget'
import { waitForAttachmentRetry } from './attachmentDeadline'

const log = coreLogger('attachment-download')
/** How long a line that is up but does not carry is asked again. A system that says it is offline spends none of it. */
const RETRY_WINDOW_MS = 90_000
/**
 * @@@offline-now - whether this process's system says it is offline, as its host tells it once (`setFileReadsOffline`: the
 * page's link, desktop main's net.isOnline). Only a judgement, asked at a failure: it never waits. Absent: never offline.
 */
let offlineNow: () => boolean = () => false, askNothingOffline = false
/**
 * How this process knows it is offline. `before`: the probe is the process's own link, proven by every answer, so nothing
 * is asked while it says offline (a request there can hang until a deadline). Without it the probe is a sampled reading
 * (Electron's net.isOnline) that may lag: it only says a request that already failed at once.
 */
export function setFileReadsOffline(probe: () => boolean, { before = false }: { before?: boolean } = {}): void { offlineNow = probe; askNothingOffline = before }
export function isDownloadConnectionError(error: unknown): boolean {
  if ((error as { name?: unknown } | null)?.name === 'AbortError' || typeof (error as { status?: unknown } | null)?.status === 'number') return false
  // A terminated undici response body carries its socket cause rather than "fetch failed". NETWORK_ERROR: the code a
  // FileDownloadFailure gives a connection error, which is all of it a read in another process (desktop main) hands back.
  return isTransientNetworkError(error) || ['UND_ERR_SOCKET', 'NETWORK_ERROR', 'OFFLINE'].includes(transientNetworkErrorCode(error) ?? '') ||
    error instanceof TypeError && /failed to fetch|load failed|networkerror/i.test(error.message)
}
/**
 * A status worth asking again: a timeout, a busy or failing server. A quota that is used up (429 with a code ending in
 * `_full`, as `account_download_full`) and missing configuration both require intervention.
 */
export const retryableStatus = (status: number, code?: unknown) =>
  status === 408 || (status >= 500 && code !== TRANSFER_NOT_CONFIGURED) || status === 429 && !(typeof code === 'string' && code.endsWith('_full'))
export function isTransientFileReadError(error: unknown): boolean {
  if ((error as { name?: unknown } | null)?.name === 'AbortError') return false
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown }
  return typeof status === 'number' ? retryableStatus(status, code) : isDownloadConnectionError(error)
}
const safeMessage = (error: unknown) => String(error instanceof Error ? error.message : error)
  .replace(/https?:\/\/[^\s"'<>]+/gi, url => { try { return new URL(url).host } catch { return '[URL]' } })
  .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
type Hop = { stage: 'metadata' | 'signature' | 'cdn' | 'oss' | 'ssh'; url: string }
export class FileDownloadFailure extends Error {
  readonly code: string
  readonly status?: number
  readonly host: string
  constructor(readonly stage: Hop['stage'], url: string, readonly elapsedMs: number, error: unknown) {
    const raw = transientNetworkErrorCode(error)
    const code = raw && /^[a-z0-9_]{1,64}$/i.test(raw) ? raw : isDownloadConnectionError(error) ? 'NETWORK_ERROR' : 'DOWNLOAD_ERROR'
    let host = 'unknown'
    try { host = new URL(url).host } catch { /* Never include a malformed signed URL. */ }
    super(`Attachment ${stage} failed on ${host} after ${elapsedMs}ms (${code}): ${safeMessage(error)}`,
      { cause: Object.assign(new Error(code), { code }) })
    this.name = 'FileDownloadFailure'; this.code = code; this.host = host
    const status = (error as { status?: unknown } | null)?.status
    if (typeof status === 'number') this.status = status
  }
}
/**
 * File reads' one retry budget: authenticated file-read requests, the chunk reader, and opening this account's own device
 * link. `prepareRetry` runs before each retry: a reader says there that it is waiting on the line (a preview's stalled).
 */
export async function retryFileDownload<T>(hop: () => Hop, action: () => Promise<T>, signal?: AbortSignal, prepareRetry?: () => Promise<void>): Promise<T> {
  const started = Date.now()
  for (let attempt = 0;; attempt++) {
    signal?.throwIfAborted()
    const target = hop()
    // Offline already: nothing is asked of a line the system says is not there (a request then hangs until a deadline).
    if (askNothingOffline && offlineNow()) throw new FileDownloadFailure(target.stage, target.url, Date.now() - started, Object.assign(new Error('offline'), { code: 'OFFLINE' }))
    try {
      const result = await action()
      signal?.throwIfAborted()
      return result
    } catch (error) {
      signal?.throwIfAborted()
      if ((error as { name?: unknown } | null)?.name === 'AbortError' || error instanceof FileDownloadFailure) throw error
      // Keep typed authorization/validation refusals intact for existing callers.
      const retryable = isTransientFileReadError(error)
      if (!retryable && typeof (error as { status?: unknown } | null)?.status === 'number') throw error
      const failure = new FileDownloadFailure(target.stage, target.url, Date.now() - started, error)
      log.warn({ stage: failure.stage, host: failure.host, elapsedMs: failure.elapsedMs, code: failure.code, status: failure.status, attempt: attempt + 1 }, 'attachment request failed')
      // The system says it is offline: the line's failure is said at once (OFFLINE) and read again when it is back.
      if (retryable && offlineNow()) throw new FileDownloadFailure(target.stage, target.url, Date.now() - started, Object.assign(new Error('offline'), { code: 'OFFLINE', cause: error }))
      const remaining = RETRY_WINDOW_MS - (Date.now() - started)
      if (!retryable || remaining <= 0) throw typeof failure.status === 'number' ? error : failure
      await waitForAttachmentRetry(Math.min(attempt === 0 ? 500 : 1000 * 2 ** Math.min(attempt, 4), 10_000, remaining), signal)
      signal?.throwIfAborted()
      await prepareRetry?.()
    }
  }
}
