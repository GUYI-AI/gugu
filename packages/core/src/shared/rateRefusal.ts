/**
 * @@@rate-refusal — the database gate refuses a write over its rate with 429
 * `{code: 'PT429', message: 'rate_limited', details: 'Retry after N seconds'}` and rolls it back. The egress handles that
 * answer from the configured backend's Data API: the person is told (`onRateLimited`), and a short wait is sat out and
 * the same request sent again only when it carries its sign-in's signal (`signInSignal`), which ends the wait. Without
 * one nothing is sent again: it could go out with the pass of a sign-in the person has since left. The seconds are read
 * from the body: a page on another origin cannot read `Retry-After`. Any other 429 is its caller's business.
 */
import { builtInSupabaseUrl } from '../cloud/config'
import { ownServer } from '../cloud/ownServer'
import { anySignal } from './anySignal'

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

function isDataApi(input: string | URL | Request): boolean {
  const backend = ownServer()?.url ?? builtInSupabaseUrl()
  return backend !== undefined && new URL(urlOf(input)).href.startsWith(new URL(`${backend.replace(/\/+$/, '')}/rest/v1/`).href)
}

async function refusedSeconds(input: string | URL | Request, response: Response): Promise<number | null> {
  if (response.status !== 429 || !isDataApi(input)) return null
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

export interface SignInBoundInit extends RequestInit {
  /** Aborts when the person leaves the sign-in this request's pass belongs to. */
  signInSignal?: AbortSignal
}

/** `send`, with the gate's refusals handled. */
export function handlingRateRefusals<I extends string | URL | Request, O extends SignInBoundInit>(
  send: (input: I, init?: O) => Promise<Response>,
): (input: I, init?: O) => Promise<Response> {
  return async (input, init) => {
    const signIn = init?.signInSignal
    // A body that is read as it is sent is gone after the first attempt.
    const again = signIn !== undefined && !(input instanceof Request && input.body) && !(init?.body instanceof ReadableStream)
    const signal = anySignal([init?.signal ?? (input instanceof Request ? input.signal : undefined), signIn])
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
