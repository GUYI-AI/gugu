// @vitest-environment jsdom
// One sign-out per login: nothing of the account is touched before it goes through, and a login since signs out on its own.
import type { Session, User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionCoordinator, type SessionCoordinatorDeps } from '../../../../apps/desktop/src/lib/sessionCoordinator'
import { ingestMessages } from '../../../../apps/desktop/src/lib/messageIngest'
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: vi.fn(async () => []) }))
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
const stops: (() => void)[] = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); followRendererSession('SIGNED_OUT', null); queryClient.clear(); vi.mocked(ingestMessages).mockReset().mockResolvedValue([]) })
const a = { access_token: 'access-a', refresh_token: 'refresh-a', token_type: 'bearer', expires_in: 3600,
  user: { id: 'account-a', aud: 'authenticated', role: 'authenticated', email: 'a@example.test', user_metadata: {}, app_metadata: {}, created_at: '2026-01-01' } } as Session
function harness(over: Partial<SessionCoordinatorDeps> = {}) {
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
    ...over,
  }
  const coordinator = new SessionCoordinator(deps); stops.push(coordinator.start())
  return { coordinator, sequence, state, login: () => coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), a) }
}
const announced = (sequence: string[]) => sequence.filter(step => step !== 'SIGNED_IN' && step !== 'INITIAL_SESSION')

// The persisted session stays until the sign-out goes through: a quit before it loses nothing.
it('touches nothing ahead of a sign-out that fails', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const h = harness({ signOut: async () => ({ error: new Error('network down') }) })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.logout()).rejects.toThrow('network down')
  expect(announced(h.sequence)).toEqual(['prepare', 'SESSION_RESTORED_AFTER_LOGOUT_FAILURE'])
  expect(h.state.persisted).toEqual(a)
  expect(ingestMessages).not.toHaveBeenCalled()
  error.mockRestore()
})

it('clears the window\'s own message store', async () => {
  const h = harness()
  await h.login()
  await h.coordinator.logout()
  expect(ingestMessages).toHaveBeenCalledWith('account-a', 'clear')
})

// Signed out here — the anonymous state published — while its mirror clear still waits, the same account signed in again
// is another login: its sign-out runs on its own instead of answering with the one before.
it('signs a login out on its own while the sign-out before it still clears', async () => {
  let signOuts = 0
  const h = harness({ signOut: async () => { signOuts++; return { error: null } }, clearMirror: () => new Promise(() => {}) })
  await h.login()
  void h.coordinator.logout()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null }))
  void h.login()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().session?.user.id).toBe('account-a'))
  void h.coordinator.logout()
  await vi.waitFor(() => expect(signOuts).toBe(2))
})
