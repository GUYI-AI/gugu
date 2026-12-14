// @vitest-environment jsdom
// The start's identity check is refused (bad_jwt) and the pass is renewed once. The renewal hands out a user still being
// read (the placeholder): that read is the generation's only one, and a refusal of it gets no renewal of its own, it waits
// on the validate backoff (#6723). Every answer here is immediate unless a case says otherwise, so nothing depends on which
// await lands first. Who I am belongs to the person: a renewal of the same person's pass does not drop the read in flight,
// and of two reads (or a read and a saved profile) only the latest decides what shows, whichever answers first.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionCoordinator } from '../../../../apps/desktop/src/lib/sessionCoordinator'

vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: async () => {} }))

const NOW = Date.parse('2026-12-12T00:00:00Z')
let stop = () => {}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); vi.stubGlobal('fetch', async () => { throw new Error('no network here') }) })
afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

function session(serial: number, id = 'a') {
  return { user: { id, email: `${id}@example.test`, app_metadata: {} }, expires_at: Date.now() / 1000 + 3600, expires_in: 3600,
    access_token: `head.${btoa(JSON.stringify({ sub: id }))}.${serial}`, refresh_token: `${id}:${serial}`, token_type: 'bearer' } as never
}

/**
 * `refusals`: identity checks refused before one is answered; `misses`: identity reads that find no row before one does;
 * `renewalMs`, `checkMs`, `readMs`: how long a renewal, an identity check and an identity read take; `answers`: per read, in
 * the order they go out, how long it takes and whether it finds no row. A read answers with the name the server holds
 * (`profile.name`) when it goes out, and the number it holds. `mirror.ms`: how long storing the signed-in session for the
 * host takes, from when a case sets it.
 */
function start({ refusals = 0, misses = 0, renewalMs = 0, checkMs = 0, readMs = 0, answers = [] as Array<{ ms?: number; miss?: boolean }> }) {
  const count = { renewals: 0, checks: 0, reads: 0 }
  const profile: { name: string; avatar?: string } = { name: 'A' }
  const mirror = { ms: 0 }
  const first = session(0)
  const coordinator = new SessionCoordinator({
    getSession: async () => ({ data: { session: first }, error: null }),
    getUser: async () => {
      count.checks += 1
      if (checkMs) await new Promise(resolve => setTimeout(resolve, checkMs))
      if (count.checks <= refusals) return { data: { user: null }, error: { code: 'bad_jwt' } } as never
      return { data: { user: coordinator.getSnapshot().session!.user }, error: null } as never
    },
    refreshSession: async ({ refresh_token }) => {
      const serial = ++count.renewals
      await new Promise(resolve => setTimeout(resolve, renewalMs))
      return { data: { session: session(serial, refresh_token.split(':')[0]) }, error: null } as never
    },
    restoreSession: async () => ({ data: { session: first }, error: null }) as never,
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) as never,
    subscribeResume: () => () => {},
    hydrateUser: async (user) => {
      const read = ++count.reads
      const answer = answers[read - 1] ?? {}
      const { name: nickname, avatar: avatarUrl } = profile
      const ms = answer.ms ?? readMs
      if (ms) await new Promise(resolve => setTimeout(resolve, ms))
      return (answer.miss ?? read <= misses) ? null : { id: user.id, email: user.email ?? '', nickname, avatarUrl, bio: null, gugu_number: 137 }
    },
    signOut: async () => ({ error: null }),
    publishSession: () => {},
    writeMirror: async () => { if (mirror.ms) await new Promise(resolve => setTimeout(resolve, mirror.ms)) },
    clearMirror: async () => {},
    loadPersistedSession: async () => {},
    getPersistedSessionState: () => ({ bootCandidate: first, warning: null }) as never,
    commitPersistedSession: async () => {},
    clearPersistedSession: async () => {},
  })
  stop = coordinator.start()
  return { coordinator, count, profile, mirror }
}

/** The same person signs in again (a new sign-in, not a renewal): who they are is read again. */
const signInAgain = (coordinator: SessionCoordinator, serial: number) =>
  coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), session(serial))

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

