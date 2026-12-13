// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { authBoundedFetch } from '../../../../../apps/desktop/src/lib/authBoundedFetch'
import { freshLink } from '../../../../support/freshLink'
import { link } from '../../../../../apps/desktop/src/lib/connection/link'

/**
 * What becomes of an ordinary request is the proof the link is judged by (SPEC 2.2): no probe asks for it. A message that
 * could not be sent is such a request, so its failure alone says the link is down. No socket is open here.
 */
const send = () => authBoundedFetch(`${getSupabaseUrl()}/rest/v1/rpc/send_message_with_overlays`, { method: 'POST', body: '{}' })
const answers = (fetch: typeof globalThis.fetch) => { vi.stubGlobal('fetch', vi.fn(fetch)) }
const unreachable = async () => { throw new TypeError('Failed to fetch') }

beforeEach(freshLink)
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('a send the network failed puts the link down; the next answer, even a refusal or a 500, is back', async () => {
  for (const status of [403, 500]) {
    answers(unreachable)
    await expect(send()).rejects.toThrow()
    expect(link.state()).toBe('down')
    const back = vi.fn(), stop = link.onBack(back)
    answers(async () => new Response('{}', { status }))
    await send()
    expect(link.state()).toBe('up')
    expect(back).toHaveBeenCalledTimes(1)
    stop()
  }
})

it('a send that ran out of time puts the link down; one its caller gave up says nothing', async () => {
  const hung = (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
  })
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  answers(hung)
  const given = new AbortController()
  const cancelled = authBoundedFetch(`${getSupabaseUrl()}/rest/v1/chats`, { signal: given.signal })
  given.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  expect(link.state()).toBe('up')
  const late = send()
  deadline.abort(new DOMException('signal timed out', 'TimeoutError'))
  await expect(late).rejects.toMatchObject({ name: 'TimeoutError' })
  expect(link.state()).toBe('down')
})

it('a request to anyone else says nothing about our backend', async () => {
  answers(unreachable)
  await expect(authBoundedFetch('https://elsewhere.example.test/file.png')).rejects.toThrow()
  expect(link.state()).toBe('up')
})

it('only an answer with success says the backend serves', async () => {
  const served = vi.fn(), stop = link.onServed(served)
  for (const status of [403, 500, 503]) { answers(async () => new Response('{}', { status })); await send() }
  expect(served).not.toHaveBeenCalled()
  answers(async () => new Response('[]', { status: 200 }))
  await send()
  expect(served).toHaveBeenCalledTimes(1)
  stop()
})
