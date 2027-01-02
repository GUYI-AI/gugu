/**
 * @@@backend-fetch — every fetch to our backend goes through here, so no caller knows about rate limits. The database
 * gate refuses a write with 429 `{message: 'rate_limited', details: 'Retry after N seconds'}` and rolls it back, so the
 * same request is safe to send again. A short wait is sat out here; otherwise the answer goes on unchanged and the
 * person is told once (`onRateLimited`). The seconds are read from the body: a page on another origin cannot read
 * `Retry-After`. Any other 429 (a model quota, a sign-in code) is its caller's business.
 */
import { withServerClock } from './serverClock.ts'

const MAX_ATTEMPTS = 3
const LONGEST_WAIT_SECONDS = 10

const listeners = new Set<(seconds: number) => void>()

/** A request was refused for its rate and is not being sent again here. Returns the unsubscribe. */
export function onRateLimited(listener: (seconds: number) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

async function refusedSeconds(response: Response): Promise<number | null> {
  if (response.status !== 429) return null
  const body = await response.clone().json().catch(() => null) as { message?: unknown; details?: unknown } | null
  if (body?.message !== 'rate_limited') return null
  const seconds = /^Retry after (\d+) seconds$/.exec(String(body.details))?.[1]
  return seconds === undefined ? null : Number(seconds)
}

function pause(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const abort = () => { clearTimeout(timer); reject(signal!.reason) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

/** `fetchImpl` to our backend: answers tune the server clock, and rate refusals are handled. */
export function backendFetch<A extends [unknown, ...unknown[]]>(
  fetchImpl: (...args: A) => Promise<Response>,
): (...args: A) => Promise<Response> {
  const send = withServerClock(fetchImpl)
  return async (...args) => {
    const [input, init] = args as unknown as [unknown, RequestInit | undefined]
    // A body that is read as it is sent is gone after the first attempt.
    const again = !(input instanceof Request && input.body) && !(init?.body instanceof ReadableStream)
    for (let attempt = 1; ; attempt++) {
      const response = await send(...args)
      const seconds = await refusedSeconds(response)
      if (seconds === null) return response
      if (!again || attempt === MAX_ATTEMPTS || seconds > LONGEST_WAIT_SECONDS) {
        for (const listener of listeners) listener(seconds)
        return response
      }
      // Never sooner than asked; the random part keeps refused callers from coming back together.
      await pause((seconds + Math.random()) * 1_000, init?.signal ?? (input instanceof Request ? input.signal : undefined))
    }
  }
}