it('a recovery for one person in flight, another signs in and their pass is refused: that pass gets its own renewal', async () => {
  const { coordinator } = start({ renewalMs: 3_000 })
  await vi.advanceTimersByTimeAsync(100)
  const recoveringA = coordinator.recoverRejectedAccessToken(coordinator.getSnapshot().session!.access_token)
  await vi.advanceTimersByTimeAsync(100)
  await coordinator.acceptInteractiveSession(coordinator.beginInteractiveLogin(), session(7, 'b'))
  const b = coordinator.getSnapshot().session!.access_token
  const recoveringB = coordinator.recoverRejectedAccessToken(b)
  await vi.advanceTimersByTimeAsync(10_000)
  await recoveringA
  const renewed = await recoveringB
  expect({ renewed: renewed !== null && renewed !== b, who: coordinator.getSnapshot().session?.user.id }).toEqual({ renewed: true, who: 'b' })
})

it('signed out while a recovery is in flight: the recovery hands out nothing, and stays signed out', async () => {
  const { coordinator, count } = start({ renewalMs: 3_000 })
  await vi.advanceTimersByTimeAsync(100)
  const recovering = coordinator.recoverRejectedAccessToken(coordinator.getSnapshot().session!.access_token)
  await vi.advanceTimersByTimeAsync(100)
  await coordinator.logout()
  await vi.advanceTimersByTimeAsync(10_000)
  expect({ handedOut: await recovering, status: coordinator.getSnapshot().status, session: coordinator.getSnapshot().session, renewals: count.renewals })
    .toEqual({ handedOut: null, status: 'anonymous', session: null, renewals: 1 })
})

it('the same person\'s pass renewed while who I am is read: the read lands, on the new pass', async () => {
  const { coordinator, count } = start({ readMs: 3_000 })
  await vi.advanceTimersByTimeAsync(1_000)
  void coordinator.refresh()
  await vi.advanceTimersByTimeAsync(5_000)
  const { user, session } = coordinator.getSnapshot()
  expect({ nickname: user?.nickname, pass: session?.refresh_token, renewals: count.renewals, reads: count.reads })
    .toEqual({ nickname: 'A', pass: 'a:1', renewals: 1, reads: 1 })
})

it('the identity check refused after the same person\'s pass was renewed: no renewal for the old pass, read again on the clock', async () => {
  const { coordinator, count } = start({ refusals: 1, checkMs: 2_000 })
  await vi.advanceTimersByTimeAsync(500)
  void coordinator.refresh()
  await vi.advanceTimersByTimeAsync(10_000)
  expect({ renewals: count.renewals, nickname: coordinator.getSnapshot().user?.nickname, pass: coordinator.getSnapshot().session?.refresh_token })
    .toEqual({ renewals: 1, nickname: 'A', pass: 'a:1' })
})

it('a read that found no row waits on the clock; the same person\'s pass renewed meanwhile: the read still comes, once', async () => {
  const { coordinator, count } = start({ misses: 1 })
  await vi.advanceTimersByTimeAsync(100)
  expect(count.reads).toBe(1)
  void coordinator.refresh()
  await vi.advanceTimersByTimeAsync(5_000)
  expect({ reads: count.reads, nickname: coordinator.getSnapshot().user?.nickname }).toEqual({ reads: 2, nickname: 'A' })
})

it('an earlier read answers after a later one went out and found no row: it neither shows nor cancels the later one\'s retry', async () => {
  const { coordinator, count, profile } = start({ answers: [{ ms: 600 }, { miss: true }] })
  await vi.advanceTimersByTimeAsync(100)
  profile.name = 'B'
  void signInAgain(coordinator, 5)
  await vi.advanceTimersByTimeAsync(700)
  expect(coordinator.getSnapshot().user?.nickname).not.toBe('A')
  await vi.advanceTimersByTimeAsync(1_000)
  expect({ nickname: coordinator.getSnapshot().user?.nickname, reads: count.reads }).toEqual({ nickname: 'B', reads: 3 })
})

it('the later read answers first: the earlier one answering after it does not bring the old name back', async () => {
  const { coordinator, profile } = start({ answers: [{ ms: 600 }] })
  await vi.advanceTimersByTimeAsync(100)
  profile.name = 'B'
  void signInAgain(coordinator, 5)
  await vi.advanceTimersByTimeAsync(100)
  expect(coordinator.getSnapshot().user?.nickname).toBe('B')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(coordinator.getSnapshot().user?.nickname).toBe('B')
})

