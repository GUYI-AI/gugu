// @vitest-environment jsdom
// SPEC scene 17: the sign-in has expired, when the app starts or while it runs. It is renewed once, and every read is
// answered: one refused with the old sign-in goes again with the new one, once. The renewed sign-in is stored before it
// is handed out (measured about 1.5 s on a cold start); a refusal in between joins that renewal, it does not start
// another with the spent refresh token.
// Same assembly as the product: the real auth client (supabase.ts), the real coordinator, the data client's transport.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => ({}),
}))

const NOW = Date.parse('2026-12-12T07:00:00.000Z')
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = (exp: number, nonce: string) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-a', exp, role: 'authenticated', nonce })}.sig`
const user = { id: 'user-a', aud: 'authenticated', role: 'authenticated', email: 'a@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00.000Z' }
const EXPIRED = jwt(Math.floor(NOW / 1000) - 3_600, 'old')
const LIVE = jwt(Math.floor(NOW / 1000) + 3_600, 'live')

/** Every request the server saw: what, when, with which sign-in, and what it answered. */
let seen: Array<{ path: string; at: number; old: boolean; status: number }> = []
/** The sign-ins the server refuses, and from when on. */
let refused = new Map<string, number>()
let stopCoordinator = () => {}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  seen = []
  window.localStorage.clear()
  const later = <T>(ms: number, value: () => T) => new Promise<T>(resolve => setTimeout(() => resolve(value()), ms))
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const bearer = new Headers(init?.headers).get('Authorization')?.slice('Bearer '.length) ?? ''
    const old = (refused.get(bearer) ?? Infinity) <= Date.now() - NOW
    const note = (status: number) => { seen.push({ path: url.pathname, at: Date.now() - NOW, old, status }); return status }
    if (url.pathname === '/auth/v1/token') {
      return later(300, () => {
        note(200)
        const exp = Math.floor(Date.now() / 1000) + 3600
        return Response.json({ access_token: jwt(exp, 'new'), refresh_token: 'refresh-b', token_type: 'bearer', expires_in: 3600, expires_at: exp, user })
      })
    }
    if (url.pathname === '/auth/v1/user') return later(300, () => Response.json(user, { status: note(old ? 401 : 200) }))
    return later(150, () => old
      ? Response.json({ code: 'PGRST303', details: null, hint: null, message: 'JWT expired' }, { status: note(401) })
      : Response.json({ ok: true }, { status: note(200) }))
  }))
})
afterEach(() => {
  stopCoordinator()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function start(stored: string) {
  const exp = JSON.parse(Buffer.from(stored.split('.')[1]!, 'base64url').toString()).exp as number
  window.localStorage.setItem('sb-main', JSON.stringify({ access_token: stored, refresh_token: 'refresh-a', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }))
  const { supabase, chatDb, mainAuthSessionStorage, MAIN_AUTH_STORAGE_KEY } = await import('../../../../apps/desktop/src/lib/supabase')
  const { SessionCoordinator } = await import('../../../../apps/desktop/src/lib/sessionCoordinator')
  const { refreshSessionOnce } = await import('../../../../apps/desktop/src/lib/account/refreshSessionOnce')
  const { publishRendererSession } = await import('../../../../apps/desktop/src/lib/sessionPublication')
  const { setRejectedAccessTokenRecovery } = await import('../../../../apps/desktop/src/lib/account/authBoundedFetch')
  const coordinator = new SessionCoordinator({
    getSession: () => supabase.auth.getSession(),
    getUser: (accessToken) => supabase.auth.getUser(accessToken),
    refreshSession: (value) => refreshSessionOnce(value.refresh_token),
    restoreSession: (value) => supabase.auth.setSession(value),
    onAuthStateChange: (listener) => supabase.auth.onAuthStateChange((event, value) => listener(event, value)),
    signOut: async () => ({ error: null }),
    hydrateUser: async (value) => ({ id: value.id, email: value.email ?? '', nickname: 'A', bio: null }),
    publishSession: publishRendererSession,
    writeMirror: async () => {},
    clearMirror: async () => {},
    loadPersistedSession: async () => mainAuthSessionStorage.storage.getItem(MAIN_AUTH_STORAGE_KEY),
    getPersistedSessionState: () => mainAuthSessionStorage.getState(),
    commitPersistedSession: (value, signal) => new Promise(resolve => setTimeout(resolve, 1_500)).then(() => mainAuthSessionStorage.commit(value, signal)),
    clearPersistedSession: (value, signal) => mainAuthSessionStorage.remove(value, signal),
    subscribeResume: () => () => {},
  })
  setRejectedAccessTokenRecovery((rejected) => coordinator.recoverRejectedAccessToken(rejected))
  stopCoordinator = coordinator.start()
  return { chatDb }
}

/** Reads what a screen asks for at these moments (ms from start), then lets every one settle. */
async function readAt(chatDb: Awaited<ReturnType<typeof start>>['chatDb'], moments: number[]) {
  const reads: Array<Promise<{ error: unknown }>> = []
  for (const at of moments) {
    await vi.advanceTimersByTimeAsync(at - (Date.now() - NOW))
    reads.push(Promise.resolve(chatDb.rpc('list_rosters', { p_chat_ids: ['g1'] })) as never) // a builder sends once awaited
  }
  await vi.advanceTimersByTimeAsync(10_000)
  return Promise.all(reads)
}

function expectRenewedOnceAndAllAnswered(answers: Array<{ error: unknown }>) {
  expect(seen.filter(request => request.path === '/auth/v1/token')).toHaveLength(1)
  expect(answers.map(answer => answer.error)).toEqual(answers.map(() => null))
  // A read refused with the old sign-in went again once, with the new one: each read has exactly one answer with it.
  expect(seen.filter(request => request.path.startsWith('/rest/') && !request.old && request.status === 200)).toHaveLength(answers.length)
}

it('started with an expired sign-in: renewed once, every read answered', async () => {
  refused = new Map([[EXPIRED, 0]])
  const { chatDb } = await start(EXPIRED)
  // Before the renewal is out, while it is, after it came but before it is stored, and after.
  expectRenewedOnceAndAllAnswered(await readAt(chatDb, [10, 200, 350, 500, 900, 1_400, 1_900, 2_300]))
})

it('the sign-in expires while the app runs: renewed once, every read answered', async () => {
  refused = new Map([[LIVE, 60_000]])
  const { chatDb } = await start(LIVE)
  // Back after a long idle the server refuses it, before this machine's clock says so.
  expectRenewedOnceAndAllAnswered(await readAt(chatDb, [60_010, 60_100, 60_300, 60_500, 61_000, 61_500, 62_000]))
})
