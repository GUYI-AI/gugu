// @vitest-environment jsdom
// Accounts in their own processes: a sign-out is one local commit for the account — its persisted session goes and main
// decides — before the window announces anything, and nothing brings the account back after it (process mode only: a
// window without account processes has no decidedSignOut and keeps the ordinary sign-out, touching nothing ahead of it).
import type { Session, User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionCoordinator, type SessionCoordinatorDeps } from '../../../../apps/desktop/src/lib/sessionCoordinator'
import { ingestMessages } from '../../../../apps/desktop/src/lib/messageIngest'
// The window's message store: in process mode it is the account process's, and that process has left — a clear fails.
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: vi.fn(async () => []) }))
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
const stops: (() => void)[] = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); followRendererSession('SIGNED_OUT', null); queryClient.clear(); vi.mocked(ingestMessages).mockReset().mockResolvedValue([]) })
const a = { access_token: 'access-a', refresh_token: 'refresh-a', token_type: 'bearer', expires_in: 3600,
  user: { id: 'account-a', aud: 'authenticated', role: 'authenticated', email: 'a@example.test', user_metadata: {}, app_metadata: {}, created_at: '2026-01-01' } } as Session
type Decision = { cleanupFailed: string | null }
const decidedClean: Decision = { cleanupFailed: null }
function harness(decided: { commit?: (owner: string) => Promise<Decision>; revoke?: () => Promise<{ error: unknown }> }, over: Partial<SessionCoordinatorDeps> = {}) {
  const sequence: string[] = []
  const state = { persisted: null as Session | null, listener: null as ((event: string, session: Session | null) => void) | null }
  const deps: SessionCoordinatorDeps = {
    getSession: () => new Promise(() => {}), getUser: async () => ({ data: { user: a.user }, error: null }),
    refreshSession: vi.fn(async () => ({ data: { session: a }, error: null })), restoreSession: vi.fn(async () => ({ data: { session: a }, error: null })),
    onAuthStateChange: (listener) => { state.listener = listener; return { data: { subscription: { unsubscribe() {} } } } },
    signOut: async () => { sequence.push('server-sign-out'); return { error: null } },
    hydrateUser: async (user: User) => ({ id: user.id, email: user.email!, nickname: 'A', bio: null, accountKind: 'personal' }),
    publishSession: vi.fn((event: string) => { sequence.push(event) }), writeMirror: vi.fn(async () => {}),
    clearMirror: async () => { sequence.push('clear-mirror') },
    loadPersistedSession: async () => {}, getPersistedSessionState: () => ({ bootCandidate: null, warning: null }),
    commitPersistedSession: vi.fn(async (session: Session) => { state.persisted = session }),
    clearPersistedSession: async () => { if (state.persisted) sequence.push('persisted-removed'); state.persisted = null },
    subscribeResume: () => () => {},
    prepareSignOut: async () => { sequence.push('prepare') },
    decidedSignOut: {
      commit: decided.commit ?? (async () => { sequence.push('main-commit'); return decidedClean }),
      revoke: decided.revoke ?? (async () => { sequence.push('server-revoke'); return { error: null } }),
    },
    ...over,
  }
  const coordinator = new SessionCoordinator(deps); stops.push(coordinator.start())
  return { coordinator, sequence, state, login: () => coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), a) }
}
const announced = (sequence: string[]) => sequence.filter(step => step !== 'SIGNED_IN' && step !== 'INITIAL_SESSION')

it('commits the sign-out for the account leaving — its persisted session gone, main decided — before anything is announced', async () => {
  const commits: string[] = []
  const h = harness({ commit: async owner => { commits.push(owner); h.sequence.push('main-commit'); return decidedClean } })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
  expect(commits).toEqual(['account-a'])
  // Main removed the mirror with its decision: nothing clears it a second time.
  expect(announced(h.sequence)).toEqual(['prepare', 'persisted-removed', 'main-commit', 'SIGNED_OUT', 'server-revoke'])
  // The account's message store is its process's; only this window's message windows go.
  expect(ingestMessages).not.toHaveBeenCalledWith('account-a', 'clear')
})

it('stays signed in, with the error and its persisted session, announcing nothing, when main cannot decide', async () => {
  const h = harness({ commit: async () => { throw new Error('sign-out record not written') } })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).rejects.toThrow('sign-out record not written')
  expect(announced(h.sequence)).toEqual(['prepare', 'persisted-removed'])
  expect(h.state.persisted).toEqual(a)
  expect(h.coordinator.getSnapshot().session).toEqual(a)
})

// Review (round 6): once committed nothing replays the account — no persisted copy for a restart, and a renewal landing
// while the server's revoke hangs is not taken.
it('leaves nothing to bring the account back once committed, while the server revoke still hangs', async () => {
  const h = harness({ revoke: () => new Promise(() => {}) })
  await h.login(); h.sequence.length = 0
  void h.coordinator.logout()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null }))
  expect(h.state.persisted).toBeNull()
  h.state.listener!('TOKEN_REFRESHED', a)
  h.state.listener!('USER_UPDATED', a)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(h.coordinator.getSnapshot().session).toBeNull()
  expect(h.state.persisted).toBeNull()
})

