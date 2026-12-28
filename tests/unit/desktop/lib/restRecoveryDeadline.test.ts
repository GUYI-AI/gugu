// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { authBoundedFetch, isLifecycleCancellation, setAccessTokenOwner } from '../../../../apps/desktop/src/lib/authBoundedFetch'
import { abortAuthSessionBoundary, resetAuthSessionBoundary } from '../../../../apps/desktop/src/lib/authSessionLoss'
/** The sign-in's owner as these cases need it: every pass goes as it is, a refused one is renewed by `rejected`. */
const renewOnRefusal = (rejected: (sent: string) => Promise<string | null>) => setAccessTokenOwner({ usable: async sent => sent, rejected })

const token = 'fixture.' + Buffer.from(JSON.stringify({ sub: 'test-user', role: 'authenticated' })).toString('base64url') + '.synthetic'
afterEach(() => { setAccessTokenOwner(null); resetAuthSessionBoundary(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('a REST read waiting for the single session recovery', () => {
  function fixture() {
    const timeout = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
    let finish!: (next: string | null) => void
    const recovering = new Promise<string | null>(resolve => { finish = resolve })
    const recovery = vi.fn(() => recovering)
    renewOnRefusal(recovery)
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ message: 'JWT expired' }), { status: 401 }))
    vi.stubGlobal('fetch', fetch)
    const client = createGuguSupabaseClient({ url: 'https://db.example.test', anonKey: 'anon', accessToken: async () => token, wrapFetch: () => authBoundedFetch })
    return { timeout, recovery, finish, fetch, client }
  }

  it('settles at the original REST deadline and lets a retry load messages while recovery remains in flight', async () => {
    const h = fixture()
    let completed = false
    const read = h.client.from('messages_view').select('*').then(result => { completed = true; return result })
    await vi.waitFor(() => expect(h.recovery).toHaveBeenCalledOnce())
    h.timeout.abort(new DOMException('deadline', 'TimeoutError'))
    await vi.waitFor(() => expect(completed).toBe(true), { timeout: 250 })
    const { error } = await read
    expect(error?.message).toMatch(/^TimeoutError:/)
    expect(isLifecycleCancellation(new Error(error!.message))).toBe(false)
    expect(h.fetch).toHaveBeenCalledOnce()
    h.fetch.mockResolvedValue(new Response('[{"id":"visible-message"}]'))
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal)
    expect((await h.client.from('messages_view').select('*')).data).toEqual([{ id: 'visible-message' }])
    expect(h.recovery).toHaveBeenCalledOnce()
    h.finish('late-fresh-token')
    await Promise.resolve()
    expect(h.fetch).toHaveBeenCalledTimes(2)
  })

  it.each(['caller', 'session'] as const)('ends a %s cancellation quietly while recovery is pending', async source => {
    const h = fixture(), caller = new AbortController()
    let completed = false
    const read = h.client.from('messages_view').select('*').abortSignal(caller.signal).then(result => { completed = true; return result })
    await vi.waitFor(() => expect(h.recovery).toHaveBeenCalledOnce())
    if (source === 'caller') caller.abort()
    else abortAuthSessionBoundary()
    await vi.waitFor(() => expect(completed).toBe(true), { timeout: 250 })
    const { error } = await read
    expect(isLifecycleCancellation(new Error(error!.message))).toBe(true)
    h.finish('late-fresh-token')
    await Promise.resolve()
    expect(h.fetch).toHaveBeenCalledOnce()
  })

  it('still retries once with a recovered token before the deadline', async () => {
    const h = fixture()
    const read = h.client.from('messages_view').select('*')
    h.fetch.mockImplementation(async (_input, init) => new Response(new Headers(init?.headers).get('Authorization') === 'Bearer fresh'
      ? '[{"id":"after-recovery"}]' : '{"message":"JWT expired"}', { status: new Headers(init?.headers).get('Authorization') === 'Bearer fresh' ? 200 : 401 }))
    const result = Promise.resolve(read)
    await vi.waitFor(() => expect(h.recovery).toHaveBeenCalledOnce())
    h.finish('fresh')
    expect((await result).data).toEqual([{ id: 'after-recovery' }])
    expect(h.fetch).toHaveBeenCalledTimes(2)
  })
})

describe('a REST read waiting for its pass to be renewed before it goes', () => {
  function fixture(renewal: (sent: string, gaveUp: AbortSignal) => Promise<string | null>) {
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal)
    const usable = vi.fn(renewal)
    setAccessTokenOwner({ usable, rejected: async () => null })
    // The transport itself, not a stubbed global behind egress (which checks the signal on its own): what is dispatched.
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('[]'))
    const client = createGuguSupabaseClient({ url: 'https://db.example.test', anonKey: 'anon', accessToken: async () => token,
      wrapFetch: () => (input, init) => authBoundedFetch(input, init, fetch) })
    return { usable, fetch, client }
  }

  it('is not sent when the caller gives up during the renewal, nor once the renewal comes', async () => {
    let finish!: (next: string | null) => void
    const h = fixture(() => new Promise(resolve => { finish = resolve }))
    const caller = new AbortController()
    const read = Promise.resolve(h.client.from('messages_view').select('*').abortSignal(caller.signal))
    await vi.waitFor(() => expect(h.usable).toHaveBeenCalledOnce())
    caller.abort()
    const { error } = await read
    expect(isLifecycleCancellation(new Error(error!.message))).toBe(true)
    finish('fresh')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('is not sent when the caller gives up after the renewal settled, before dispatch', async () => {
    const caller = new AbortController()
    // The abort runs in the renewal's own first reaction: the wait has the pass, the request has not gone yet.
    const h = fixture(() => { const renewed = Promise.resolve('fresh'); void renewed.then(() => caller.abort()); return renewed })
    const { error } = await h.client.from('messages_view').select('*').abortSignal(caller.signal)
    expect(isLifecycleCancellation(new Error(error!.message))).toBe(true)
    expect(h.usable).toHaveBeenCalledOnce()
    expect(h.fetch).not.toHaveBeenCalled()
  })

  // The coordinator listens to the signal before the wait does, and answers null there. A real browser runs microtasks
  // between the two listeners, so that null arrives first; this owner does the same under a fake clock.
  const answersOnAbort = (_sent: string, gaveUp: AbortSignal) =>
    new Promise<null>(resolve => gaveUp.addEventListener('abort', () => resolve(null), { once: true }))

  it.each(['/rest/v1/messages_view', '/storage/v1/object/files/a', '/functions/v1/f'])(
    'ends as a timeout, not as the session ending, when the wait runs out: %s', async path => {
      const h = fixture(answersOnAbort), deadline = new AbortController()
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
      const read = authBoundedFetch(`https://db.example.test${path}`, { headers: { Authorization: `Bearer ${token}` } }, h.fetch)
        .catch((error: unknown) => error as Error)
      deadline.abort(new DOMException('deadline', 'TimeoutError'))
      const error = await read
      expect(error).toMatchObject({ name: 'TimeoutError' })
      expect(isLifecycleCancellation(error)).toBe(false)
      expect(h.fetch).not.toHaveBeenCalled()
    })

  it('still ends quietly when the session ends while the owner answers first', async () => {
    const h = fixture(answersOnAbort)
    const read = authBoundedFetch('https://db.example.test/rest/v1/messages_view', { headers: { Authorization: `Bearer ${token}` } }, h.fetch)
      .catch((error: unknown) => error)
    abortAuthSessionBoundary()
    expect(isLifecycleCancellation(await read)).toBe(true)
    expect(h.fetch).not.toHaveBeenCalled()
  })
})
