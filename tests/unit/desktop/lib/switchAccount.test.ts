// @vitest-environment jsdom
// Accounts in their own processes (design §1): a switch hands the page the sign-in the window keeps for the other account
// (account-process/page-sign-ins.ts), taken as a sign-in is — no reload — and signs the account shown before out in no way:
// no sign-out decided in main, no server revoke, no cleared mirror.
import { AuthApiError, AuthRetryableFetchError, type Session, type User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountKeptError } from '../../../../apps/desktop/src/lib/accountKeptError'
import { SessionCoordinator, type SessionCoordinatorDeps } from '../../../../apps/desktop/src/lib/sessionCoordinator'
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: vi.fn(async () => []) }))
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
const stops: (() => void)[] = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); followRendererSession('SIGNED_OUT', null); queryClient.clear() })
const session = (id: string): Session => ({ access_token: `access-${id}`, refresh_token: `refresh-${id}`, token_type: 'bearer', expires_in: 3600,
  user: { id, aud: 'authenticated', role: 'authenticated', email: `${id}@example.test`, user_metadata: {}, app_metadata: {}, created_at: '2026-01-01' } } as Session)
const a = session('account-a'), b = session('account-b')
const dead = () => new AuthApiError('Invalid Refresh Token: Already Used', 400, 'refresh_token_already_used')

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
    pageSignIns: {
      open: vi.fn(async (id: string) => id === 'account-b' ? { access_token: b.access_token, refresh_token: b.refresh_token } : null),
      // The account's process grants a fresh one (design §2): none here unless a test says so.
      renew: vi.fn(async (): Promise<{ access_token: string; refresh_token: string }> => { throw new Error('its process cannot sign in either') }),
    },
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

it('takes a fresh sign-in from the account\'s process when the kept one no longer renews, asking no one to sign in', async () => {
  const h = harness()
  await h.login(); h.sequence.length = 0
  vi.mocked(h.deps.restoreSession).mockResolvedValueOnce({ data: { session: null }, error: dead() })
  vi.mocked(h.deps.pageSignIns!.renew).mockResolvedValueOnce({ access_token: b.access_token, refresh_token: 'fresh-refresh-b' })
  await expect(h.coordinator.switchAccount('account-b')).resolves.toBe('switched')
  expect(h.deps.pageSignIns!.renew).toHaveBeenCalledExactlyOnceWith('account-b')
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().user?.id).toBe('account-b'))
})

it('answers needs-sign-in, staying on the account shown, only when the account\'s process cannot sign in either', async () => {
  const h = harness()
  await h.login()
  // Nothing kept and no process to grant one.
  await expect(h.coordinator.switchAccount('account-c')).resolves.toBe('needs-sign-in')
  // The kept one no longer renews and the process cannot sign in.
  vi.mocked(h.deps.restoreSession).mockResolvedValueOnce({ data: { session: null }, error: dead() })
  await expect(h.coordinator.switchAccount('account-b')).resolves.toBe('needs-sign-in')
  // A sign-in of another account is never taken.
  vi.mocked(h.deps.pageSignIns!.open).mockResolvedValueOnce({ access_token: b.access_token, refresh_token: b.refresh_token })
  await expect(h.coordinator.switchAccount('account-x')).resolves.toBe('needs-sign-in')
  expect(h.coordinator.getSnapshot().user?.id).toBe('account-a')
})

it('rejects, keeping the sign-in for a later try, when the server cannot be asked whether it still holds', async () => {
  const h = harness()
  await h.login()
  vi.mocked(h.deps.restoreSession).mockResolvedValueOnce({ data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) })
  await expect(h.coordinator.switchAccount('account-b')).rejects.toThrow('Failed to fetch')
  expect(h.deps.pageSignIns!.renew).not.toHaveBeenCalled()
  expect(h.coordinator.getSnapshot().user?.id).toBe('account-a')
  await expect(h.coordinator.switchAccount('account-b')).resolves.toBe('switched')
})

it('refuses where only one account is signed in at a time: there is nothing to switch to', async () => {
  const h = harness({ pageSignIns: undefined })
  await h.login()
  await expect(h.coordinator.switchAccount('account-b')).rejects.toThrow('keeps several accounts')
})

it('leaves the account shown before another is taken, switched to or signed in, and not for the same account again', async () => {
  const left: string[] = [], h = harness()
  h.deps.pageSignIns!.leave = async (shown, next) => { left.push(`${shown.user.id} ${h.coordinator.getSnapshot().user?.id} ${next.user.id}`); return true }
  await h.login(); await h.login()
  expect(left).toEqual([])
  await expect(h.coordinator.switchAccount('account-b')).resolves.toBe('switched')
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().user?.id).toBe('account-b'))
  // Signing an account in over the one shown passes the same point.
  await h.login()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().user?.id).toBe('account-a'))
  expect(left).toEqual(['account-a account-a account-b', 'account-b account-b account-a'])
})

it('stays on the account shown when it is not left: a switch answers kept, a sign-in says so', async () => {
  const h = harness()
  await h.login()
  h.deps.pageSignIns!.leave = async () => false
  h.sequence.length = 0
  await expect(h.coordinator.switchAccount('account-b')).resolves.toBe('kept')
  await expect(h.coordinator.acceptInteractiveSession(h.coordinator.beginInteractiveLogin(), b)).rejects.toBeInstanceOf(AccountKeptError)
  expect(h.coordinator.getSnapshot().user?.id).toBe('account-a')
  expect(h.sequence).toEqual([])
})

it('stays on the account shown when it cannot be left', async () => {
  const h = harness()
  h.deps.pageSignIns!.leave = async () => { throw new Error('its sign-in could not be kept') }
  await h.login()
  await expect(h.coordinator.switchAccount('account-b')).rejects.toThrow('could not be kept')
  expect(h.coordinator.getSnapshot().user?.id).toBe('account-a')
})
