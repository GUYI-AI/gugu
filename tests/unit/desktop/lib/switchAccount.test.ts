// @vitest-environment jsdom
// Accounts in their own processes (design §1): a switch hands the page the sign-in the window keeps for the other account
// (account-process/page-sign-ins.ts), taken as a sign-in is — no reload — and signs the account shown before out in no way:
// no sign-out decided in main, no server revoke, no cleared mirror.
import type { Session, User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionCoordinator, type SessionCoordinatorDeps } from '../../../../apps/desktop/src/lib/sessionCoordinator'
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: vi.fn(async () => []) }))
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
const stops: (() => void)[] = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); followRendererSession('SIGNED_OUT', null); queryClient.clear() })
const session = (id: string): Session => ({ access_token: `access-${id}`, refresh_token: `refresh-${id}`, token_type: 'bearer', expires_in: 3600,
  user: { id, aud: 'authenticated', role: 'authenticated', email: `${id}@example.test`, user_metadata: {}, app_metadata: {}, created_at: '2026-01-01' } } as Session)
const a = session('account-a'), b = session('account-b')

function harness(over: Partial<SessionCoordinatorDeps> = {}) {
  const sequence: string[] = []
  const deps: SessionCoordinatorDeps = {
    getSession: () => new Promise(() => {}),
    getUser: async (token: string) => ({ data: { user: token === b.access_token ? b.user : a.user }, error: null }),
    refreshSession: vi.fn(async () => ({ data: { session: a }, error: null })),
    restoreSession: vi.fn(async (tokens: { access_token: string }) => ({ data: { session: tokens.access_token === b.access_token ? b : null }, error: null })),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => { sequence.push('server-sign-out'); return { error: null } },
    hydrateUser: async (user: User) => ({ id: user.id, email: user.email!, nickname: user.id, bio: null, accountKind: 'personal' }),
    publishSession: vi.fn(), writeMirror: vi.fn(async (next: Session) => { sequence.push(`mirror ${next.user.id}`) }),
    clearMirror: async () => { sequence.push('clear-mirror') },
    loadPersistedSession: async () => {}, getPersistedSessionState: () => ({ bootCandidate: null, warning: null }),
    commitPersistedSession: vi.fn(async () => {}), clearPersistedSession: async () => { sequence.push('persisted-removed') },
    subscribeResume: () => () => {},
    decidedSignOut: { commit: async () => { sequence.push('main-commit'); return { cleanupFailed: null } }, revoke: async () => { sequence.push('server-revoke'); return { error: null } } },
    openPageSignIn: vi.fn(async (id: string) => id === 'account-b' ? { access_token: b.access_token, refresh_token: b.refresh_token } : null),
    ...over,
  }
  const coordinator = new SessionCoordinator(deps); stops.push(coordinator.start())
  return { coordinator, deps, sequence, login: () => coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), a) }
}

it('shows the other account with the sign-in the window keeps for it, signing the one before out in no way', async () => {
  const h = harness()
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.switchAccount('account-b')).resolves.toBe('switched')
  expect(h.deps.restoreSession).toHaveBeenCalledExactlyOnceWith({ access_token: b.access_token, refresh_token: b.refresh_token })
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().user?.id).toBe('account-b'))
  expect(h.sequence).toContain('mirror account-b')
  expect(h.sequence.filter(step => ['main-commit', 'server-revoke', 'server-sign-out', 'clear-mirror', 'persisted-removed'].includes(step))).toEqual([])
})

it('answers needs-sign-in, staying on the account shown, when the window keeps none, it no longer renews, or it is another account', async () => {
  const h = harness()
  await h.login()
  await expect(h.coordinator.switchAccount('account-c')).resolves.toBe('needs-sign-in')
  vi.mocked(h.deps.restoreSession).mockResolvedValueOnce({ data: { session: null }, error: new Error('Invalid Refresh Token: Already Used') })
  await expect(h.coordinator.switchAccount('account-b')).resolves.toBe('needs-sign-in')
  vi.mocked(h.deps.openPageSignIn!).mockResolvedValueOnce({ access_token: b.access_token, refresh_token: b.refresh_token })
  await expect(h.coordinator.switchAccount('account-x')).resolves.toBe('needs-sign-in')
  expect(h.coordinator.getSnapshot().user?.id).toBe('account-a')
})

it('refuses where accounts run in the window: there is nothing to switch to', async () => {
  const h = harness({ openPageSignIn: undefined })
  await h.login()
  await expect(h.coordinator.switchAccount('account-b')).rejects.toThrow('their own processes')
})
