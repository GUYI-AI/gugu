// @vitest-environment jsdom
// Accounts in their own processes: a sign-out is one local commit for the account — its persisted session goes and main
// decides — before the window announces anything, and nothing brings the account back after it (process mode only; a
// window whose main has nothing to decide keeps the ordinary sign-out).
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
function harness(decided: { commit?: (owner: string) => Promise<boolean>; revoke?: () => Promise<{ error: unknown }> }, over: Partial<SessionCoordinatorDeps> = {}) {
  const sequence: string[] = []
  const state = { persisted: null as Session | null, listener: null as ((event: string, session: Session | null) => void) | null }
  const deps: SessionCoordinatorDeps = {
    getSession: () => new Promise(() => {}), getUser: async () => ({ data: { user: a.user }, error: null }),
    refreshSession: async () => ({ data: { session: a }, error: null }), restoreSession: async () => ({ data: { session: a }, error: null }),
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
      commit: decided.commit ?? (async () => { sequence.push('main-commit'); return true }),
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
  const h = harness({ commit: async owner => { commits.push(owner); h.sequence.push('main-commit'); return true } })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
  expect(commits).toEqual(['account-a'])
  expect(announced(h.sequence)).toEqual(['prepare', 'persisted-removed', 'main-commit', 'SIGNED_OUT', 'clear-mirror', 'server-revoke'])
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

it('keeps the ordinary sign-out when main had nothing to decide: the account is kept if the server refuses', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const h = harness({ commit: async () => false }, { signOut: async () => ({ error: new Error('network down') }) })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).rejects.toThrow('network down')
  expect(announced(h.sequence)).toEqual(['prepare', 'persisted-removed', 'SESSION_RESTORED_AFTER_LOGOUT_FAILURE'])
  expect(h.state.persisted).toEqual(a)
  expect(ingestMessages).not.toHaveBeenCalled()
  error.mockRestore()
})

it('clears the window\'s own message store in the ordinary sign-out', async () => {
  const h = harness({ commit: async () => false })
  await h.login()
  await h.coordinator.logout()
  expect(ingestMessages).toHaveBeenCalledWith('account-a', 'clear')
})
