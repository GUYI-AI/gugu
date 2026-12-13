// @vitest-environment jsdom
// The start's identity check is refused (bad_jwt) and the pass is renewed once. The renewal hands out a user still being
// read (the placeholder): that read is the generation's only one, and a refusal of it gets no renewal of its own, it waits
// on the validate backoff (#6723). Every answer here is immediate, so nothing depends on which await lands first.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionCoordinator } from '../../../../apps/desktop/src/lib/sessionCoordinator'

vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: async () => {} }))

const NOW = Date.parse('2026-12-12T00:00:00Z')
let stop = () => {}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); vi.stubGlobal('fetch', async () => { throw new Error('no network here') }) })
afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

function session(serial: number) {
  return { user: { id: 'a', email: 'a@example.test', app_metadata: {} }, expires_at: Date.now() / 1000 + 3600, expires_in: 3600,
    access_token: `head.${btoa(JSON.stringify({ sub: 'a' }))}.${serial}`, refresh_token: `refresh-${serial}`, token_type: 'bearer' } as never
}

/** `refusals`: identity checks refused before one is answered; `misses`: identity reads that find no row before one does. */
function start({ refusals = 0, misses = 0 }) {
  const count = { renewals: 0, checks: 0, reads: 0 }
  const first = session(0)
  const coordinator = new SessionCoordinator({
    getSession: async () => ({ data: { session: first }, error: null }),
    getUser: async () => {
      count.checks += 1
      if (count.checks <= refusals) return { data: { user: null }, error: { code: 'bad_jwt' } } as never
      return { data: { user: coordinator.getSnapshot().session!.user }, error: null } as never
    },
    refreshSession: async () => ({ data: { session: session(++count.renewals) }, error: null }) as never,
    restoreSession: async () => ({ data: { session: first }, error: null }) as never,
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) as never,
    subscribeResume: () => () => {},
    hydrateUser: async (user) => (++count.reads <= misses ? null : { id: user.id, email: user.email ?? '', nickname: 'A', bio: null }),
    signOut: async () => ({ error: null }),
    publishSession: () => {},
    writeMirror: async () => {},
    clearMirror: async () => {},
    loadPersistedSession: async () => {},
    getPersistedSessionState: () => ({ bootCandidate: first, warning: null }) as never,
    commitPersistedSession: async () => {},
    clearPersistedSession: async () => {},
  })
  stop = coordinator.start()
  return { coordinator, count }
}

it('the identity check refused once: renewed once, and who I am is read once', async () => {
  const { coordinator, count } = start({ refusals: 1 })
  await vi.advanceTimersByTimeAsync(200)
  expect({ renewals: count.renewals, reads: count.reads, nickname: coordinator.getSnapshot().user?.nickname })
    .toEqual({ renewals: 1, reads: 1, nickname: 'A' })
})

it('the identity check refused three times: renewed once, the next check waits on the backoff', async () => {
  const { count } = start({ refusals: 3 })
  await vi.advanceTimersByTimeAsync(200)
  expect(count.renewals).toBe(1)
})

it('refused once, then the read finds no row: one read now, the next one on the retry clock', async () => {
  const { coordinator, count } = start({ refusals: 1, misses: 2 })
  await vi.advanceTimersByTimeAsync(200)
  expect(count.reads).toBe(1)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(coordinator.getSnapshot().user?.nickname).toBe('A')
})
