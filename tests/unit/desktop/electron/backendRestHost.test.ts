// @@@backend-rest-in-main: main holds the window's PostgREST requests per page, so an abort reaches the right one and a
// page that goes away (reload, close, renderer gone) leaves nothing running.
import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import type { BackendRestAnswer, BackendRestRequest } from '../../../../apps/desktop/shared/backend-rest'

vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('@gugu/core/cloud/config', () => ({ getSupabaseUrl: () => 'http://supabase.test.local' }))
const egressFetch = vi.hoisted(() => vi.fn())
vi.mock('@gugu/core/shared/egress', async (original) => ({ ...(await original<object>()), createEgress: () => ({ fetch: egressFetch }) }))

const { registerBackendRestHost } = await import('../../../../apps/desktop/electron/backendRestHost')
const { BACKEND_REST_ABORT, BACKEND_REST_FETCH } = await import('../../../../apps/desktop/shared/backend-rest')

type Handler = (event: { sender: EventEmitter }, request: BackendRestRequest) => Promise<BackendRestAnswer>
let fetchHandler: Handler
let abortHandler: (event: { sender: EventEmitter }, id: string) => void
const signals: AbortSignal[] = []
const pending: (() => void)[] = []

beforeEach(() => {
  signals.length = 0; pending.length = 0
  egressFetch.mockReset().mockImplementation((_url: string, init: { signal: AbortSignal }) => new Promise((resolve, reject) => {
    signals.push(init.signal)
    init.signal.addEventListener('abort', () => reject(new Error('aborted')))
    pending.push(() => resolve(new Response('[]', { status: 200 })))
  }))
  registerBackendRestHost({
    handle: (channel: string, listener: Handler) => { expect(channel).toBe(BACKEND_REST_FETCH); fetchHandler = listener },
    on: (channel: string, listener: typeof abortHandler) => { expect(channel).toBe(BACKEND_REST_ABORT); abortHandler = listener },
  } as never)
})

const request = (id: string): BackendRestRequest => ({ id, url: 'http://supabase.test.local/rest/v1/chats?id=eq.1', method: 'GET', headers: [] })
const navigate = (page: EventEmitter, fields = { isMainFrame: true, isSameDocument: false }) => page.emit('did-start-navigation', fields)

it("aborts the request the page names, and only that page's", async () => {
  const one = new EventEmitter(), other = new EventEmitter()
  const first = fetchHandler({ sender: one }, request('1'))
  const second = fetchHandler({ sender: other }, request('1'))
  abortHandler({ sender: one }, '1')
  expect(await first).toEqual({ ok: false, aborted: true })
  expect(signals[1]!.aborted).toBe(false)
  pending[1]!()
  expect(await second).toMatchObject({ ok: true, status: 200 })
})

it('a reload aborts what the old page waits for, and its late end does not drop the new page\'s request of the same id', async () => {
  const page = new EventEmitter()
  const old = fetchHandler({ sender: page }, request('1'))
  navigate(page, { isMainFrame: true, isSameDocument: true })
  navigate(page, { isMainFrame: false, isSameDocument: false })
  expect(signals[0]!.aborted).toBe(false)
  navigate(page)
  expect(signals[0]!.aborted).toBe(true)
  const fresh = fetchHandler({ sender: page }, request('1'))
  expect(await old).toEqual({ ok: false, aborted: true })
  // The old request has ended; the new page's id 1 is still held, so its abort still reaches main's request.
  abortHandler({ sender: page }, '1')
  expect(signals[1]!.aborted).toBe(true)
  expect(await fresh).toEqual({ ok: false, aborted: true })
})

it('a closed page or a gone renderer aborts everything it waits for', async () => {
  const closed = new EventEmitter(), crashed = new EventEmitter()
  const answers = [fetchHandler({ sender: closed }, request('1')), fetchHandler({ sender: closed }, request('2')), fetchHandler({ sender: crashed }, request('1'))]
  closed.emit('destroyed')
  crashed.emit('render-process-gone')
  expect(await Promise.all(answers)).toEqual([{ ok: false, aborted: true }, { ok: false, aborted: true }, { ok: false, aborted: true }])
})

it('refuses a request that is not PostgREST on the configured backend', async () => {
  await expect(fetchHandler({ sender: new EventEmitter() }, { ...request('1'), url: 'http://elsewhere.test/rest/v1/chats' })).rejects.toThrow('not a PostgREST request')
  expect(egressFetch).not.toHaveBeenCalled()
})
