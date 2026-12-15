// @vitest-environment jsdom
// An agent renamed while the account log could not be followed (a break, or too far behind: @@@jump). My list read
// again carries only the people of its rows (a DM's other side), and the log's `agent_changed` listener has no resync, so an
// agent held only from a group's seats keeps its old name until something reads it again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asked, backend, goOffline, goOnline, logs, resetBackend, startAccount, wait } from './account'

vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const { lookAtRosters, rosterCell } = await import('../../../../../apps/desktop/src/lib/rosterChanges')
const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')
const { imSelectors } = await import('../../../../../apps/desktop/src/lib/imRepository')

type Account = Awaited<ReturnType<typeof startAccount>>
let at: Account | null = null

beforeEach(() => {
  resetBackend()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  const { server } = backend
  server.add('dm1', 'dm'); server.add('g1', 'group')
  // The server's my_list says each DM's other side as that person is now.
  const myList = server.myList.bind(server)
  server.myList = (ids) => {
    const answer = myList(ids)
    return { ...answer, people: answer.people.map(person => ({ ...person, display_name: backend.people.get(person.id) ?? person.display_name })) }
  }
  backend.rosters.set('g1', { v: 1, seats: [['me', 'member', 'human', null], ['helper', 'member', 'agent', null]] })
})
afterEach(async () => { await at?.stop(); at = null; await wait(2_000); vi.useRealTimers() })

const name = (id: string) => imSelectors.identitiesById(at!.repository.snapshot())[id]?.display_name

describe('an agent renamed across a break of the account log', () => {
  it.each([
    ['its group\'s seats are not looked at', false],
    ['its group\'s seats are looked at (the member list is open)', true],
  ])('only in a group, %s: its new name comes back; a DM\'s other side is renamed by my list', async (_case, looking) => {
    at = await startAccount(createMemoryLocalSyncDb())
    await wait(1_000)
    // Held from the group's seats, as a member list or a message's sender draws it.
    const stopLooking = lookAtRosters(['g1'])
    await rosterCell('me', 'g1')
    await wait(500)
    if (!looking) stopLooking()
    expect(name('helper')).toBe('helper')
    expect(name('peer-of-dm1')).toBe('dm1')

    goOffline()
    await wait(1_000)
    backend.people.set('helper', 'Helper renamed'); logs('agent_changed', { agent_user_id: 'helper' })
    backend.people.set('peer-of-dm1', 'DM peer renamed'); logs('agent_changed', { agent_user_id: 'peer-of-dm1' })
    asked.length = 0
    goOnline(); link.os(true)
    await wait(30_000)

    const reads = asked.map(call => call.name)
    expect(name('peer-of-dm1')).toBe('DM peer renamed') // control: my list carries the DM's other side
    // Looked at: the group's seats are read again after the break, and they carry the people as they are now.
    expect(reads.includes('list_rosters')).toBe(looking)
    // Not looked at: nothing after the break names it, so nothing reads it (red: the old name stays).
    expect(name('helper')).toBe('Helper renamed')
    if (looking) stopLooking()
  })
})
