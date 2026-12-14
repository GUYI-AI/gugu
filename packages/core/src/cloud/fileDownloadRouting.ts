import { anySignal } from '../shared/anySignal'
import { withBoundedOperation } from './boundedOperation'
import { isTransientFileReadError } from './fileDownloadRetry'

const CDN_IDLE_MS = 3_000
// The last hop has no route to fall back to; a socket that died silently (a phone's line dropped mid-read) must still
// end in a retry that reopens from the cached prefix, not hang forever.
const OSS_IDLE_MS = 15_000
/** A storage line that went silent may be slow, not dead: each silence doubles its next waits, to at most this many times OSS_IDLE_MS. */
const OSS_PATIENCE_MAX = 4
const ORIGIN_COOLDOWN_MS = 10 * 60_000
type ByteHop = { stage: 'cdn' | 'oss'; url: string }
const parsedUrl = (url: string) => {
  try { return new URL(url) } catch { throw new Error('Invalid file download URL') }
}

/** A network preference, never an authorization or a cache of signed capabilities. `cdnIdleMs` / `ossIdleMs` bound each
 * wait for bytes on that hop. */
export function createFileDownloadSession({ cdnIdleMs = CDN_IDLE_MS, ossIdleMs = OSS_IDLE_MS }: { cdnIdleMs?: number; ossIdleMs?: number } = {}) {
  const unavailable = new Map<string, number>()
  const advertised = new Map<string, string>()
  const scopeKey = (url: string) => { const parsed = parsedUrl(url); return parsed.origin + parsed.pathname.replace(/\/+$/, '') }
  return {
    cdnIdleMs, ossIdleMs,
    advertise(scope: string, url: string) { advertised.set(scopeKey(scope), parsedUrl(url).origin) },
    prefersOrigin(scope: string) {
      const route = advertised.get(scopeKey(scope))
      if (!route) return false
      const until = unavailable.get(route)
      if (until !== undefined && until > Date.now()) return true
      unavailable.delete(route)
      return false
    },
    failed(url: string, error: unknown) {
      if (isTransientFileReadError(error)) unavailable.set(parsedUrl(url).origin, Date.now() + ORIGIN_COOLDOWN_MS)
    },
  }
}
/** Shared in this JS runtime. Restarting the client forgets its preference. */
export const fileDownloadSession = createFileDownloadSession()
export type FileDownloadSession = typeof fileDownloadSession

async function fetchByteHop(fetch: typeof globalThis.fetch, hop: ByteHop, init: RequestInit | undefined,
  signal: AbortSignal | undefined, active: AbortController): Promise<Response> {
  const response = await fetch(hop.url, { ...init, signal: anySignal([signal, active.signal]) })
  if (active.signal.aborted || signal?.aborted) {
    void response.body?.cancel().catch(() => undefined)
    signal?.throwIfAborted(); active.signal.throwIfAborted()
  }
  return response
}
/** Deadline each network wait on a hop, not an actively progressing transfer's total duration. */
export function createFileDownloadTransport(target: () => ByteHop, fetcher: () => Promise<typeof globalThis.fetch>,
  session: FileDownloadSession, signal?: AbortSignal) {
  let connection: AbortController | undefined
  // @@@oss-patience - a slow storage line keeps the longer wait it earned for the rest of the transfer.
  let patience = 1
  const failed = (hop: ByteHop, error: unknown) => {
    if (hop.stage === 'cdn' && !signal?.aborted) session.failed(hop.url, error)
  }
  async function receive<T>(operation: () => Promise<T>, hop: ByteHop, active = connection): Promise<T> {
    signal?.throwIfAborted()
    let detachDeadline: (() => void) | undefined, detachAbort: (() => void) | undefined, timedOut: Error | undefined
    const run = () => {
      const work = Promise.resolve().then(() => { signal?.throwIfAborted(); active?.signal.throwIfAborted(); return operation() })
      if (!signal) return work
      return Promise.race([work, new Promise<never>((_, reject) => {
        const aborted = () => reject(signal.reason)
        signal.addEventListener('abort', aborted, { once: true })
        detachAbort = () => signal.removeEventListener('abort', aborted)
        if (signal.aborted) aborted()
      })])
    }
    try {
      return await withBoundedOperation(hop.stage === 'cdn' ? session.cdnIdleMs : session.ossIdleMs * patience,
        () => timedOut = Object.assign(new Error(`${hop.stage === 'cdn' ? 'CDN' : 'Storage'} byte read timed out`), { code: 'ETIMEDOUT' }), deadline => {
          const abort = () => active?.abort(deadline.reason)
          deadline.addEventListener('abort', abort, { once: true })
          detachDeadline = () => deadline.removeEventListener('abort', abort)
          return run()
        })
    } catch (error) {
      if (error === timedOut && hop.stage !== 'cdn') patience = Math.min(patience * 2, OSS_PATIENCE_MAX)
      failed(hop, error); throw error
    }
    finally { detachDeadline?.(); detachAbort?.() }
  }
  return {
    async open(init?: RequestInit) {
      // Resolving the authenticated transport is not a CDN health probe.
      const fetch = await fetcher()
      signal?.throwIfAborted()
      const hop = target(), active = new AbortController()
      connection?.abort(); connection = active
      return receive(() => fetchByteHop(fetch, hop, init, signal, active), hop, active)
    },
    read(reader: ReadableStreamDefaultReader<Uint8Array>) { return receive(() => reader.read(), target()) },
    refuse(error: Error): never { failed(target(), error); throw error },
    cancel(reader?: ReadableStreamDefaultReader<Uint8Array>) {
      connection?.abort(); connection = undefined
      // A broken stream's cancel promise must not hold the next authorized route hostage.
      void reader?.cancel().catch(() => undefined)
    },
  }
}
