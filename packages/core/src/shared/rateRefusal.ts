/**
 * @@@rate-refusal — the database gate refuses a write over its rate with 429
 * `{code: 'PT429', message: 'rate_limited', details: 'Retry after N seconds'}` and rolls it back, so the same request is
 * safe to send again. It is sat out under every caller (the egress; the phone runtime, which has its own fetch): a
 * short wait here, otherwise the answer goes on unchanged and the person is told (`onRateLimited`). The same bytes are
 * sent again with the same pass, and the caller's signal (its sign-in included) ends the wait. The seconds are read
 * from the body: a page on another origin cannot read `Retry-After`. Any other 429 is its caller's business.
 */
const MAX_ATTEMPTS = 3
const LONGEST_WAIT_SECONDS = 10
/** The gate's longest window is a minute; a number outside it is not the gate's. */
const GATE_LONGEST_SECONDS = 60

const listeners = new Set<(seconds: number) => void>()

/** A request was refused for its rate and is not being sent again here. Returns the unsubscribe. */
export function onRateLimited(listener: (seconds: number) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Is this the refusal, as a caller got it (a PostgrestError, or an Error rethrown with its words)? */
export function isRateRefusal(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  return message === 'rate_limited' && (code === undefined || code === 'PT429')
}

function urlOf(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

async function refusedSeconds(input: string | URL | Request, response: Response): Promise<number | null> {
  if (response.status !== 429 || !new URL(urlOf(input)).pathname.includes('/rest/v1/')) return null
  const body = await response.clone().json().catch(() => null) as { code?: unknown; message?: unknown; details?: unknown } | null
  if (body?.code !== 'PT429' || body.message !== 'rate_limited' || typeof body.details !== 'string') return null
  const seconds = Number(/^Retry after (\d+) seconds$/.exec(body.details)?.[1])
  return seconds >= 1 && seconds <= GATE_LONGEST_SECONDS ? seconds : null
}

function pause(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const abort = () => { clearTimeout(timer); reject(signal!.reason) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

/** `send`, with the gate's refusals handled. */
export function handlingRateRefusals<I extends string | URL | Request, O extends RequestInit>(
  send: (input: I, init?: O) => Promise<Response>,
): (input: I, init?: O) => Promise<Response> {
  return async (input, init) => {
    // A body that is read as it is sent is gone after the first attempt.
    const again = !(input instanceof Request && input.body) && !(init?.body instanceof ReadableStream)
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    for (let attempt = 1; ; attempt++) {
      const response = await send(input, init)
      const seconds = await refusedSeconds(input, response)
      if (seconds === null) return response
      if (!again || attempt === MAX_ATTEMPTS || seconds > LONGEST_WAIT_SECONDS) {
        for (const listener of listeners) listener(seconds)
        return response
      }
      // Never sooner than asked; the random part keeps refused callers from coming back together.
      await pause((seconds + Math.random()) * 1_000, signal)
    }
  }
}
