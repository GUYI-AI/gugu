/**
 * @@@backend-rest-in-main — the window's PostgREST requests are made by main, not by the window. The window's origin
 * (`gugu-app://`) makes every backend call cross-origin with custom headers, so Chromium sends a CORS preflight first
 * and caches it per URL; PostgREST reads carry their filters in the query string, so nearly every read is a new URL and
 * pays one more round trip. Main has no CORS: it makes them on its own egress (HTTP/1.1 keep-alive connections, opened
 * as requests run in parallel). Edge functions (fixed URLs, long preflight cache), storage (large bodies) and Realtime
 * stay in the window.
 */
export const BACKEND_REST_FETCH = 'backend-rest:fetch'
export const BACKEND_REST_ABORT = 'backend-rest:abort'

export type BackendRestRequest = { id: string; url: string; method: string; headers: [string, string][]; body?: string }
export type BackendRestAnswer =
  | { ok: true; status: number; statusText: string; headers: [string, string][]; body: ArrayBuffer }
  | { ok: false; kind: 'connect' | 'proxy' | 'proxy-auth' | 'tls' | 'timeout' }
  | { ok: false; aborted: true }

/** A request main makes for the window: the configured backend's PostgREST, nothing else. */
export function isBackendRestUrl(url: string, backendUrl: string): boolean {
  const target = new URL(url), backend = new URL(backendUrl)
  return target.origin === backend.origin && target.pathname.startsWith('/rest/v1/')
}
