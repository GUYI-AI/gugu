// @vitest-environment jsdom
// Accounts in their own processes: main decides a sign-out before the window announces it, and once decided it is
// one-way (process mode only; a window whose main has nothing to decide keeps the old restore-on-failure path).
import type { Session, User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionCoordinator, type SessionCoordinatorDeps } from '../../../../apps/desktop/src/lib/sessionCoordinator'
import { ingestMessages } from '../../../../apps/desktop/src/lib/messageIngest'
// The window's message store: in process mode it is the account process's, and that process has left (or the window
// has no handler for it at all) — a clear of it fails.
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: vi.fn(async () => []) }))
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
const stops: (() => void)[] = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); followRendererSession('SIGNED_OUT', null); queryClient.clear() })
const a = { access_token: 'access-a', refresh_token: 'refresh-a', token_type: 'bearer', expires_in: 3600,
  user: { id: 'account-a', aud: 'authenticated', role: 'authenticated', email: 'a@example.test', user_metadata: {}, app_metadata: {}, created_at: '2026-01-01' } } as Session
function harness(over: Partial<SessionCoordinatorDeps>) {
  const sequence: string[] = []
  const deps: SessionCoordinatorDeps = {
    getSession: () => new Promise(() => {}), getUser: async () => ({ data: { user: a.user }, error: null }),
    refreshSession: async () => ({ data: { session: a }, error: null }), restoreSession: async () => ({ data: { session: a }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => { sequence.push('server-sign-out'); return { error: null } },
    hydrateUser: async (user: User) => ({ id: user.id, email: user.email!, nickname: 'A', bio: null, accountKind: 'personal' }),
    publishSession: vi.fn((event: string) => { sequence.push(event) }), writeMirror: vi.fn(async () => {}),
    clearMirror: async () => { sequence.push('clear-mirror') },
    loadPersistedSession: async () => {}, getPersistedSessionState: () => ({ bootCandidate: null, warning: null }),
    commitPersistedSession: vi.fn(async () => {}), clearPersistedSession: async () => {}, subscribeResume: () => () => {},
    prepareSignOut: async () => { sequence.push('prepare') },
    ...over,
  }
  const coordinator = new SessionCoordinator(deps); stops.push(coordinator.start())
  return { coordinator, sequence, login: () => coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), a) }
}
afterEach(() => { vi.mocked(ingestMessages).mockReset().mockResolvedValue([]) })
const announced = (sequence: string[]) => sequence.filter(step => step !== 'SIGNED_IN' && step !== 'INITIAL_SESSION')

it('decides the sign-out in main, for the account leaving, before anything is announced', async () => {
  const commits: string[] = []
  const h = harness({ commitSignOut: async owner => { commits.push(owner); h.sequence.push('main-commit'); return true } })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
  expect(commits).toEqual(['account-a'])
  expect(announced(h.sequence)).toEqual(['prepare', 'main-commit', 'server-sign-out', 'SIGNED_OUT', 'clear-mirror'])
})

it('stays signed in, with the error, announcing nothing, when main cannot decide the sign-out', async () => {
  const h = harness({ commitSignOut: async () => { throw new Error('sign-out record not written') } })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).rejects.toThrow('sign-out record not written')
  expect(announced(h.sequence)).toEqual(['prepare'])
  expect(h.coordinator.getSnapshot().session).toEqual(a)
})

it('finishes the sign-out here once main decided it, even when the server does not revoke the session', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const h = harness({ commitSignOut: async () => true, signOut: async () => ({ error: new Error('network down') }) })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
  expect(announced(h.sequence)).toEqual(['prepare', 'SIGNED_OUT', 'clear-mirror'])
  expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null, error: expect.objectContaining({ message: 'network down' }) })
  expect(error).toHaveBeenCalledWith(expect.stringContaining('did not revoke'), expect.anything())
  error.mockRestore()
})

it('keeps the account when the server refuses and main had nothing to decide', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const h = harness({ commitSignOut: async () => false, signOut: async () => ({ error: new Error('network down') }) })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).rejects.toThrow('network down')
  expect(announced(h.sequence)).toEqual(['prepare', 'SESSION_RESTORED_AFTER_LOGOUT_FAILURE'])
  error.mockRestore()
})

it('leaves the account\'s message store to its process once main decided the sign-out, and still signs out', async () => {
  vi.mocked(ingestMessages).mockRejectedValue(new Error("No handler registered for 'imMessages.clearAccount'"))
  const h = harness({ commitSignOut: async () => true })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
  expect(announced(h.sequence)).toEqual(['prepare', 'server-sign-out', 'SIGNED_OUT', 'clear-mirror'])
  expect(ingestMessages).not.toHaveBeenCalledWith('account-a', 'clear')
})

it('clears the window\'s own message store when main had nothing to decide', async () => {
  const h = harness({ commitSignOut: async () => false })
  await h.login()
  await h.coordinator.logout()
  expect(ingestMessages).toHaveBeenCalledWith('account-a', 'clear')
})
