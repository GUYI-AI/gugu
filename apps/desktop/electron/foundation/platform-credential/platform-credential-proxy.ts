import type { IncomingMessage, IncomingHttpHeaders, ServerResponse } from 'node:http'
import { finished, pipeline, Readable } from 'node:stream'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'
import { egress, EgressError, egressErrorText } from '@gugu/core/shared/egress'
import { PlatformStreamTimingRecorder, type PlatformStreamTiming } from './platform-stream-timing'
import { PlatformHttpErrorRecorder, type PlatformHttpErrorDiagnostic } from './platform-http-error'

const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])
/**
 * The host fetch owns these: it sets the target host and body length, negotiates the encodings it can decode, and
 * hands back a decoded body. Forwarding the gateway's `content-encoding`/`content-length` with decoded bytes would
 * make the harness decode twice or cut the stream short.
 */
const FETCH_OWNED_REQUEST = new Set(['host', 'content-length', 'accept-encoding'])
const FETCH_OWNED_RESPONSE = new Set(['content-encoding', 'content-length'])
/** undici rejects a request carrying `expect` ("expect header not supported"); every other harness header is forwarded. */
const RELAY_UNSUPPORTED_REQUEST = new Set(['expect'])

export interface CredentialProxyOptions {
  upstream: () => URL
  /** Headers that must not leave this machine (a local hint the harness sends only to us). */
  localOnlyHeaders?: ReadonlySet<string>
  credential: () => Promise<string>
  refresh?: (rejected: string) => Promise<string>
  credentialHeaders?: (token: string) => Record<string, string>
  maxRequestBytes?: number
  /** Rewrites the buffered request body once, before the first send (a replay reuses the result). */
  body?: (raw: Buffer<ArrayBuffer>) => Buffer<ArrayBuffer>
  refreshForbidden?: boolean
  refusal?: (status: number, retried: boolean) => Promise<{ code: string; reason_code?: string; message: string } | null>
  refusalError?: (error: unknown) => { code: string; reason_code?: string; message: string } | null
  warn: (event: { kind: 'connection' | 'stream'; status?: number; code?: string; headerNames?: string[] }) => void
  streamTiming?: (timing: PlatformStreamTiming) => void
  httpError?: (diagnostic: PlatformHttpErrorDiagnostic) => void
  /**
   * Reads the buffered body once: a request another connection serves (the Auto mode reviewer the user picked on
   * their own connection) goes there instead — its upstream, key and headers, its body — with no refresh or refusal
   * handling of this proxy's own credential. Null = this proxy's own upstream.
   */
  divert?: (raw: Buffer<ArrayBuffer>) => Promise<CredentialProxyDivert | null>
}

export type CredentialProxyDivert = Pick<CredentialProxyOptions, 'upstream' | 'credential' | 'credentialHeaders' | 'body'>

/** The deadline bounds the caller, not the shared rotation: a late successful issue remains usable. */
export async function withinCredentialDeadline<T>(pending: Promise<T>, timeoutMs = 2_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Platform credential refresh timed out')), timeoutMs)
    })])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The headers a harness may carry its relay credential in: Bearer (OpenAI/Anthropic SDKs), `x-api-key` (Anthropic-style
 * clients such as dsh) and `x-goog-api-key` (Gemini CLI against a custom base URL). Local auth accepts the host secret in
 * any of them; upstream, every carrier the harness used is replaced by the ticket and the others stay absent — the gateway
 * sees exactly the header shape it would have seen from the harness directly (none used: Bearer). The secret never escapes.
 */
export const RELAY_CREDENTIAL_CARRIERS = ['authorization', 'x-api-key', 'x-goog-api-key'] as const

/** The relay credential a harness presented, from whichever carrier it used (Bearer prefix stripped). */
export function presentedRelayCredentials(headers: IncomingHttpHeaders): string[] {
  const presented: string[] = []
  for (const carrier of RELAY_CREDENTIAL_CARRIERS) {
    const value = headers[carrier]
    if (typeof value !== 'string') continue
    presented.push(carrier === 'authorization' ? value.replace(/^Bearer /, '') : value)
  }
  return presented
}

function upstreamHeaders(headers: IncomingHttpHeaders, options: CredentialProxyOptions, token: string) {
  const result = new Headers()
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase()
    if (value === undefined || HOP_HEADERS.has(key) || FETCH_OWNED_REQUEST.has(key)
      || RELAY_UNSUPPORTED_REQUEST.has(key) || options.localOnlyHeaders?.has(key)) continue
    // A harness may send the local secret in more than one carrier (codebuddy sends Bearer and X-API-Key). None may escape.
    if ((RELAY_CREDENTIAL_CARRIERS as readonly string[]).includes(key)) continue
    for (const one of Array.isArray(value) ? value : [value]) result.append(name, one)
  }
  if (options.credentialHeaders) for (const [name, value] of Object.entries(options.credentialHeaders(token))) result.set(name, value)
  else {
    const used = RELAY_CREDENTIAL_CARRIERS.filter((carrier) => headers[carrier] !== undefined)
    for (const carrier of used.length ? used : (['authorization'] as const)) {
      result.set(carrier, carrier === 'authorization' ? `Bearer ${token}` : token)
    }
  }
  return result
}

/**
 * Forwards one harness request to the gateway through egress, using the installed host's proxy and trust policy.
 * Replay only an unaccepted 401, once. Request bytes are retained; response SSE is never buffered.
 */
