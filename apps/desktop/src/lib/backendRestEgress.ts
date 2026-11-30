import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { createEgress, installEgress, runtimeBackend, type EgressErrorKind } from '@gugu/core/shared/egress'
import { BACKEND_REST_ABORT, BACKEND_REST_FETCH, isBackendRestUrl, type BackendRestAnswer, type BackendRestRequest } from '../../shared/backend-rest'

type HostIpc = { invoke(channel: string, ...args: unknown[]): Promise<unknown>; eventSend(channel: string, data: unknown): void }

class HostNetworkError extends Error {
  constructor(readonly kind: EgressErrorKind) { super(`backend-rest: ${kind}`) }
}

const NULL_BODY = new Set([101, 204, 205, 304])

/**
 * The desktop window's egress: the runtime's own, except PostgREST, which main makes (@@@backend-rest-in-main).
 * Deadlines, auth bounds and diagnostics stay in the window's fetch wrappers; an abort here aborts main's request.
 * Web and phone have no main: they keep the runtime's own.
 */
export function installBackendRestEgress(host: HostIpc | undefined): void {
  if (!host) return
  const runtime = runtimeBackend()
  const backendUrl = getSupabaseUrl()
  let next = 0
  const viaMain = async (request: Request, signal: AbortSignal | null | undefined): Promise<Response> => {
    const id = String(++next)
    const wire: BackendRestRequest = {
      id, url: request.url, method: request.method, headers: [...request.headers],
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text(),
    }
    signal?.throwIfAborted() // aborted while the body was read: main never hears of it
    const abort = () => host.eventSend(BACKEND_REST_ABORT, id)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const answer = await host.invoke(BACKEND_REST_FETCH, wire) as BackendRestAnswer
      if (answer.ok) return new Response(NULL_BODY.has(answer.status) ? null : answer.body, { status: answer.status, statusText: answer.statusText, headers: answer.headers })
      if ('aborted' in answer) throw signal?.reason ?? new DOMException('Aborted', 'AbortError')
      throw new HostNetworkError(answer.kind)
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }
  installEgress(createEgress({
    ...runtime,
    name: 'window',
    fetch: (input, init) => {
      const request = new Request(input, init)
      return isBackendRestUrl(request.url, backendUrl) ? viaMain(request, init.signal) : runtime.fetch(input, init)
    },
    classify: error => error instanceof HostNetworkError ? error.kind : runtime.classify(error),
  }))
}
