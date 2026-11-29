import { ipcMain, type IpcMain, type WebContents } from 'electron'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { EgressError, createEgress, type Egress } from '@gugu/core/shared/egress'
import { createLogger } from './lib/logger'
import { nodeEgressBackend } from './egress/node'
import { proxyRoutesFor } from './egress/proxy-route'
import { BACKEND_REST_ABORT, BACKEND_REST_FETCH, isBackendRestUrl, type BackendRestAnswer, type BackendRestRequest } from '../shared/backend-rest'

const log = createLogger('backend-rest')
// The body is already decoded here; the window must not read these as a description of it.
const BODY_FRAMING = new Set(['content-encoding', 'content-length', 'transfer-encoding'])
// A cold start sends dozens of small reads at once. Main's shared transport opens a connection per request in flight
// (HTTP/2 is off there for ranged file reads); these share one HTTP/2 connection, as they did when the window made them.
let transport: Egress | undefined
const backendRest = (): Egress => transport ??= createEgress(nodeEgressBackend({
  name: 'backend-rest', routes: proxyRoutesFor, http2: true,
  log: ({ kind, host }) => log.warn({ kind, host }, 'backend-rest: no answer'),
}))

/**
 * The window's PostgREST requests, made here (@@@backend-rest-in-main). Deadlines are the window's: it aborts.
 * Requests are held per page: a reload restarts the page's ids, and a page that goes away (closed, reloaded, its
 * renderer gone) aborts what it still waits for.
 */
export function registerBackendRestHost(ipc: Pick<IpcMain, 'handle' | 'on'> = ipcMain): void {
  const pages = new Map<WebContents, Map<string, AbortController>>()
  const inFlight = (sender: WebContents): Map<string, AbortController> => {
    const held = pages.get(sender)
    if (held) return held
    const requests = new Map<string, AbortController>()
    const gone = () => { for (const controller of requests.values()) controller.abort(); requests.clear() }
    sender.on('did-start-navigation', (event) => { if (event.isMainFrame && !event.isSameDocument) gone() })
    sender.on('render-process-gone', gone)
    sender.once('destroyed', () => { gone(); pages.delete(sender) })
    pages.set(sender, requests)
    return requests
  }
  ipc.handle(BACKEND_REST_FETCH, async (event, request: BackendRestRequest): Promise<BackendRestAnswer> => {
    if (!isBackendRestUrl(request.url, getSupabaseUrl())) throw new Error('backend-rest: not a PostgREST request to the configured backend')
    const requests = inFlight(event.sender)
    const controller = new AbortController()
    requests.set(request.id, controller)
    const started = performance.now()
    try {
      const response = await backendRest().fetch(request.url, { method: request.method, headers: request.headers, body: request.body, signal: controller.signal, timeoutMs: 0 })
      const body = await response.arrayBuffer()
      log.debug({ method: request.method, path: new URL(request.url).pathname, status: response.status, ms: Math.round(performance.now() - started) }, 'rest')
      return { ok: true, status: response.status, statusText: response.statusText, headers: [...response.headers].filter(([name]) => !BODY_FRAMING.has(name)), body }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, aborted: true }
      if (error instanceof EgressError) return { ok: false, kind: error.kind }
      throw error
    } finally {
      // A reloaded page may already hold this id for a request of its own.
      if (requests.get(request.id) === controller) requests.delete(request.id)
    }
  })
  ipc.on(BACKEND_REST_ABORT, (event, id: string) => pages.get(event.sender)?.get(id)?.abort())
}
