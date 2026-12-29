// @vitest-environment jsdom
// The server ends the sign-in of the account shown (disabled, signed out elsewhere) while others are signed in here:
// its row is kept as signed out and the next account that still signs in is shown, not the login page.
import { AuthApiError, type Session, type User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionCoordinator, type SessionCoordinatorDeps } from '../../../../apps/desktop/src/lib/sessionCoordinator'
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: vi.fn(async () => []) }))
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'

const stops: (() => void)[] = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); followRendererSession('SIGNED_OUT', null); queryClient.clear() })
const session = (id: string): Session => ({ access_token: `access-${id}`, refresh_token: `refresh-${id}`, token_type: 'bearer', expires_in: 3600,
  user: { id, aud: 'authenticated', role: 'authenticated', email: `${id}@example.test`, user_metadata: {}, app_metadata: {}, created_at: '2026-01-01' } } as Session)
const shown = session('shown'), work = session('work'), personal = session('personal'), stale = session('stale')
const ended = () => new AuthApiError('Session from session_id claim in JWT does not exist', 403, 'session_not_found')
const row = (accountId: string, kind: 'personal' | 'organization', signedOut = false) =>
  ({ accountId, email: `${accountId}@example.test`, space: { kind, name: kind === 'organization' ? accountId : null }, signedOut })

function harness(kept: ReturnType<typeof row>[], refused: string[] = []) {
  let shownEnded = false
  const statuses: string[] = []
  const signIns = [shown, work, personal, stale]
  const deps: SessionCoordinatorDeps = {
    getSession: () => new Promise(() => {}),
    getUser: async (token: string) => shownEnded && token === shown.access_token
      ? { data: { user: null }, error: ended() }
      : { data: { user: signIns.find(item => item.access_token === token)!.user }, error: null },
    refreshSession: vi.fn(async () => ({ data: { session: shown }, error: null })),
    restoreSession: vi.fn(async (tokens: { access_token: string }) => {
      const found = signIns.find(item => item.access_token === tokens.access_token)!
      return refused.includes(found.user.id) ? { data: { session: null }, error: ended() } : { data: { session: found }, error: null }
    }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => ({ error: null }),
    hydrateUser: async (user: User) => ({ id: user.id, email: user.email!, nickname: user.id, bio: null }),
    publishSession: vi.fn(), writeMirror: vi.fn(async () => {}), clearMirror: vi.fn(async () => {}),
    loadPersistedSession: async () => {}, getPersistedSessionState: () => ({ bootCandidate: null, warning: null }),
    commitPersistedSession: async () => {}, clearPersistedSession: async () => {},
    subscribeResume: () => () => {},
    pageSignIns: {
      open: async (id: string) => ({ access_token: `access-${id}`, refresh_token: `refresh-${id}` }),
      list: async () => kept,
      restoreAside: async () => ({ data: { session: null }, error: null }), renewed: async () => {},
      lost: vi.fn(async (id: string) => { for (const item of kept) if (item.accountId === id) item.signedOut = true }),
      forget: vi.fn(async () => {}),
    },
  }
  const coordinator = new SessionCoordinator(deps); stops.push(coordinator.start())
  coordinator.subscribe(() => statuses.push(coordinator.getSnapshot().status))
  return { coordinator, deps, statuses,
    async signInThenLose() {
      await coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), shown)
      shownEnded = true
      statuses.length = 0
      await coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), shown)
    } }
}

it('shows another account kept here, personal ones first, with no login page in between, and says which one was lost', async () => {
  const h = harness([row('shown', 'organization'), row('work', 'organization'), row('personal', 'personal'), row('stale', 'personal', true)])
  await h.signInThenLose()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().user?.id).toBe('personal'))
  expect(h.deps.pageSignIns!.lost).toHaveBeenCalledExactlyOnceWith('shown')
  expect(h.deps.pageSignIns!.forget).not.toHaveBeenCalled()
  expect(h.deps.clearMirror).toHaveBeenCalledExactlyOnceWith('lost')
  expect(h.statuses).not.toContain('expired')
  expect(h.coordinator.takeLostAccount()).toBe('shown')
  expect(h.coordinator.takeLostAccount()).toBeNull()
})

it('shows the login page when the sign-in ended because that account is being deleted', async () => {
  const h = harness([row('shown', 'personal'), row('personal', 'personal')])
  h.deps.pageSignIns!.deleting = vi.fn(async () => true)
  await h.signInThenLose()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().status).toBe('expired'))
  expect(h.deps.pageSignIns!.deleting).toHaveBeenCalledExactlyOnceWith('shown')
  expect(h.deps.restoreSession).not.toHaveBeenCalled()
  expect(h.coordinator.takeLostAccount()).toBeNull()
})

it('passes over one the server refuses too, keeping its row as signed out', async () => {
  const h = harness([row('shown', 'personal'), row('personal', 'personal'), row('work', 'organization')], ['personal'])
  await h.signInThenLose()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().user?.id).toBe('work'))
  expect(h.deps.pageSignIns!.lost).toHaveBeenCalledWith('personal')
  expect(h.coordinator.takeLostAccount()).toBe('shown')
})

it('lands on the login page when no other account signs in, which is left to say which one was lost', async () => {
  const h = harness([row('shown', 'personal'), row('work', 'organization')], ['work'])
  await h.signInThenLose()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().status).toBe('expired'))
  expect(h.coordinator.getSnapshot().user).toBeNull()
  expect(h.coordinator.takeLostAccount()).toBe('shown')
  expect(h.coordinator.takeLostAccount()).toBeNull()
})

it('leaves the only account kept here for the login page to say', async () => {
  const h = harness([row('shown', 'organization')])
  await h.signInThenLose()
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().status).toBe('expired'))
  expect(h.coordinator.takeLostAccount()).toBe('shown')
})

it('signing out takes the account off the device and shows no other one', async () => {
  const h = harness([row('shown', 'personal'), row('work', 'organization')])
  await h.coordinator.acceptInteractiveSession(h.coordinator.beginInteractiveLogin(), shown)
  await h.coordinator.logout()
  expect(h.coordinator.getSnapshot().status).toBe('anonymous')
  expect(h.deps.pageSignIns!.forget).toHaveBeenCalledExactlyOnceWith('shown')
  expect(h.deps.pageSignIns!.lost).not.toHaveBeenCalled()
  expect(h.deps.restoreSession).not.toHaveBeenCalled()
})
