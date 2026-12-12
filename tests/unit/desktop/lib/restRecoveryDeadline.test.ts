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