it('finishes the sign-out once main decided it, even when the server does not revoke the session', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const h = harness({ revoke: async () => ({ error: new Error('network down') }) })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
  expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null, error: expect.objectContaining({ message: 'network down' }) })
  expect(error).toHaveBeenCalledWith(expect.stringContaining('did not revoke'), expect.anything())
  error.mockRestore()
})

// Review (round 7): without account processes there is no decision in main, and the way is chosen before anything is
// touched: the persisted session stays until the ordinary sign-out goes through (a quit before it loses nothing).
it('keeps the ordinary sign-out, touching nothing ahead of it, where main decides nothing', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const h = harness({}, { decidedSignOut: undefined, signOut: async () => ({ error: new Error('network down') }) })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).rejects.toThrow('network down')
  expect(announced(h.sequence)).toEqual(['prepare', 'SESSION_RESTORED_AFTER_LOGOUT_FAILURE'])
  expect(h.state.persisted).toEqual(a)
  expect(ingestMessages).not.toHaveBeenCalled()
  error.mockRestore()
})

it('clears the window\'s own message store in the ordinary sign-out', async () => {
  const h = harness({}, { decidedSignOut: undefined })
  await h.login()
  await h.coordinator.logout()
  expect(ingestMessages).toHaveBeenCalledWith('account-a', 'clear')
})

// Review (round 7): from the commit's start the sign-in neither renews nor publishes — a renewal asked for or landing
// while main decides persists nothing, pushes no mirror and announces nothing.
it('renews and publishes nothing of the account while main decides its sign-out', async () => {
  let decide!: (decision: Decision) => void
  const h = harness({ commit: () => new Promise<Decision>((resolve) => { decide = resolve }) })
  await h.login(); h.sequence.length = 0
  const persisted = vi.mocked(h.coordinator['deps'].commitPersistedSession)
  const mirror = vi.mocked(h.coordinator['deps'].writeMirror)
  persisted.mockClear(); mirror.mockClear()
  const out = h.coordinator.logout()
  await vi.waitFor(() => expect(decide).toBeTypeOf('function'))
  const refreshSession = vi.mocked(h.coordinator['deps'].refreshSession)
  const restoreSession = vi.mocked(h.coordinator['deps'].restoreSession)
  refreshSession.mockClear(); restoreSession.mockClear()
  // Asked to renew: no call at all (it would use up the refresh token the account keeps if main refuses).
  await h.coordinator.refresh()
  expect(refreshSession).not.toHaveBeenCalled()
  // auth-js telling of the same session renewed, or of it signed out: neither taken, nor recovered from.
  h.state.listener!('TOKEN_REFRESHED', a)
  h.state.listener!('SIGNED_OUT', null)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(refreshSession).not.toHaveBeenCalled()
  expect(restoreSession).not.toHaveBeenCalled()
  expect(persisted).not.toHaveBeenCalled()
  expect(mirror).not.toHaveBeenCalled()
  expect(announced(h.sequence)).toEqual(['prepare', 'persisted-removed'])
  decide(decidedClean)
  await expect(out).resolves.toEqual({ success: true })
  expect(h.state.persisted).toBeNull()
  expect(persisted).not.toHaveBeenCalled()
})

// Review (round 7): a mirror main could not remove after deciding is cleanup still owed, never a sign-out undone: the
// window stays signed out and clears the mirror again.
it('stays signed out and clears the mirror again when main decided but could not remove it', async () => {
  const h = harness({ commit: async () => ({ cleanupFailed: 'EACCES' }) })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
  expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null })
  expect(h.state.persisted).toBeNull()
  // The second clear is queued behind the mirror's tail: it lands after the revoke is asked for.
  expect(announced(h.sequence)).toEqual(['prepare', 'persisted-removed', 'SIGNED_OUT', 'server-revoke', 'clear-mirror'])
})

// Review (round 8): a login has one sign-out decision. A second entry signing out (the account settings and the team
// invitation both do) while main decides the first joins it — it does not run a sign-out of its own, whose refusal put
// the old session back in the persisted copy for the next start to restore.
it('joins a sign-out already being decided instead of running a second one', async () => {
  let decide!: (decision: Decision) => void
  const commit = vi.fn(() => new Promise<Decision>((resolve) => { decide = resolve }))
  const h = harness({ commit })
  await h.login(); h.sequence.length = 0
  const first = h.coordinator.logout()
  await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce())
  const second = h.coordinator.logout()
  decide(decidedClean)
  await expect(Promise.all([first, second])).resolves.toEqual([{ success: true }, { success: true }])
  expect(commit).toHaveBeenCalledOnce()
  expect(h.state.persisted).toBeNull()
  expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null })
})

