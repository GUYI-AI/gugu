import { ipcMain } from 'electron'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { EgressError, egress } from '@gugu/core/shared/egress'
import { createLogger } from './lib/logger'
import { BACKEND_REST_ABORT, BACKEND_REST_FETCH, isBackendRestUrl, type BackendRestAnswer, type BackendRestRequest } from '../shared/backend-rest'

const log = createLogger('backend-rest')
// The body is already decoded here; the window must not read these as a description of it.
const BODY_FRAMING = new Set(['content-encoding', 'content-length', 'transfer-encoding'])

/** The window's PostgREST requests, made here (@@@backend-rest-in-main). Deadlines are the window's: it aborts. */
export function registerBackendRestHost(): void {
  const inFlight = new Map<string, AbortController>()
  ipcMain.handle(BACKEND_REST_FETCH, async (event, request: BackendRestRequest): Promise<BackendRestAnswer> => {
    if (!isBackendRestUrl(request.url, getSupabaseUrl())) throw new Error('backend-rest: not a PostgREST request to the configured backend')
    const key = `${event.sender.id}:${request.id}`
    const controller = new AbortController()
    inFlight.set(key, controller)
    const started = performance.now()
    try {
      const response = await egress.fetch(request.url, { method: request.method, headers: request.headers, body: request.body, signal: controller.signal, timeoutMs: 0 })
      const body = await response.arrayBuffer()
      log.debug({ method: request.method, path: new URL(request.url).pathname, status: response.status, ms: Math.round(performance.now() - started) }, 'rest')
      return { ok: true, status: response.status, statusText: response.statusText, headers: [...response.headers].filter(([name]) => !BODY_FRAMING.has(name)), body }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, aborted: true }
      if (error instanceof EgressError) return { ok: false, kind: error.kind }
      throw error
    } finally {
      inFlight.delete(key)
    }
  })
  ipcMain.on(BACKEND_REST_ABORT, (event, id: string) => inFlight.get(`${event.sender.id}:${id}`)?.abort())
}
