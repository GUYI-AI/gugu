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
/** Whether the refresh token is still taken; 'unavailable': the sign-in service answers 503. */
let renewal: 'ok' | 'revoked' | 'unavailable' = 'ok'
/** How many renewals get no answer before one does (the network not yet back). */
let renewalDrops = 0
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
  renewalDrops = 0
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
    if (url.pathname === '/auth/v1/token' && renewalDrops > 0) {
      renewalDrops -= 1
      note(0)
      return new Promise<Response>((_resolve, reject) => setTimeout(() => reject(new TypeError('Failed to fetch')), 300))
    }
    if (url.pathname === '/auth/v1/token') {
      return later(300, () => {
        if (renewal === 'unavailable') return new Response('unavailable', { status: note(503) })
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
  setAccessTokenOwner({ usable: (sent, gaveUp) => coordinator.usableAccessToken(sent, gaveUp), rejected: (rejected, gaveUp) => coordinator.recoverRejectedAccessToken(rejected, false, gaveUp) })
  stopCoordinator = coordinator.start()
  return { chatDb, coordinator }
}

/** The deadlines' own clock on the fake one, like every other timer here. */
function fakeDeadlines() {
  return vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms)
    return controller.signal
  })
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

it('woken before the network is back: the renewal fails and waits its turn; a read meanwhile waits for it and goes with the new one', async () => {
  const SHORT = jwt(Math.floor(NOW / 1000) + 600, 'short')
  refused = new Map([[SHORT, 600_000]])
  const { chatDb } = await start(SHORT)
  await vi.advanceTimersByTimeAsync(1_000)
  renewalDrops = 3
  vi.setSystemTime(NOW + 3_600_000)
  const back = Date.now() - NOW
  // As the renewal first goes, and while each retry waits its turn (1, 2, 5 s).
  const answers = await readAt(chatDb, [back + 10, back + 800, back + 2_500, back + 6_000])
  expect({ renewals: renewals(), errors: answers.map(answer => answer.error).filter(Boolean), refused: rest().filter(request => request.status === 401).length, answered: rest().length })
    .toEqual({ renewals: 4, errors: [], refused: 0, answered: answers.length })
})

it('no renewal within a read\'s deadline: it ends as a timeout that reads as a lost connection, nothing sent with the old one', async () => {
  refused = new Map([[EXPIRED, 0]])
  renewalDrops = Infinity
  const deadline = fakeDeadlines()
  const { chatDb } = await start(EXPIRED)
  const read = Promise.resolve(chatDb.rpc('list_rosters', { p_chat_ids: ['g1'] })) as Promise<{ error: { message: string } }>
  await vi.advanceTimersByTimeAsync(31_000)
  const { messageForUser } = await import('@/lib/userFacingError')
  const { i18n } = await import('@/i18n/runtime')
  const { error } = await read
  deadline.mockRestore()
  expect({ sent: rest().length, said: messageForUser(new Error(error.message)) }).toEqual({ sent: 0, said: i18n.t('errors.offline', { ns: 'common' }) })
})

it('the identity check refused once while renewals fail: who I am is read again on its own clock, not after a renewal', async () => {
  refused = new Map()
  userRefusals = 1
  renewal = 'unavailable'
  const { coordinator } = await start(LIVE)
  await vi.advanceTimersByTimeAsync(5_000)
  const user = coordinator.getSnapshot().user
  expect({ nickname: user?.nickname, pending: user?.identityPending ?? false }).toEqual({ nickname: 'A', pending: false })
})

it('reads that gave up during an outage leave nothing listening', async () => {
  refused = new Map([[EXPIRED, 0]])
  renewalDrops = Infinity
  const deadline = fakeDeadlines()
  const { chatDb, coordinator } = await start(EXPIRED)
  const listening = () => (coordinator as unknown as { listeners: Set<unknown> }).listeners.size
  await vi.advanceTimersByTimeAsync(5_000)
  const before = listening()
  const reads = Array.from({ length: 100 }, () => Promise.resolve(chatDb.rpc('list_rosters', { p_chat_ids: ['g1'] })) as Promise<{ error: unknown }>)
  await vi.advanceTimersByTimeAsync(31_000)
  const failed = (await Promise.all(reads)).filter(read => read.error).length
  deadline.mockRestore()
  expect({ failed, left: listening() - before }).toEqual({ failed: 100, left: 0 })
})

it.each(['storage/v1/object/files/a', 'functions/v1/work'])('%s waits 30 s for a renewal at the most, and is not sent with the old pass', async path => {
  refused = new Map([[EXPIRED, 0]])
  renewalDrops = Infinity
  const deadline = fakeDeadlines()
  await start(EXPIRED)
  const { authBoundedFetch } = await import('../../../../apps/desktop/src/lib/account/authBoundedFetch')
  const { getSupabaseUrl } = await import('@gugu/core/cloud/config')
  let ended: string | null = null
  void authBoundedFetch(`${getSupabaseUrl()}/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${EXPIRED}` } })
    .then(() => { ended = 'sent' }, (error: Error) => { ended = error.name })
  await vi.advanceTimersByTimeAsync(29_000)
  const early = ended
  await vi.advanceTimersByTimeAsync(2_000)
  deadline.mockRestore()
  expect({ early, ended, sent: seen.filter(request => request.path === `/${path}`).length }).toEqual({ early: null, ended: 'TimeoutError', sent: 0 })
})

it('the 30 s are for the wait alone: a file transfer that takes longer is not cut off by them', async () => {
  refused = new Map()
  const deadline = fakeDeadlines()
  await start(LIVE)
  const { authBoundedFetch } = await import('../../../../apps/desktop/src/lib/account/authBoundedFetch')
  const { getSupabaseUrl } = await import('@gugu/core/cloud/config')
  let dispatched: AbortSignal | undefined
  // A transport of its own: the product's has a time limit on the answer, which is not what is asked about here.
  void authBoundedFetch(`${getSupabaseUrl()}/storage/v1/object/files/a`, { method: 'POST', headers: { Authorization: `Bearer ${LIVE}` } },
    (_input, init) => { dispatched = init!.signal!; return new Promise<Response>(() => {}) })
  await vi.advanceTimersByTimeAsync(91_000)
  deadline.mockRestore()
  expect(dispatched?.aborted).toBe(false)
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
