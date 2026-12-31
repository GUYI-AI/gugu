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
const renewedA = { ...a, access_token: 'access-account-a-renewed', refresh_token: 'refresh-account-a-renewed' }
const issuedB = { access_token: b.access_token, refresh_token: b.refresh_token }
const dead = () => new AuthApiError('Invalid Refresh Token: Already Used', 400, 'refresh_token_already_used')

function harness(over: Partial<SessionCoordinatorDeps> = {}, kept: Partial<NonNullable<SessionCoordinatorDeps['pageSignIns']>> = {}) {
  const sequence: string[] = []
  const deps: SessionCoordinatorDeps = {
    getSession: () => new Promise(() => {}),
    getUser: async (token: string) => ({ data: { user: token === b.access_token ? b.user : token === 'access-account-c' ? session('account-c').user : a.user }, error: null }),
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
      list: vi.fn(async () => []),
      lost: vi.fn(async () => {}),
      restoreAside: vi.fn(async () => ({ data: { session: renewedA }, error: null })),
      renewed: vi.fn(async () => { sequence.push('renewed') }),
      ...kept,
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

it('answers needs-sign-in, staying on the account shown, when no sign-in is kept or the server refuses it', async () => {
  const h = harness()
  await h.login()
  // Nothing kept.
  await expect(h.coordinator.switchAccount('account-c')).resolves.toBe('needs-sign-in')
  // The row is told, so it still says so after a restart.
  expect(h.deps.pageSignIns!.lost).toHaveBeenCalledExactlyOnceWith('account-c')
  // The kept one no longer renews.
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

// A space this device holds no sign-in for, entered through another account kept here (enterThrough).
const c = session('account-c')
async function shownC(over: Parameters<typeof harness>[0] = {}) {
  const h = harness(over)
  await h.coordinator.acceptInteractiveSession(h.coordinator.beginInteractiveLogin(), c)
  vi.mocked(h.deps.pageSignIns!.open).mockImplementation(async id => id === 'account-a' ? { access_token: a.access_token, refresh_token: a.refresh_token } : null)
  h.sequence.length = 0
  return h
}

it('enters with a kept account\'s token without showing that account, keeping its renewed sign-in before the token is used', async () => {
  const h = await shownC()
  const issue = vi.fn(async (token: string) => { h.sequence.push(`issue ${token}`); return issuedB })
  await expect(h.coordinator.enterThrough('account-a', issue)).resolves.toBe('switched')
  expect(h.deps.pageSignIns!.restoreAside).toHaveBeenCalledExactlyOnceWith({ access_token: a.access_token, refresh_token: a.refresh_token })
  expect(h.deps.pageSignIns!.renewed).toHaveBeenCalledExactlyOnceWith('account-a', renewedA)
  expect(h.sequence.slice(0, 2)).toEqual(['renewed', `issue ${renewedA.access_token}`])
  expect(h.deps.restoreSession).toHaveBeenCalledExactlyOnceWith(issuedB)
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().user?.id).toBe('account-b'))
  expect(h.sequence).not.toContain('mirror account-a')
})

it('uses the sign-in of the account shown as it is: that one has its renewer already', async () => {
  const h = harness()
  await h.login()
  const issue = vi.fn(async () => issuedB)
  await expect(h.coordinator.enterThrough('account-a', issue)).resolves.toBe('switched')
  expect(issue).toHaveBeenCalledExactlyOnceWith(a.access_token)
  expect(h.deps.pageSignIns!.restoreAside).not.toHaveBeenCalled()
})

it('needs the kept account signed in again when the server refuses it, and keeps it when it cannot be asked', async () => {
  const h = await shownC(), issue = vi.fn(async () => issuedB)
  vi.mocked(h.deps.pageSignIns!.restoreAside).mockResolvedValueOnce({ data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) })
  await expect(h.coordinator.enterThrough('account-a', issue)).rejects.toThrow('Failed to fetch')
  expect(h.deps.pageSignIns!.lost).not.toHaveBeenCalled()
  vi.mocked(h.deps.pageSignIns!.restoreAside).mockResolvedValueOnce({ data: { session: null }, error: dead() })
  await expect(h.coordinator.enterThrough('account-a', issue)).resolves.toBe('needs-sign-in')
  expect(h.deps.pageSignIns!.lost).toHaveBeenCalledExactlyOnceWith('account-a')
  expect(issue).not.toHaveBeenCalled()
  expect(h.coordinator.getSnapshot().user?.id).toBe('account-c')
})

it('stays when the entry is refused, the kept sign-in still renewed and written back', async () => {
  const h = await shownC()
  await expect(h.coordinator.enterThrough('account-a', async () => { throw new Error('refused') })).rejects.toThrow('refused')
  expect(h.deps.pageSignIns!.renewed).toHaveBeenCalledOnce()
  expect(h.deps.pageSignIns!.lost).not.toHaveBeenCalled()
  expect(h.coordinator.getSnapshot().user?.id).toBe('account-c')
})

it('takes switches one at a time, so one kept sign-in is never renewed twice at once', async () => {
  const h = await shownC()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const first = h.coordinator.enterThrough('account-a', async () => { await held; return issuedB })
  const second = h.coordinator.enterThrough('account-a', async () => issuedB)
  await vi.waitFor(() => expect(h.deps.pageSignIns!.restoreAside).toHaveBeenCalled())
  expect(h.deps.pageSignIns!.open).toHaveBeenCalledTimes(1)
  release()
  await expect(first).resolves.toBe('switched')
  await expect(second).resolves.toBe('switched')
  expect(h.deps.pageSignIns!.open).toHaveBeenCalledTimes(2)
})

it('leaves alone a sign-in made while a switch waited its turn', async () => {
  let open!: () => void
  const h = harness()
  await h.login()
  const opened = new Promise<void>(resolve => { open = resolve })
  vi.mocked(h.deps.pageSignIns!.open).mockImplementationOnce(async () => { await opened; return null })
  const slow = h.coordinator.switchAccount('account-c'), queued = h.coordinator.switchAccount('account-b')
  const c = session('account-c')
  // The first is under way, the second waits behind it.
  await vi.waitFor(() => expect(h.deps.pageSignIns!.open).toHaveBeenCalled())
  await h.coordinator.acceptInteractiveSession(h.coordinator.beginInteractiveLogin(), c)
  open()
  await expect(slow).resolves.toBe('needs-sign-in')
  await expect(queued).resolves.toBe('kept')
  expect(h.coordinator.getSnapshot().session?.user.id).toBe('account-c')
  expect(h.deps.restoreSession).not.toHaveBeenCalled()
})

it('takes the account the app was moved to this server to show, not the one this page showed last', async () => {
  const h = harness({
    getPersistedSessionState: () => ({ bootCandidate: a, warning: null }),
    onAuthStateChange: callback => { queueMicrotask(() => callback('INITIAL_SESSION', a)); return { data: { subscription: { unsubscribe() {} } } } },
  }, { arriving: () => 'account-b' })
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().user?.id).toBe('account-b'))
  expect(h.sequence).not.toContain('mirror account-a')
  expect(h.sequence.filter(step => ['main-commit', 'server-revoke', 'server-sign-out'].includes(step))).toEqual([])
})