// Review (round 8): the mirror's writes and main's decision go through one channel: a write sent before the decision
// lands before it, so it cannot write the mirror back after main removed it.
it('decides only after the mirror write sent before it has landed', async () => {
  let landWrite!: () => void
  const h = harness({ commit: async () => { h.sequence.push('main-commit'); return decidedClean } }, {
    writeMirror: vi.fn(() => new Promise<void>((resolve) => { landWrite = () => { h.sequence.push('mirror-written'); resolve() } })),
  })
  void h.login()
  await vi.waitFor(() => expect(landWrite).toBeTypeOf('function'))
  h.sequence.length = 0
  const out = h.coordinator.logout()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(h.sequence).not.toContain('main-commit')
  landWrite()
  await expect(out).resolves.toEqual({ success: true })
  expect(h.sequence.indexOf('mirror-written')).toBeLessThan(h.sequence.indexOf('main-commit'))
})

// Review (round 8): no entry accepts a session while main decides the sign-out — the email-change confirmation hands its
// session straight to the interactive accept, and that is refused like any other.
it('accepts a session from no entry while main decides the sign-out', async () => {
  let decide!: (decision: Decision) => void
  const h = harness({ commit: () => new Promise<Decision>((resolve) => { decide = resolve }) })
  await h.login(); h.sequence.length = 0
  const persisted = vi.mocked(h.coordinator['deps'].commitPersistedSession)
  persisted.mockClear()
  const out = h.coordinator.logout()
  await vi.waitFor(() => expect(decide).toBeTypeOf('function'))
  const confirmed = { ...a, access_token: 'access-email-changed', refresh_token: 'refresh-email-changed' }
  await h.coordinator.acceptInteractiveSession(h.coordinator.beginInteractiveLogin(), confirmed)
  expect(persisted).not.toHaveBeenCalled()
  expect(announced(h.sequence)).toEqual(['prepare', 'persisted-removed'])
  decide(decidedClean)
  await expect(out).resolves.toEqual({ success: true })
  expect(h.state.persisted).toBeNull()
  expect(h.coordinator.getSnapshot().session).toBeNull()
})

const b = { ...a, access_token: 'access-b', refresh_token: 'refresh-b', user: { ...a.user, id: 'account-b', email: 'b@example.test' } } as Session
const whoever = { getUser: async (token: string) => ({ data: { user: token === b.access_token ? b.user : a.user }, error: null }) }

// Review (round 9): one sign-out covers its own login, until that login is signed out here — not the server's revoke
// after it. A login since (another account, or the same one again) signs out on its own, while A's revoke still hangs.
it('signs a later login out on its own while the sign-out before it still waits for the server', async () => {
  const commits: string[] = []
  const h = harness({ commit: async (owner) => { commits.push(owner); return decidedClean }, revoke: () => new Promise(() => {}) }, whoever)
  await h.login()
  void h.coordinator.logout()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null }))
  // The same account signed in again is another login: its sign-out is its own, not the one still waiting.
  await h.login()
  void h.coordinator.logout()
  await vi.waitFor(() => expect(commits).toEqual(['account-a', 'account-a']))
  await vi.waitFor(() => expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null }))
  await h.coordinator.acceptInteractiveSession(h.coordinator.beginInteractiveLogin(), b)
  expect(h.coordinator.getSnapshot().session?.user.id).toBe('account-b')
  void h.coordinator.logout()
  await vi.waitFor(() => expect(commits).toEqual(['account-a', 'account-a', 'account-b']))
})

// Review (round 9): the revoke of a login signed out before is reported in no snapshot of a login since.
it('keeps a late revoke failure of the login before out of the next login', async () => {
  let fail!: (error: unknown) => void
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const h = harness({ revoke: () => new Promise((resolve) => { fail = (e) => resolve({ error: e }) }) }, whoever)
  await h.login()
  const out = h.coordinator.logout()
  await vi.waitFor(() => expect(fail).toBeTypeOf('function'))
  await h.coordinator.acceptInteractiveSession(h.coordinator.beginInteractiveLogin(), b)
  fail(new Error('network down'))
  await out
  expect(h.coordinator.getSnapshot()).toMatchObject({ session: { user: { id: 'account-b' } }, error: null })
  error.mockRestore()
})

// Review (round 9): main refusing the decision fails the sign-out for its caller only; the mirror's queue goes on, and
// nothing is left unhandled.
it('leaves no unhandled rejection when main refuses the decision', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  try {
    const h = harness({ commit: async () => { throw new Error('sign-out record not written') } })
    await h.login()
    await expect(h.coordinator.logout()).rejects.toThrow('sign-out record not written')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(unhandled).toEqual([])
  } finally { process.off('unhandledRejection', onUnhandled) }
})

// Review (round 10): the ordinary sign-out (no account processes) is one per login too. Signed out here — the anonymous
// state published — while its mirror clear still waits, the same account signed in again is another login: its sign-out
// runs on its own instead of answering with the one before.
it('signs a login out on its own in a window without account processes while the sign-out before it still clears', async () => {
  let signOuts = 0
  const h = harness({}, { decidedSignOut: undefined, signOut: async () => { signOuts++; return { error: null } }, clearMirror: () => new Promise(() => {}) })
  await h.login()
  void h.coordinator.logout()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null }))
  void h.login()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().session?.user.id).toBe('account-a'))
  void h.coordinator.logout()
  await vi.waitFor(() => expect(signOuts).toBe(2))
})
