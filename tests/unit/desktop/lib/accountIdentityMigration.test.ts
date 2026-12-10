// @vitest-environment jsdom
import type { Session, User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionCoordinator, type SessionCoordinatorDeps } from '../../../../apps/desktop/src/lib/sessionCoordinator'
import { followRendererSession, replica, queryClient } from '../../../../apps/desktop/src/lib/replica'
const stops: (() => void)[] = []
afterEach(() => { stops.splice(0).forEach(stop => stop()); followRendererSession('SIGNED_OUT', null); queryClient.clear() })
function session(generation = 0, id = 'same-human'): Session {
  return { access_token: `access-${generation}`, refresh_token: `refresh-${generation}`, token_type: 'bearer', expires_in: 3600,
    user: { id, aud: 'authenticated', role: 'authenticated', email: 'same@example.test', user_metadata: {},
      app_metadata: { gugu_identity_generation: generation, gugu_account_kind: generation % 2 ? 'team_member' : 'personal' }, created_at: '2026-01-01' } } as Session
}
function harness() {
  let current = session()
  const sequence: string[] = []
  const deps: SessionCoordinatorDeps = {
    getSession: () => new Promise(() => {}), getUser: async () => ({ data: { user: current.user }, error: null }),
    refreshSession: async () => ({ data: { session: current }, error: null }), restoreSession: async () => ({ data: { session: current }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => ({ error: null }),
    hydrateUser: async (user: User) => ({ id: user.id, email: user.email!, nickname: '同一个人', bio: null,
      accountKind: user.app_metadata.gugu_account_kind }), publishSession: vi.fn(), writeMirror: vi.fn(async () => {}), clearMirror: async () => {},
    loadPersistedSession: async () => {}, getPersistedSessionState: () => ({ bootCandidate: null, warning: null }),
    commitPersistedSession: vi.fn(async () => {}), clearPersistedSession: async () => {}, linkUp: () => true, subscribeLinkUp: () => () => {},
    prepareIdentityMigration: async () => { sequence.push('settle-old-connections') }, finishIdentityMigration: async () => { sequence.push('resume-conversation') },
  }
  const coordinator = new SessionCoordinator(deps); stops.push(coordinator.start())
  return { coordinator, deps, sequence, set: (s: Session) => { current = s }, login: () => coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), current) }
}
it('settles old connections first, preserves the human, and publishes the new identity instead of keeping the old same-ID profile', async () => {
  const h = harness(); await h.login()
  await h.coordinator.migrateIdentity(async actor => { expect(actor).toBe('same-human'); h.sequence.push('commit'); const next = session(1); h.set(next); return next })
  expect(h.sequence).toEqual(['settle-old-connections','commit','resume-conversation'])
  expect(h.coordinator.getSnapshot().user).toMatchObject({ id: 'same-human', accountKind: 'team_member' })
  expect(h.deps.commitPersistedSession).toHaveBeenLastCalledWith(session(1), expect.any(AbortSignal))
})
it('resumes the old conversation after a refused transaction, with its personal identity unchanged', async () => {
  const h = harness(); await h.login()
  await expect(h.coordinator.migrateIdentity(async () => { throw new Error('quote changed') })).rejects.toThrow('quote changed')
  expect(h.sequence).toEqual(['settle-old-connections','resume-conversation'])
  expect(h.coordinator.getSnapshot().session).toEqual(session())
})
it('refuses a returned session for another human', async () => {
  const h = harness(); await h.login()
  await expect(h.coordinator.migrateIdentity(async () => session(1, 'other'))).rejects.toThrow('owner changed')
  expect(h.coordinator.getSnapshot().session?.user.id).toBe('same-human')
})
it('drops old identity readings on a same-human migration while ordinary same-generation refresh retains them', () => {
  const name = 'test-account-identity-generation'
  replica({ name, scope: 'account', read: async () => 'value' })
  followRendererSession('SIGNED_IN', 'same-human', '0')
  queryClient.setQueryData([name,'same-human'], 'personal balance')
  followRendererSession('TOKEN_REFRESHED', 'same-human', '0')
  expect(queryClient.getQueryData([name,'same-human'])).toBe('personal balance')
  followRendererSession('SIGNED_IN', 'same-human', '1')
  expect(queryClient.getQueryData([name,'same-human'])).toBeUndefined()
})
