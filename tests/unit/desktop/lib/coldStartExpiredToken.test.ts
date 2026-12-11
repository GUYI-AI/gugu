// @vitest-environment jsdom
// @@@boot-refresh-once: a cold start with an expired stored session renews it with exactly one token request, and a
// failed one waits for the coordinator's own clock. Before, the boot went through auth-js getSession, whose refresh
// retried inside its own lock (200·2ⁿ ms sleeps up to 30 s): offline, a dozen token requests that the link coming back
// could not wake.
// Same assembly as the product: the real auth client (supabase.ts), refreshSessionOnce and the real coordinator.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => ({}),
}))

const NOW = Date.parse('2026-12-08T07:00:00.000Z')
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = (exp: number, nonce: string) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-a', exp, role: 'authenticated', nonce })}.sig`
const user = { id: 'user-a', aud: 'authenticated', role: 'authenticated', email: 'a@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00.000Z' }

let online = true
let tokenAnswers: number[] = []
let resume: () => void = () => {}
let stopCoordinator = () => {}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  online = true
  tokenAnswers = []
  window.localStorage.clear()
  // The server rotates refresh tokens: the first use of refresh-a answers refresh-b, any later use is a reuse (400).
  const used = new Set<string>()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const token = url.includes('/auth/v1/token') && init?.method === 'POST'
    if (!online) { if (token) tokenAnswers.push(0); throw new TypeError('Failed to fetch') }
    if (token) {
      const { refresh_token: presented } = JSON.parse(String(init!.body)) as { refresh_token: string }
      if (used.has(presented)) {
        tokenAnswers.push(400)
        return new Response(JSON.stringify({ code: 'refresh_token_already_used', msg: 'Invalid Refresh Token: Already Used' }), { status: 400, headers: { 'Content-Type': 'application/json' } })
      }
      used.add(presented)
      tokenAnswers.push(200)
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

// The app was quit 300 s before expiry and started again 90 s after it.
async function coldStart() {
  const exp = Math.floor(NOW / 1000) - 90
  window.localStorage.setItem('sb-main', JSON.stringify({ access_token: jwt(exp, 'old'), refresh_token: 'refresh-a', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }))
  const { supabase, mainAuthSessionStorage } = await import('../../../../apps/desktop/src/lib/supabase')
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
    loadPersistedSession: async () => mainAuthSessionStorage.read(),
    getPersistedSessionState: () => mainAuthSessionStorage.getState(),
    commitPersistedSession: (value, signal) => mainAuthSessionStorage.commit(value, signal),
    clearPersistedSession: (value, signal) => mainAuthSessionStorage.remove(value, signal),
    linkUp: () => online,
    subscribeLinkUp: (listener) => { resume = listener; return () => { resume = () => {} } },
  })
  stopCoordinator = coordinator.start()
  return coordinator
}

it('renews an expired stored session with exactly one token request and stays signed in', async () => {
  const coordinator = await coldStart()
  await vi.advanceTimersByTimeAsync(30_000)

  expect(tokenAnswers).toEqual([200])
  expect(coordinator.getSnapshot()).toMatchObject({ status: 'authenticated', session: { refresh_token: 'refresh-b' } })
  expect(JSON.parse(window.localStorage.getItem('sb-main')!)).toMatchObject({ refresh_token: 'refresh-b' })
})

it('started offline, sends one token request, then one more when the link is back', async () => {
  online = false
  const coordinator = await coldStart()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(tokenAnswers).toEqual([0])
  expect(coordinator.getSnapshot().status).toBe('degraded')

  online = true
  resume()
  await vi.advanceTimersByTimeAsync(50)
  expect(tokenAnswers).toEqual([0, 200])
  expect(coordinator.getSnapshot()).toMatchObject({ status: 'authenticated', session: { refresh_token: 'refresh-b' } })
})
