// @vitest-environment jsdom
// @@@one-refresh-request: when the network comes back, the refresh goes out at once. Before, a refresh started while
// offline sat inside auth-js's own retry loop (200·2ⁿ ms sleeps, holding the auth lock), and the resume signal only
// joined that sleeping call: after a laptop wake the new token came 6.7 s after the network.
// Same assembly as the product: the real auth client (supabase.ts), refreshSessionOnce and the real coordinator.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => ({}),
}))

const NOW = Date.parse('2026-12-06T07:00:00.000Z')
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = (exp: number, nonce: string) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-a', exp, role: 'authenticated', nonce })}.sig`
const user = { id: 'user-a', aud: 'authenticated', role: 'authenticated', email: 'a@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00.000Z' }

let online = false
let refreshAnswers: number[] = []
let tokenAttempts = 0
let refreshLatencyMs = 0
let resume: () => void = () => {}
let stopCoordinator = () => {}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  online = false
  refreshAnswers = []
  tokenAttempts = 0
  refreshLatencyMs = 0
  window.localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/auth/v1/token')) tokenAttempts += 1
    if (!online) throw new TypeError('Failed to fetch')
    if (url.includes('/auth/v1/token') && init?.method === 'POST') {
      refreshAnswers.push(Date.now() - NOW)
      if (refreshLatencyMs) await new Promise(resolve => setTimeout(resolve, refreshLatencyMs))
      const exp = Math.floor(Date.now() / 1000) + 3600
      return new Response(JSON.stringify({ access_token: jwt(exp, 'new'), refresh_token: 'refresh-b', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('/auth/v1/user')) return new Response(JSON.stringify(user), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => {
  stopCoordinator()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function startCoordinator() {
  const exp = Math.floor(NOW / 1000) + 150
  window.localStorage.setItem('sb-main', JSON.stringify({ access_token: jwt(exp, 'old'), refresh_token: 'refresh-a', token_type: 'bearer', expires_in: 150, expires_at: exp, user }))
  const { supabase, mainAuthSessionStorage, MAIN_AUTH_STORAGE_KEY } = await import('../../../../apps/desktop/src/lib/supabase')
  const { SessionCoordinator } = await import('../../../../apps/desktop/src/lib/sessionCoordinator')
  const { refreshSessionOnce } = await import('../../../../apps/desktop/src/lib/account/refreshSessionOnce')
  const coordinator = new SessionCoordinator({
    getSession: () => supabase.auth.getSession(),
    getUser: (accessToken) => supabase.auth.getUser(accessToken),
    refreshSession: (value) => refreshSessionOnce(value.refresh_token),
    restoreSession: (value) => supabase.auth.setSession(value),
    onAuthStateChange: (listener) => supabase.auth.onAuthStateChange((event, value) => listener(event, value)),
    signOut: async () => ({ error: null }),
    hydrateUser: async (value) => ({ id: value.id, email: value.email ?? '', nickname: 'A', bio: null }),
    publishSession: () => {},
    writeMirror: async () => {},
    clearMirror: async () => {},
    loadPersistedSession: async () => mainAuthSessionStorage.storage.getItem(MAIN_AUTH_STORAGE_KEY),
    getPersistedSessionState: () => mainAuthSessionStorage.getState(),
    commitPersistedSession: (value, signal) => mainAuthSessionStorage.commit(value, signal),
    clearPersistedSession: (value, signal) => mainAuthSessionStorage.remove(value, signal),
    linkUp: () => online,
    subscribeLinkUp: (listener) => { resume = listener; return () => { resume = () => {} } },
  })
  stopCoordinator = coordinator.start()
  return coordinator
}

it('a refresh failing while offline does not hold back the refresh when the network comes back', async () => {
  const coordinator = await startCoordinator()

  // The scheduled refresh is due 120 s before expiry (30 s) with the network down; 7 s later the network is back.
  await vi.advanceTimersByTimeAsync(37_000)
  expect(refreshAnswers).toEqual([])
  online = true
  resume()
  await vi.advanceTimersByTimeAsync(50)

  expect(refreshAnswers).toEqual([37_000])
  expect(coordinator.getSnapshot()).toMatchObject({ status: 'authenticated', session: { refresh_token: 'refresh-b' } })
})

// @@@join-the-flight: a data request rejected while that refresh is in flight waits for it and gets the new token, even
// though the offline failures left a retry timer pending. Before, it got null at once: the account revision drain's
// first read after a wake failed with 401 and waited out its own 1 s backoff, though the new token landed 0.15 s later.
it('a request rejected while the network-back refresh is in flight joins it instead of failing', async () => {
  const coordinator = await startCoordinator()
  const stale = coordinator.getSnapshot().session!.access_token
  // The refresh fell due offline at 30 s and waited for the link; the network is back at 37 s.
  await vi.advanceTimersByTimeAsync(37_000)
  online = true
  refreshLatencyMs = 300
  resume()
  await vi.advanceTimersByTimeAsync(10)
  const recovered = coordinator.recoverRejectedAccessToken(stale)
  await vi.advanceTimersByTimeAsync(400)

  const next = await recovered
  expect(next).toBe(coordinator.getSnapshot().session!.access_token)
  expect(next).not.toBe(stale)
  expect(refreshAnswers).toEqual([37_000])
})

// @@@recovered-then-expired: a token this recovery handed out, then left to expire across the next sleep, is rejected
// on the next wake because it expired, not because the server refuses fresh tokens. Before, the "just recovered and
// rejected again" guard remembered it forever and refused, so every second wake within the hour paid the 1 s again.
it('a recovered token that later expired is recovered again on the next wake', async () => {
  const coordinator = await startCoordinator()
  const stale = coordinator.getSnapshot().session!.access_token
  await vi.advanceTimersByTimeAsync(37_000)
  online = true
  refreshLatencyMs = 300
  resume()
  await vi.advanceTimersByTimeAsync(10)
  const first = coordinator.recoverRejectedAccessToken(stale)
  await vi.advanceTimersByTimeAsync(400)
  const recovered = (await first)!

  // Asleep before the scheduled refresh; the recovered token expires offline (issued at 37 s, valid for an hour).
  online = false
  await vi.advanceTimersByTimeAsync(3_700_000)
  online = true
  resume()
  await vi.advanceTimersByTimeAsync(10)
  const second = coordinator.recoverRejectedAccessToken(recovered)
  await vi.advanceTimersByTimeAsync(400)

  const next = await second
  expect(next).toBe(coordinator.getSnapshot().session!.access_token)
  expect(next).not.toBe(recovered)
})

// @@@connection-owner: while the link is down the credential waits (SPEC §2.2): the scheduled refresh and its retries send
// nothing into the dead link; the link coming back sends exactly one.
it('sends no refresh while the link is down, and one when it is back', async () => {
  await startCoordinator()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(tokenAttempts).toBe(0)
  online = true
  resume()
  await vi.advanceTimersByTimeAsync(50)
  expect(tokenAttempts).toBe(1)
})
