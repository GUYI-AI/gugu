// @vitest-environment jsdom
// SPEC scene 17: the sign-in has expired, when the app starts or while it runs. It is renewed once, before anything is read
// with it: a read that comes meanwhile waits and goes with the new one, so none is refused (@@@credential-first). One the
// server refuses all the same (revoked early) goes again with the new one, once. The renewed sign-in is stored before it
// is handed out (measured about 1.5 s on a cold start); what comes in between joins that renewal, it does not start
// another with the spent refresh token. A renewal that cannot be had ends the sign-in: the reads waiting end with it.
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
/** Whether the refresh token is still taken. */
let renewal: 'ok' | 'revoked' = 'ok'
/** How long reading who I am takes (a REST read of my identity row, up to its 15 s budget on a slow link). */
let identityReadMs = 0
/** How many identity checks (/auth/v1/user) the server refuses before it answers again, and how often who I am was read. */
let userRefusals = 0
let identityReads = 0
let stopCoordinator = () => {}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  seen = []
  renewal = 'ok'
  identityReadMs = 0
  userRefusals = 0
  identityReads = 0
  window.localStorage.clear()
  const later = <T>(ms: number, value: () => T) => new Promise<T>(resolve => setTimeout(() => resolve(value()), ms))
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const bearer = new Headers(init?.headers).get('Authorization')?.slice('Bearer '.length) ?? ''
    const old = (refused.get(bearer) ?? Infinity) <= Date.now() - NOW
    const note = (status: number) => { seen.push({ path: url.pathname, at: Date.now() - NOW, old, status }); return status }
    if (url.pathname === '/auth/v1/token') {
      return later(300, () => {
        if (renewal === 'revoked') return Response.json({ code: 'refresh_token_not_found', error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' }, { status: note(400) })
        note(200)
        const exp = Math.floor(Date.now() / 1000) + 3600
        return Response.json({ access_token: jwt(exp, 'new'), refresh_token: 'refresh-b', token_type: 'bearer', expires_in: 3600, expires_at: exp, user })
      })
    }
    if (url.pathname === '/auth/v1/user' && userRefusals > 0) {
      userRefusals -= 1
      return later(300, () => Response.json({ code: 'bad_jwt', error_code: 'bad_jwt', msg: 'invalid JWT' }, { status: note(401) }))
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
  const { setAccessTokenOwner } = await import('../../../../apps/desktop/src/lib/account/authBoundedFetch')
  const coordinator = new SessionCoordinator({
    getSession: () => supabase.auth.getSession(),
    getUser: (accessToken) => supabase.auth.getUser(accessToken),
    refreshSession: (value) => refreshSessionOnce(value.refresh_token),
    restoreSession: (value) => supabase.auth.setSession(value),
    onAuthStateChange: (listener) => supabase.auth.onAuthStateChange((event, value) => listener(event, value)),
    signOut: async () => ({ error: null }),
    hydrateUser: (value) => { identityReads += 1; return new Promise(resolve => setTimeout(() => resolve({ id: value.id, email: value.email ?? '', nickname: 'A', bio: null }), identityReadMs)) },
    publishSession: publishRendererSession,
    writeMirror: async () => {},
    clearMirror: async () => {},
    loadPersistedSession: async () => mainAuthSessionStorage.storage.getItem(MAIN_AUTH_STORAGE_KEY),
    getPersistedSessionState: () => mainAuthSessionStorage.getState(),
    commitPersistedSession: (value, signal) => new Promise(resolve => setTimeout(resolve, 1_500)).then(() => mainAuthSessionStorage.commit(value, signal)),
    clearPersistedSession: (value, signal) => mainAuthSessionStorage.remove(value, signal),
    subscribeResume: () => () => {},
  })
  setAccessTokenOwner({ usable: sent => coordinator.usableAccessToken(sent), rejected: rejected => coordinator.recoverRejectedAccessToken(rejected) })
  stopCoordinator = coordinator.start()
  return { chatDb, coordinator }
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

const renewals = () => seen.filter(request => request.path === '/auth/v1/token').length
const rest = () => seen.filter(request => request.path.startsWith('/rest/'))

it('started with an expired sign-in: renewed once, then read; none refused, every read answered', async () => {
  refused = new Map([[EXPIRED, 0]])
  const { chatDb } = await start(EXPIRED)
  // Before the renewal is out, while it is, after it came but before it is stored, and after.
  const answers = await readAt(chatDb, [10, 200, 350, 500, 900, 1_400, 1_900, 2_300])
  expect({ renewals: renewals(), errors: answers.filter(answer => answer.error).length, refused: rest().filter(request => request.status === 401).length, answered: rest().length })
    .toEqual({ renewals: 1, errors: 0, refused: 0, answered: answers.length })
})

it('the sign-in expired while the machine slept: renewed once on the way back, then read; none refused', async () => {
  const SHORT = jwt(Math.floor(NOW / 1000) + 600, 'short')
  refused = new Map([[SHORT, 600_000]])
  const { chatDb } = await start(SHORT)
  await vi.advanceTimersByTimeAsync(1_000)
  vi.setSystemTime(NOW + 3_600_000) // asleep for an hour: no timer ran meanwhile
  const back = Date.now() - NOW
  const answers = await readAt(chatDb, [back + 10, back + 200, back + 500])
  expect({ renewals: renewals(), errors: answers.filter(answer => answer.error).length, refused: rest().filter(request => request.status === 401).length, answered: rest().length })
    .toEqual({ renewals: 1, errors: 0, refused: 0, answered: answers.length })
})

it('refused by the server before this machine\'s clock says so (revoked early): renewed once, every read answered with the new one', async () => {
  refused = new Map([[LIVE, 60_000]])
  const { chatDb } = await start(LIVE)
  const answers = await readAt(chatDb, [60_010, 60_100, 60_300, 60_500, 61_000, 61_500, 62_000])
  expect(renewals()).toBe(1)
  expect(answers.map(answer => answer.error)).toEqual(answers.map(() => null))
  // A read refused with the old sign-in went again once, with the new one: each read has exactly one answer with it.
  expect(rest().filter(request => !request.old && request.status === 200)).toHaveLength(answers.length)
})

it('started with an expired sign-in whose renewal is refused: the waiting reads end with the sign-in, nothing sent with it', async () => {
  refused = new Map([[EXPIRED, 0]])
  renewal = 'revoked'
  const { chatDb, coordinator } = await start(EXPIRED)
  const answers = await readAt(chatDb, [10, 200, 500])
  expect({ renewals: renewals(), sent: rest().length, status: coordinator.getSnapshot().status, settled: answers.length,
    ended: answers.every(answer => /AbortError/.test(String((answer.error as { message?: string } | null)?.message))) })
    .toEqual({ renewals: 1, sent: 0, status: 'expired', settled: 3, ended: true })
})

it('started with a live sign-in and read during the restore: not renewed, and who I am is read', async () => {
  refused = new Map()
  const { chatDb, coordinator } = await start(LIVE)
  const answers = await readAt(chatDb, [10])
  const user = coordinator.getSnapshot().user
  expect({ renewals: renewals(), errors: answers.filter(answer => answer.error).length, nickname: user?.nickname, pending: user?.identityPending ?? false })
    .toEqual({ renewals: 0, errors: 0, nickname: 'A', pending: false })
})

it('started with a sign-in about to expire and a slow read of who I am: the renewal on the coordinator\'s timer lands meanwhile, and who I am is still read', async () => {
  refused = new Map()
  identityReadMs = 3_000
  const { coordinator } = await start(jwt(Math.floor(NOW / 1000) + 100, 'soon'))
  await vi.advanceTimersByTimeAsync(20_000)
  const user = coordinator.getSnapshot().user
  expect({ renewals: renewals(), nickname: user?.nickname, pending: user?.identityPending ?? false }).toEqual({ renewals: 1, nickname: 'A', pending: false })
})

it('the same, with a read during the restore: renewed once, and who I am is still read', async () => {
  refused = new Map()
  identityReadMs = 3_000
  const { chatDb, coordinator } = await start(jwt(Math.floor(NOW / 1000) + 100, 'soon'))
  await readAt(chatDb, [10])
  await vi.advanceTimersByTimeAsync(20_000)
  const user = coordinator.getSnapshot().user
  expect({ renewals: renewals(), nickname: user?.nickname, pending: user?.identityPending ?? false }).toEqual({ renewals: 1, nickname: 'A', pending: false })
})

it('the identity check refused once at the start: renewed once, and who I am is read once', async () => {
  refused = new Map()
  userRefusals = 1
  const { coordinator } = await start(LIVE)
  await vi.advanceTimersByTimeAsync(9_000)
  expect({ renewals: renewals(), identityReads, pending: coordinator.getSnapshot().user?.identityPending ?? false })
    .toEqual({ renewals: 1, identityReads: 1, pending: false })
})

it('the identity check refused three times at the start: renewed once, the rest waits on the backoff (no renewal storm)', async () => {
  refused = new Map()
  userRefusals = 3
  await start(LIVE)
  await vi.advanceTimersByTimeAsync(9_000)
  expect(renewals()).toBe(1)
})