export async function proxyPlatformCredentialRequest(
  request: IncomingMessage, response: ServerResponse, proxyOptions: CredentialProxyOptions,
): Promise<void> {
  let options = proxyOptions
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (options.maxRequestBytes !== undefined && bytes > options.maxRequestBytes) { response.writeHead(413).end(); return }
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks)
  const diverted = options.divert ? await options.divert(raw) : null
  if (diverted) options = { localOnlyHeaders: options.localOnlyHeaders, warn: options.warn, ...diverted }
  const body = options.body ? options.body(raw) : raw
  let upstreamAbort: AbortController | undefined
  let harnessGone = response.destroyed
  let gatewayCut = false
  finished(response, (error) => {
    if (!error) return
    if (!gatewayCut) harnessGone = true
    upstreamAbort?.abort()
  })
  const send = async (token: string, retried: boolean): Promise<void> => {
    if (harnessGone) return
    const startedAt = performance.now()
    const wallStart = Date.now()
    const abort = upstreamAbort = new AbortController()
    let upstreamResponse: Response
    try {
      upstreamResponse = await egress.fetch(options.upstream(), {
        method: request.method,
        headers: upstreamHeaders(request.headers, options, token),
        body: body.length ? body : undefined,
        signal: abort.signal,
        redirect: 'error', // A gateway redirect is unexpected; never follow it with platform credentials.
        timeoutMs: 0, // Model inference may legitimately take longer than an ordinary REST request.
      })
    } catch (error) {
      if (harnessGone) return
      options.warn({ kind: 'connection', code: error instanceof EgressError ? error.kind : undefined, headerNames: Object.keys(request.headers).sort() })
      if (!response.headersSent) {
        response.writeHead(502, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ type: 'error', error: {
          type: 'api_error', message: error instanceof EgressError ? egressErrorText(error.kind) : '模型请求未获得响应，请查看任务日志。',
        } }))
      }
      else response.destroy()
      return
    }
    const status = upstreamResponse.status
    const refuse = (refusal: { code: string; reason_code?: string; message: string }) => {
      if (harnessGone || response.headersSent) return
      response.writeHead(409, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', ...refusal } }))
    }
    if (options.refusal && (status === 401 || status === 403)) {
      let refusal: Awaited<ReturnType<NonNullable<CredentialProxyOptions['refusal']>>>
      try { refusal = await options.refusal(status, retried) }
      catch {
        void upstreamResponse.body?.cancel().catch(() => {})
        if (!response.headersSent && !harnessGone) response.writeHead(503).end()
        else response.destroy()
        return
      }
      if (refusal) {
        void upstreamResponse.body?.cancel().catch(() => {})
        refuse(refusal)
        return
      }
    }
    if ((status === 401 || (status === 403 && options.refreshForbidden)) && !retried && options.refresh) {
      // No inference was accepted and no response headers/bytes have reached the harness.
      void upstreamResponse.body?.cancel().catch(() => {})
      let next: string
      try {
        next = await options.refresh(token)
      } catch (error) {
        if (!response.headersSent && !harnessGone) {
          const refusal = options.refusalError?.(error)
          if (refusal) { refuse(refusal); return }
          response.writeHead(503, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'Platform credential refresh failed' } }))
        }
        return
      }
      return send(next, true)
    }
    const headers: Record<string, string | string[]> = {}
    for (const [name, value] of upstreamResponse.headers) {
      const key = name.toLowerCase()
      if (HOP_HEADERS.has(key) || FETCH_OWNED_RESPONSE.has(key)) continue
      const earlier = headers[key]
      headers[key] = earlier === undefined ? value : [earlier, value].flat()
    }
    response.writeHead(upstreamResponse.status, headers)
    if (!upstreamResponse.body) {
      response.end()
      return
    }
    const isSse = /^text\/event-stream\b/i.test(upstreamResponse.headers.get('content-type') ?? '')
    const observer = isSse && options.streamTiming
      ? new PlatformStreamTimingRecorder(true, () => performance.now(), wallStart, startedAt)
      : undefined
    // `headers` already omits content-encoding: the fetch hands back decoded bytes, which the recorder can read.
    const httpError = upstreamResponse.status === 400 && options.httpError
      ? new PlatformHttpErrorRecorder(headers) : undefined
    const upstreamBody = Readable.fromWeb(upstreamResponse.body as unknown as NodeWebReadableStream<Uint8Array>)
    const chunkBuffer = (chunk: Uint8Array) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    if (httpError) upstreamBody.on('data', (chunk: Uint8Array) => httpError.data(chunkBuffer(chunk)))
    if (observer) upstreamBody.on('data', (chunk: Uint8Array) => observer.data(chunkBuffer(chunk)))
    let complete = false
    upstreamBody.once('end', () => { complete = true })
    upstreamBody.once('error', () => { if (!harnessGone) gatewayCut = true })
    pipeline(upstreamBody, response, (error) => {
      try {
        if (httpError) options.httpError?.(httpError.finish(!error && complete))
      } catch {
        // Passive diagnostics must not interrupt stream completion or transport cleanup.
        // Do not log the thrown value: diagnostic failures may themselves contain secrets.
      }
      if (observer) options.streamTiming?.(observer.finish(!error && complete))
      if (!error) return
      abort.abort()
      if (gatewayCut) options.warn({ kind: 'stream', status: upstreamResponse.status })
    })
  }
  await send(await options.credential(), false)
}