it('a profile saved while an earlier read is out: the save stays, the read answering after it does not roll it back', async () => {
  const { coordinator } = start({ answers: [{}, { ms: 3_000 }] })
  await vi.advanceTimersByTimeAsync(10)
  void signInAgain(coordinator, 5)
  await vi.advanceTimersByTimeAsync(140)
  coordinator.updateUser('a', { nickname: 'Saved' })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(coordinator.getSnapshot().user?.nickname).toBe('Saved')
})

it('an earlier read finds no row after a later one landed: nothing degrades, no read more', async () => {
  const { coordinator, count } = start({ answers: [{ ms: 3_000, miss: true }] })
  await vi.advanceTimersByTimeAsync(100)
  void signInAgain(coordinator, 5)
  await vi.advanceTimersByTimeAsync(5_000)
  expect({ status: coordinator.getSnapshot().status, nickname: coordinator.getSnapshot().user?.nickname, reads: count.reads })
    .toEqual({ status: 'authenticated', nickname: 'A', reads: 2 })
})

it('first run: a name and an avatar saved while the first read is out stay once it lands, and the number arrives', async () => {
  const { coordinator } = start({ readMs: 3_000 })
  await vi.advanceTimersByTimeAsync(1_210)
  coordinator.updateUser('a', { avatarUrl: 'chosen.png' })
  coordinator.updateUser('a', { nickname: 'Saved' })
  await vi.advanceTimersByTimeAsync(5_000)
  const user = coordinator.getSnapshot().user
  expect({ nickname: user?.nickname, avatar: user?.avatarUrl, number: user?.gugu_number, pending: user?.identityPending ?? false })
    .toEqual({ nickname: 'Saved', avatar: 'chosen.png', number: 137, pending: false })
})

it('a save that finishes after who I am landed goes onto the landed profile, not onto the placeholder it started from', async () => {
  const { coordinator } = start({})
  await vi.advanceTimersByTimeAsync(100)
  coordinator.updateUser('a', { avatarUrl: 'chosen.png' })
  const user = coordinator.getSnapshot().user
  expect({ nickname: user?.nickname, avatar: user?.avatarUrl, number: user?.gugu_number }).toEqual({ nickname: 'A', avatar: 'chosen.png', number: 137 })
})

it('signed out while who I am is read, back as the same person: the old answer does not show before the new read', async () => {
  const { coordinator, profile, mirror } = start({ answers: [{ ms: 2_000 }] })
  await vi.advanceTimersByTimeAsync(100)
  await coordinator.logout()
  expect(coordinator.getSnapshot().user).toBe(null)
  await vi.advanceTimersByTimeAsync(1_700)
  profile.name = 'B'
  mirror.ms = 800
  void signInAgain(coordinator, 5)
  await vi.advanceTimersByTimeAsync(250)
  expect(coordinator.getSnapshot().user?.nickname).not.toBe('A')
  await vi.advanceTimersByTimeAsync(2_000)
  expect(coordinator.getSnapshot().user?.nickname).toBe('B')
})

it('saved while the identity check is out, then edited elsewhere before the profile is fetched: the later edit shows', async () => {
  const { coordinator, profile } = start({ checkMs: 3_000 })
  await vi.advanceTimersByTimeAsync(200)
  coordinator.updateUser('a', { nickname: 'Saved', avatarUrl: 'saved.png' })
  await vi.advanceTimersByTimeAsync(100)
  profile.name = 'Later'
  profile.avatar = 'later.png'
  await vi.advanceTimersByTimeAsync(3_500)
  const user = coordinator.getSnapshot().user
  expect({ nickname: user?.nickname, avatar: user?.avatarUrl, number: user?.gugu_number }).toEqual({ nickname: 'Later', avatar: 'later.png', number: 137 })
})

it('an email saved while the identity check is out stays: the check answered with the one before', async () => {
  const { coordinator } = start({ checkMs: 3_000 })
  await vi.advanceTimersByTimeAsync(200)
  coordinator.updateUser('a', { email: 'new@example.test' })
  await vi.advanceTimersByTimeAsync(3_500)
  const user = coordinator.getSnapshot().user
  expect({ email: user?.email, nickname: user?.nickname }).toEqual({ email: 'new@example.test', nickname: 'A' })
})