it('names the account the app was moved here to show, on the login page, when its sign-in is over', async () => {
  const h = harness({ getSession: async () => ({ data: { session: null }, error: null }) }, { arriving: () => 'account-c' })
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().status).toBe('expired'))
  expect(h.coordinator.takeLostAccount()).toBe('account-c')
})

it('sets the account shown aside for a move to another server, signing it out in no way, and puts it back', async () => {
  const h = harness()
  await h.login(); h.sequence.length = 0
  const back = await h.coordinator.setAside()
  expect(h.sequence).toEqual(['persisted-removed'])
  vi.mocked(h.deps.commitPersistedSession).mockClear()
  await back!()
  expect(h.deps.commitPersistedSession).toHaveBeenCalledExactlyOnceWith(a, expect.anything())
})

it('sets aside, and puts back, the sign-in the host renewed meanwhile, not the older one this page holds', async () => {
  let stored: Session | null = null
  const clear = vi.fn(async () => {})
  const h = harness({ getPersistedSessionState: () => ({ bootCandidate: stored, warning: null }), clearPersistedSession: clear })
  await h.login()
  stored = renewedA
  const back = await h.coordinator.setAside()
  expect(clear).toHaveBeenCalledExactlyOnceWith(renewedA, expect.anything(), true)
  vi.mocked(h.deps.commitPersistedSession).mockClear()
  await back!()
  expect(h.deps.commitPersistedSession).toHaveBeenCalledExactlyOnceWith(renewedA, expect.anything())
})

it('writes nothing over the stored sign-in when it cannot be put away', async () => {
  let stored = a
  const h = harness({
    getSession: async () => ({ data: { session: stored }, error: null }),
    getPersistedSessionState: () => ({ bootCandidate: stored, warning: null }),
    clearPersistedSession: async () => { stored = renewedA; throw new Error('changed before cleanup') },
  })
  await h.login()
  vi.mocked(h.deps.commitPersistedSession).mockClear()
  await expect(h.coordinator.setAside()).rejects.toThrow('changed before cleanup')
  expect(vi.mocked(h.deps.commitPersistedSession).mock.calls.map(call => call[0])).toEqual([renewedA])
  expect(h.coordinator.getSnapshot().session).toBe(renewedA)
})

it('sets nothing aside when the person stays', async () => {
  const h = harness({}, { leave: async () => false })
  await h.login(); h.sequence.length = 0
  await expect(h.coordinator.setAside()).resolves.toBeNull()
  expect(h.sequence).toEqual([])
})

it('carries a reviewed interruption count only for that switch and still honours the leave gate', async () => {
  const h = harness()
  await h.login()
  const leave = vi.fn(async () => false)
  h.deps.pageSignIns!.leave = leave
  await expect(h.coordinator.switchAccount('account-b', 2)).resolves.toBe('kept')
  expect(leave).toHaveBeenLastCalledWith(a, b, 2)
  await expect(h.coordinator.switchAccount('account-b')).resolves.toBe('kept')
  expect(leave).toHaveBeenLastCalledWith(a, b)
  expect(h.coordinator.getSnapshot().user?.id).toBe('account-a')
})
