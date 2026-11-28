// @@@backend-rest-in-main: the window's PostgREST requests go to main over IPC; everything else stays on the window's fetch.
import { afterEach, expect, it, vi } from 'vitest'
import { EgressError, egress } from '../../../../packages/core/src/shared/egress'
import { installBackendRestEgress } from '../../../../apps/desktop/src/lib/backendRestEgress'
import { BACKEND_REST_ABORT, BACKEND_REST_FETCH, type BackendRestAnswer, type BackendRestRequest } from '../../../../apps/desktop/shared/backend-rest'

const REST = 'http://supabase.test.local/rest/v1/messages?id=in.(a,b)'
afterEach(() => { vi.unstubAllGlobals() })

function host(answer: (request: BackendRestRequest) => Promise<BackendRestAnswer>) {
  const sent: [string, unknown][] = []
  const invoke = vi.fn(async (channel: string, request: unknown) => {
    expect(channel).toBe(BACKEND_REST_FETCH)
    return answer(request as BackendRestRequest)
  })
  return { invoke, eventSend: (channel: string, data: unknown) => { sent.push([channel, data]) }, sent }
}

it('sends PostgREST to main with its method, headers and body, and answers what main read', async () => {
  const windowFetch = vi.fn(async () => new Response('edge'))
  vi.stubGlobal('fetch', windowFetch)
  const h = host(async () => ({ ok: true, status: 200, statusText: 'OK', headers: [['content-type', 'application/json'], ['content-range', '0-1/2']], body: new TextEncoder().encode('[1,2]').buffer }))
  installBackendRestEgress(h)
  const response = await egress.fetch(REST, { method: 'POST', headers: { apikey: 'anon', Authorization: 'Bearer t' }, body: '{"a":1}' })
  expect(await response.json()).toEqual([1, 2])
  expect(response.headers.get('content-range')).toBe('0-1/2')
  const wire = h.invoke.mock.calls[0]![1] as BackendRestRequest
  expect(wire).toMatchObject({ url: REST, method: 'POST', body: '{"a":1}' })
  expect(new Headers(wire.headers).get('authorization')).toBe('Bearer t')
  expect(windowFetch).not.toHaveBeenCalled()
  // Edge functions, storage and other hosts stay on the window's fetch.
  await egress.fetch('http://supabase.test.local/functions/v1/attachments/commit', { method: 'POST' })
  await egress.fetch('http://other.test.local/rest/v1/x')
  expect(windowFetch).toHaveBeenCalledTimes(2)
  expect(h.invoke).toHaveBeenCalledTimes(1)
})

it('a null-body status has no body; a network failure in main is an egress error of its kind', async () => {
  installBackendRestEgress(host(async request => request.method === 'DELETE'
    ? { ok: true, status: 204, statusText: 'No Content', headers: [], body: new ArrayBuffer(0) }
    : { ok: false, kind: 'tls' }))
  expect((await egress.fetch(REST, { method: 'DELETE' })).status).toBe(204)
  await expect(egress.fetch(REST)).rejects.toSatisfy((error: unknown) => error instanceof EgressError && error.kind === 'tls')
})

it('an abort in the window aborts main\'s request', async () => {
  let release!: (answer: BackendRestAnswer) => void
  const h = host(() => new Promise(resolve => { release = resolve }))
  installBackendRestEgress(h)
  const controller = new AbortController()
  const pending = egress.fetch(REST, { signal: controller.signal })
  await vi.waitFor(() => expect(h.invoke).toHaveBeenCalled())
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(h.sent).toEqual([[BACKEND_REST_ABORT, (h.invoke.mock.calls[0]![1] as BackendRestRequest).id]])
  release({ ok: false, aborted: true })
})

it('an abort while the body is still read never reaches main', async () => {
  const h = host(async () => ({ ok: true, status: 200, statusText: 'OK', headers: [], body: new ArrayBuffer(0) }))
  installBackendRestEgress(h)
  let finish!: () => void
  const body = new ReadableStream<Uint8Array>({ start(stream) { finish = () => { stream.enqueue(new TextEncoder().encode('{}')); stream.close() } } })
  const controller = new AbortController()
  const pending = egress.fetch(REST, { method: 'POST', body, duplex: 'half', signal: controller.signal } as RequestInit)
  controller.abort()
  finish()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(h.invoke).not.toHaveBeenCalled()
  expect(h.sent).toEqual([])
})
