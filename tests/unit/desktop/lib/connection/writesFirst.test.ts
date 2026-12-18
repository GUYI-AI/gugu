// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { tries } from '../../../../support/realtimeServer'
import { fakeAccount, memoryStorage } from '../../store/chatOutboxHarness'
import { asked, backend, counts, goOffline, goOnline, resetBackend, startAccount, wait } from '../sync/account'

/**
 * @@@writes-first over the document's real connection: the link is back, and what the person wrote meanwhile goes before anything is read again.
 * The reads after it include one page of the account log from where it was (@@@account-log), beside my list.
 */
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('../sync/account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('../sync/account')).writeRead,
}))
vi.mock('../../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => undefined, machineShellIpc: () => null }))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const { createOutbox } = await import('../../../../../apps/desktop/src/lib/outbox/core')
const { stands } = await import('../../../../../apps/desktop/src/lib/connection')
const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')
const { subscribeAgentPresence, subscribeAgentPresenceChanges } = await import('../../../../../apps/desktop/src/lib/agentPresenceStore')

let account: Awaited<ReturnType<typeof startAccount>>
let box: ReturnType<typeof createOutbox>
const stops: Array<() => void> = []
/** Sends on their way to the server, which answers when it is let go. */
let sends: Array<() => void> = []

beforeEach(async () => {
  resetBackend()
  sends = []
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  for (const id of ['g1', 'g2', 'g3']) backend.server.add(id, 'group')
  account = await startAccount(createMemoryLocalSyncDb())
  stops.push(subscribeAgentPresenceChanges('me'), subscribeAgentPresence('agent', () => undefined))
  box = createOutbox({ storage: memoryStorage(), account: fakeAccount('me') })
  box.register({ name: 'note', lane: () => 'notes', async send() {
    if (backend.offline) throw new TypeError('Failed to fetch')
    asked.push({ name: 'send', ids: null })
    await new Promise<void>(resolve => sends.push(resolve))
  } })
  await wait(2_000)
  counts()
  goOffline()
})
afterEach(async () => { for (const stop of stops.splice(0)) stop(); box.dispose(); await account.stop(); await wait(2_000); vi.useRealTimers() })

/** Until the link is back. */
async function back(): Promise<void> {
  goOnline()
  for (let i = 0; i < 12_000 && link.state() !== 'up'; i += 1) await wait(1)
  expect(link.state()).toBe('up')
}
const names = () => asked.map(({ name }) => name)

it('the send goes alone, with the channels; its answer lets the reads go, each once', async () => {
  await box.enqueue('note', {}, { id: 'n1' })
  await wait(30_000)
  expect(names()).toEqual([])
  await back()
  await wait(1_000)
  expect(stands('chat:g1:head')).toBe(true)
  expect(names()).toEqual(['send'])
  sends[0]!()
  await wait(1_000)
  expect(box.items()).toEqual([])
  expect(counts()).toEqual({ send: 1, my_list: 1, get_agent_presence_batch: 1, sync_since: 1 })
})

it('a send nobody answers holds the reads up for 3 s, no longer', async () => {
  await box.enqueue('note', {}, { id: 'n1' })
  await wait(30_000)
  await back()
  await wait(2_900)
  expect(names()).toEqual(['send'])
  await wait(200)
  expect(counts()).toEqual({ send: 1, my_list: 1, get_agent_presence_batch: 1, sync_since: 1 })
  sends[0]!()
  await wait(1_000)
  expect(counts()).toEqual({})
})

it('broken again before the answer: that return reads nothing, the next one does', async () => {
  await box.enqueue('note', {}, { id: 'n1' })
  await wait(30_000)
  await back()
  await wait(500)
  goOffline()
  await wait(5_000)
  expect(counts()).toEqual({ send: 1 })
  sends[0]!()
  await back()
  await wait(1_000)
  // The status was owed already and no channel had answered: read at once, and once more when its channel stands.
  expect(counts()).toEqual({ my_list: 2, get_agent_presence_batch: 2, sync_since: 1 })
})

it('nothing was written: the list is read in the moment the link is back', async () => {
  await wait(30_000)
  await back()
  await wait(0)
  expect(names()).toContain('my_list')
  await wait(1_000)
  expect(counts()).toEqual({ my_list: 2, get_agent_presence_batch: 1, sync_since: 1 })
})

it('what waits to be sent has the socket tried every 2 s at the longest; with nothing to send it is up to 10 s', async () => {
  const longest = async () => {
    const at: number[] = []
    for (let i = 0, seen = tries(); i < 4_000; i += 1) {
      await wait(10)
      if (tries() > seen) { seen = tries(); at.push(i * 10) }
    }
    return Math.max(...at.slice(1).map((time, i) => time - at[i]!))
  }
  await wait(20_000)
  expect(await longest()).toBeGreaterThan(9_900)
  await box.enqueue('note', {}, { id: 'n1' })
  await wait(1_100)
  expect(await longest()).toBeLessThanOrEqual(2_050)
})
