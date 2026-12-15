import { afterEach, beforeEach, expect, it } from 'vitest'
import { openImRepository, type AccountImRepository } from '@/lib/imRepository'
import { askingPeople, askPeople, type PeopleAsk } from '@/lib/displayIdentity'
import { createMemoryLocalSyncDb } from '@/lib/localSyncDb'
import { displayIdentity } from '../../../support/testHarness'

// @@@people-said — what an event said of a person is kept only while a read asked before it is under way and the cache it was
// said against stands: an answer asked earlier that says other is then read again; after, there is nothing it should check.

const accountId = 'said-owner'
let adapter: ReturnType<typeof createMemoryLocalSyncDb>
let repository: AccountImRepository
let heard: Array<ReadonlyMap<string, number>>
let stopHearing: () => void

const person = (id: string, display_name: string) => ({ ...displayIdentity(id), display_name })
async function open(id = accountId): Promise<void> {
  repository = await openImRepository(id, { adapter })
  heard = []
  stopHearing = repository.onContradicted(said => heard.push(new Map(said)))
}
const contradicted = () => heard.flatMap(said => [...said.keys()])

/** A read of people under way: it lands its answer, or is given up; `sent` is its ask. */
function reading(): { sent: () => PeopleAsk; land: (rows: unknown[]) => Promise<void>; giveUp: () => Promise<void> } {
  const gate = Promise.withResolvers<unknown[] | null>()
  let sent: PeopleAsk | undefined
  const done = askingPeople(async (ask) => {
    sent = ask
    const rows = await gate.promise
    if (!rows) throw new Error('given up')
    await repository.putIdentities(rows, ask)
  }).catch(() => {})
  return { sent: () => sent!, land: async rows => { gate.resolve(rows); await done }, giveUp: async () => { gate.resolve(null); await done } }
}

beforeEach(async () => {
  adapter = createMemoryLocalSyncDb()
  await open()
})

afterEach(() => {
  stopHearing()
  repository.close()
  adapter.close()
})

it('an earlier read still under way: its answer that says other than the event is read again', async () => {
  const read = reading()
  await repository.putSaid([person('peer', 'A')])
  await read.land([person('peer', 'B')])
  expect(contradicted()).toEqual(['peer'])
})

it('an earlier read given up: nothing is kept for it, a stray answer of its ask checks nothing', async () => {
  const read = reading()
  await repository.putSaid(Array.from({ length: 512 }, (_, i) => person(`p${i}`, 'A')))
  await read.giveUp()
  await repository.putIdentities(Array.from({ length: 512 }, (_, i) => person(`p${i}`, 'B')), read.sent())
  expect(contradicted()).toEqual([])
})

it('no read under way when the event comes: nothing is kept', async () => {
  const before = askPeople()
  await repository.putSaid([person('peer', 'A')])
  await repository.putIdentities([person('peer', 'B')], before)
  expect(contradicted()).toEqual([])
})

it.each([
  ['the cache is cleared', () => repository.transaction(tx => tx.clear())],
  ['the cache is reset', () => repository.reset()],
  ['the person is deleted', () => repository.transaction(tx => tx.delete('identity', [accountId, 'peer']))],
])('%s: what the event said goes with it, an earlier answer landing after checks nothing', async (_, discard) => {
  const read = reading()
  await repository.putSaid([person('peer', 'A')])
  await discard()
  await read.land([person('peer', 'B')])
  expect(contradicted()).toEqual([])
})

it.each([
  ['reopened', accountId],
  ['switched to another account', 'said-other'],
])('the repository %s: an earlier answer landing in it checks nothing', async (_, next) => {
  const read = reading()
  await repository.putSaid([person('peer', 'A')])
  stopHearing(); repository.close()
  await open(next)
  await read.land([person('peer', 'B')])
  expect(contradicted()).toEqual([])
})
