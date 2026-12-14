// @vitest-environment jsdom
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, expect, it, vi } from 'vitest'
import { openImRepository, type ImRepositoryTransaction, type OutboxRecord } from '../../../../apps/desktop/src/lib/imRepository'
import { AccountCacheResetError, openLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'

import { askingPeople, type PeopleAsk } from '../../../../apps/desktop/src/lib/displayIdentity'
import { displayIdentity } from '../../../support/testHarness'
import { createCellTable } from '../../../../apps/desktop/src/lib/sync/cells'
import { createRosters } from '../../../../apps/desktop/src/lib/sync/rosters'
import { rosterKey } from '../../../../apps/desktop/src/lib/sync/listEvents'
import { createClock } from '../../../../apps/desktop/src/lib/connection/clock'

const owner = 'reset-fixture'
const room = (id: string) => ({ chat_id: id, v: 1, seats: [] })
const record: OutboxRecord = {
  clientMessageId: 'unsent', chatId: 'room', senderUserId: owner,
  payload: { content: 'a local draft', contentType: 'text', toUserIds: null, replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
  state: 'pending', attempts: 0, lastError: null, enqueuedAt: '2026-12-12T00:00:00Z', updatedAt: '2026-12-12T00:00:00Z',
}
const ids = (rows: ReadonlyArray<{ [key: string]: unknown }>) => rows.map(row => String(row.id)).sort()
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function opened() {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const factory = new IDBFactory()
  const aDb = await openLocalSyncDb(factory), bDb = await openLocalSyncDb(factory)
  await bDb.commit([
    { type: 'put', store: 'roster', value: { accountId: owner, id: 'old', value: room('old') } },
    { type: 'put', store: 'outbox', value: { accountId: owner, id: record.clientMessageId, value: record } },
  ])
  const a = await openImRepository(owner, { adapter: aDb }), b = await openImRepository(owner, { adapter: bDb })
  return { a, b, aDb, bDb, close: () => { a.close(); b.close(); aDb.close(); bDb.close() } }
}

it('rejects pre-reset writes, reloads that generation, and takes the next write without reopening', async () => {
  const f = await opened()
  const writing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  try {
    const snapshots: string[][] = []
    f.a.subscribe(s => s.roster, rows => snapshots.push(ids(rows)))
    const pending = f.a.transaction(async tx => { tx.putRoster(room('too-late')); writing.resolve(); await release.promise })
    const pendingRejected = expect(pending).rejects.toThrow('another window')
    await writing.promise
    const second = vi.fn((tx: ImRepositoryTransaction) => { tx.putRoster(room('queued-before-reset')) })
    const queuedRejected = expect(f.a.transaction(second)).rejects.toThrow('another window')
    await f.b.transaction(tx => { tx.clear(); tx.putRoster(room('new-generation')) })
    release.resolve()
    await Promise.all([pendingRejected, queuedRejected])
    expect(second).not.toHaveBeenCalled()
    expect(snapshots.at(-1)).toEqual(['new-generation'])
    expect(f.a.snapshot().outbox.map(row => row.value)).toEqual([record])
    await f.a.transaction(tx => { tx.putRoster(room('next')) })
    expect(ids((await f.bDb.loadAccount(owner)).roster)).toEqual(['new-generation', 'next'])

    await f.b.transaction(tx => { tx.clear(); tx.putRoster(room('second-generation')) })
    await expect(f.a.transaction(tx => { tx.putRoster(room('stale-again')) })).rejects.toThrow('another window')
    await f.a.transaction(tx => { tx.putRoster(room('next-again')) })
    const fresh = await f.bDb.loadAccount(owner)
    expect(ids(fresh.roster)).toEqual(['next-again', 'second-generation'])
    expect(ids(fresh.outbox)).toEqual(['unsent'])
  } finally { release.resolve(); f.close() }
})

it('does not use roster contradictions from the retired generation after a cross-window reset', async () => {
  const f = await opened()
  const release = Promise.withResolvers<void>()
  const answered = Promise.withResolvers<PeopleAsk>()
  const heard = vi.fn()
  const stop = f.a.onContradicted(heard)
  const person = (display_name: string) => ({ ...displayIdentity('peer'), display_name })
  const read = askingPeople(async sent => {
    answered.resolve(sent)
    await release.promise
    await f.a.putIdentities([person('read')], sent)
  })
  try {
    await answered.promise
    await f.a.putSaid([person('roster')])
    await f.b.reset()
    await expect(f.a.transaction(tx => tx.putRoster(room('retired')))).rejects.toThrow('another window')
    release.resolve()
    await read
    expect(heard).not.toHaveBeenCalled()
    expect(f.a.snapshot().identity.map(row => row.value.display_name)).toEqual(['read'])
    expect(f.a.snapshot().roster).toEqual([])
  } finally { release.resolve(); await read.catch(() => {}); stop(); f.close() }
})

it('does not let a stale clear copy a previous generation’s outbox into the new one', async () => {
  const f = await opened()
  try {
    await f.b.transaction(tx => { tx.clear(); tx.putRoster(room('replacement')) })
    await f.b.transaction(tx => { tx.delete('outbox', [owner, record.clientMessageId]) })
    const newDraft = { ...record, clientMessageId: 'new-unsent' }
    await f.bDb.commit([{ type: 'put', store: 'outbox', value: { accountId: owner, id: newDraft.clientMessageId, value: newDraft } }])
    await expect(f.a.transaction(tx => { tx.clear(); tx.putRoster(room('stale-rebuild')) })).rejects.toThrow('another window')
    await f.a.transaction(tx => { tx.putRoster(room('fresh')) })
    const fresh = await f.bDb.loadAccount(owner)
    expect(ids(fresh.roster)).toEqual(['fresh', 'replacement'])
    expect(ids(fresh.outbox)).toEqual(['new-unsent'])
    expect(fresh.outbox[0].value).toEqual(newDraft)
  } finally { f.close() }
})

it('does not publish old rows when the reload fails, and retries the reload on a later write', async () => {
  const f = await opened()
  try {
    await f.b.transaction(tx => { tx.clear(); tx.putRoster(room('replacement')) })
    const read = vi.spyOn(f.aDb, 'loadAccount').mockRejectedValueOnce(new Error('temporary local open failure'))
    await expect(f.a.transaction(tx => { tx.putRoster(room('old-intent')) })).rejects.toThrow('another window')
    expect(f.a.snapshot().roster).toEqual([])
    expect(read).toHaveBeenCalledTimes(1)
    await f.a.transaction(tx => { tx.putRoster(room('fresh')) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(ids(f.a.snapshot().roster)).toEqual(['fresh', 'replacement'])
    expect(ids(f.a.snapshot().outbox)).toEqual(['unsent'])
  } finally { f.close() }
})

it('discards roster persistence retries from the reset view rather than copying its old cells back', async () => {
  const table = createCellTable(owner)
  const clock = { ...createClock(() => true), failed: vi.fn(), done: vi.fn() }
  const store = vi.fn().mockRejectedValueOnce(new Error('temporary disk fault')).mockRejectedValueOnce(new AccountCacheResetError()).mockResolvedValue(undefined)
  const stop = () => {}
  const off = () => stop
  const rosters = createRosters({ table, clock, store, lined: () => true, connection: { onAnswered: off, settled: () => true, answering: () => false },
    link: { onLook: off, onReturn: off }, read: async () => { throw new Error('No room is being watched') },
    people: async () => {}, heard: async () => { throw new Error('No roster is being heard') }, changed: stop, moved: stop, unnamed: stop })
  const caught = () => Promise.resolve()
  const say = (id: string) => table.write([{ kind: 'fact', key: rosterKey(id), v: '1', sent: table.send(), value: room(id) }])
  try {
    say('old-a')
    await caught()
    expect(clock.failed).toHaveBeenCalledTimes(1)
    say('old-b')
    await caught()
    expect(clock.failed).toHaveBeenCalledTimes(1)
    expect(clock.done).toHaveBeenCalledWith('rosters:store')
    say('new')
    await caught()
    expect([...store.mock.calls.at(-1)![0].keys()]).toEqual(['new'])
  } finally { rosters.stop() }
})
