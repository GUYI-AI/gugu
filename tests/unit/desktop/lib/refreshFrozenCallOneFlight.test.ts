// @vitest-environment jsdom
// @@@one-refresh-call: a refresh call that does not answer (on iOS the phone auth gate's native call, frozen while the
// WebView is suspended) stays the only refresh in flight. Before, every budget timeout retried and queued another
// refreshSession behind the frozen one; on resume they all ran (42 POST /auth/v1/token on the simulator) and the new
// session waited for a later retry.
// Same assembly as the product: the real supabase-js auth client (supabase.ts) and the real coordinator.
import type { Session } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => ({}),
}))

const NOW = Date.parse('2026-11-30T07:00:00.000Z')
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = (exp: number, nonce: string) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-a', exp, role: 'authenticated', nonce })}.sig`
const user = { id: 'user-a', aud: 'authenticated', role: 'authenticated', email: 'a@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00.000Z' }

function persisted(expiresInSeconds: number): Session {
  const exp = Math.floor(NOW / 1000) + expiresInSeconds
  return { access_token: jwt(exp, 'old'), refresh_token: 'refresh-a', token_type: 'bearer', expires_in: expiresInSeconds, expires_at: exp, user } as Session
}

let refreshPosts = 0
let refreshCalls = 0
let thaw: (() => void) | null = null
let frozen: Promise<void> = Promise.resolve()
let stopCoordinator = () => {}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  refreshPosts = 0
  refreshCalls = 0
  window.localStorage.clear()
  frozen = new Promise<void>((resolve) => { thaw = resolve })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/auth/v1/token') && init?.method === 'POST') {
      refreshPosts += 1
      const exp = Math.floor(Date.now() / 1000) + 3600
      return new Response(JSON.stringify({ access_token: jwt(exp, `new-${refreshPosts}`), refresh_token: `refresh-${refreshPosts + 1}`, token_type: 'bearer', expires_in: 3600, expires_at: exp, user }),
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

async function startCoordinator(session: Session) {
  window.localStorage.setItem('sb-main', JSON.stringify(session))
  const { supabase, mainAuthSessionStorage, MAIN_AUTH_STORAGE_KEY } = await import('../../../../apps/desktop/src/lib/supabase')
  const { SessionCoordinator } = await import('../../../../apps/desktop/src/lib/sessionCoordinator')
  const coordinator = new SessionCoordinator({
    getSession: () => supabase.auth.getSession(),
    getUser: (accessToken) => supabase.auth.getUser(accessToken),
    // Like the phone auth gate: every refresh waits behind the frozen native call, then reaches auth-js in order.
    refreshSession: async (value) => { refreshCalls += 1; await frozen; return supabase.auth.refreshSession(value) },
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
    subscribeAppForeground: () => () => {},
  })
  stopCoordinator = coordinator.start()
  return coordinator
}

it('a frozen refresh call stays the one refresh in flight and its session is adopted when it lands', async () => {
  const coordinator = await startCoordinator(persisted(150))
  // The scheduled refresh starts 120 s before expiry and does not answer. Ten minutes pass with timers running.
  for (let i = 0; i < 600; i++) await vi.advanceTimersByTimeAsync(1_000)
  expect(refreshCalls).toBe(1)
  expect(refreshPosts).toBe(0)
  expect(coordinator.getSnapshot().status).toBe('degraded')

  thaw!()
  await vi.advanceTimersByTimeAsync(100)
  // auth-js itself refreshes twice for a stored session that has already expired (load, then the explicit refresh).
  expect(refreshCalls).toBe(1)
  expect(refreshPosts).toBeLessThanOrEqual(2)
  // The session adopted is the last one the server issued, right when the call lands; no later retry is needed.
  expect(coordinator.getSnapshot()).toMatchObject({ status: 'authenticated', session: { refresh_token: `refresh-${refreshPosts + 1}` } })
}, 30_000)
