// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange, IDBObjectStore as FakeObjectStore } from 'fake-indexeddb'
import { emptyConversation } from '../../../../apps/desktop/src/lib/sync/conversation'
import { displayIdentity } from '../../../support/testHarness'
import { IM_STORE_NAMES, openLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { ownDatabases } from '../../../support/ownIndexedDb'

// #3956: every account revision was a `view` row written, then deleted once acknowledged. Chromium keeps each deleted
// row's `accountId` index entry, and the readonly startup read walked all of them (1.3M on one install, ~6.7 s).
// Reads and clears go by the account's primary-key range instead and never touch a secondary index.
const keys = (rows: Record<string, Array<{ accountId: string; id?: unknown }>>) =>
  Object.fromEntries(Object.entries(rows).map(([store, values]) => [store, values.map((row) => `${row.accountId}/${String(row.id)}`)]))

const room = (accountId: string, id: string) => ({ accountId, id, value: { chat_id: id, v: 1, seats: [] } })

async function seeded() {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const factory = new IDBFactory()
  // The prototype spies in this file act on this test's databases only, never on another file's store still running here.
  const own = ownDatabases(factory)
  const adapter = await openLocalSyncDb(factory)
  // 'account-a' is a prefix of 'account-ab': the key range must still keep them apart.
  await adapter.commit(['account-a', 'account-ab'].flatMap((accountId) => [
    { type: 'put' as const, store: 'identity' as const, value: { accountId, id: 'user-1', value: displayIdentity('user-1') } },
    { type: 'put' as const, store: 'roster' as const, value: room(accountId, 'live') },
    { type: 'put' as const, store: 'chat' as const, value: { accountId, id: 'chat-1', value: emptyConversation('chat-1'), alias: null } },
  ]))
  // Rows written and deleted again, as the account log once did for every revision.
  for (let revision = 0; revision < 50; revision += 1) {
    await adapter.commit([{ type: 'put', store: 'roster', value: room('account-a', `gone:${revision}`) }])
    await adapter.commit([{ type: 'delete', store: 'roster', key: ['account-a', `gone:${revision}`] }])
  }
  return { adapter, own }
}

describe('local IM cache reads and clears by account key range (#3956)', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('loads, clears and retires without opening any secondary index', async () => {
    const { adapter, own } = await seeded()
    const index = vi.fn(), ownIndex = FakeObjectStore.prototype.index
    vi.spyOn(FakeObjectStore.prototype, 'index').mockImplementation(function (this: InstanceType<typeof FakeObjectStore>, ...args: Parameters<typeof ownIndex>) {
      if (own(this.transaction.db)) index(...args)
      return ownIndex.apply(this, args)
    })
    expect(keys(await adapter.loadAccount('account-a'))).toMatchObject({
      roster: ['account-a/live'], identity: ['account-a/user-1'], chat: ['account-a/chat-1'],
    })
    await adapter.commit([{ type: 'clearAccount', accountId: 'account-a' }])
    await adapter.retireAccount!('account-ab')
    expect(index).not.toHaveBeenCalled()
    adapter.close()
  })

  it('every store a clear touches is keyed by accountId first, so the key range holds all of an account', async () => {
    // A store added later whose primary key does not start with accountId would keep its rows through a clear or a
    // retirement (and never load them). This reads the real schema, so such a store fails here.
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory()
    ;(await openLocalSyncDb(factory)).close()
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('gugu.localSync.v2')
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
    })
    const stores = [...db.objectStoreNames].filter((name) => !['retired_accounts', 'migration', 'account_epochs', 'account_reclaim'].includes(name))
    expect(stores.sort()).toEqual([...IM_STORE_NAMES].sort())
    const write = db.transaction(stores, 'readwrite')
    for (const name of stores) {
      const keyPath = write.objectStore(name).keyPath
      expect(Array.isArray(keyPath) ? keyPath[0] : keyPath, `${name} keyPath`).toBe('accountId')
      for (const accountId of ['account-a', 'account-ab']) {
        write.objectStore(name).put({ ...Object.fromEntries([keyPath].flat().map((part) => [part, `${part}-1`])), accountId, value: {} })
      }
    }
    await new Promise((resolve, reject) => { write.oncomplete = resolve; write.onabort = () => reject(write.error) })
    db.close()
    const adapter = await openLocalSyncDb(factory)
    await adapter.retireAccount!('account-a')
    adapter.close()
    const after = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('gugu.localSync.v2')
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
    })
    const read = after.transaction(stores, 'readonly')
    const owners = await Promise.all(stores.map((name) => new Promise<string[]>((resolve, reject) => {
      const request = read.objectStore(name).getAll()
      request.onsuccess = () => resolve((request.result as Array<{ accountId: string }>).map((row) => row.accountId)); request.onerror = () => reject(request.error)
    })))
    after.close()
    expect(Object.fromEntries(stores.map((name, n) => [name, owners[n]]))).toEqual(Object.fromEntries(stores.map((name) => [name, ['account-ab']])))
  })

  it('pages reads, hides old rows before reclamation, and resumes an interrupted sweep without deleting the new generation', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory()
    const own = ownDatabases(factory)
    const original = await openLocalSyncDb(factory)
    const padding = 'x'.repeat(2_048)
    for (let offset = 0; offset < 1_000; offset += 100) {
      await original.commit(Array.from({ length: 100 }, (_, index) => ({
        type: 'put' as const, store: 'roster' as const,
        value: { ...room('account-a', String(offset + index).padStart(4, '0')), padding },
      })))
    }
    await original.commit([{ type: 'put', store: 'roster', value: room('account-ab', 'other') }])
    const cursor = FakeObjectStore.prototype.openCursor
    const samples: Array<{ rows: number; bytes: number; ms: number }> = []
    const save = (sample: (typeof samples)[number], value: unknown) => {
      sample.rows++
      sample.bytes += new TextEncoder().encode(JSON.stringify(value)).length
    }
    const cursors = vi.spyOn(FakeObjectStore.prototype, 'openCursor').mockImplementation(function (this: InstanceType<typeof FakeObjectStore>, ...args: Parameters<typeof cursor>) {
      const request = cursor.call(this, ...args)
      if (own(this.transaction.db) && this.name === 'roster') {
        const sample = { rows: 0, bytes: 0, ms: 0 }, started = performance.now()
        request.addEventListener('success', () => { if (request.result) save(sample, request.result.value) })
        this.transaction.addEventListener('complete', () => { sample.ms = performance.now() - started; samples.push(sample) })
      }
      return request
    })
    const stale = await openLocalSyncDb(factory)
    expect((await stale.loadAccount('account-a')).roster).toHaveLength(1_000)
    expect(Math.max(...samples.map(sample => sample.rows))).toBeLessThanOrEqual(128)
    expect(Math.max(...samples.map(sample => sample.bytes))).toBeLessThanOrEqual(256 * 1024 + 2_200)
    expect(samples.reduce((sum, sample) => sum + sample.rows, 0)).toBe(1_000)
    cursors.mockRestore()
    const keysBefore = FakeObjectStore.prototype.getAllKeys
    let interrupted = false
    const keysSpy = vi.spyOn(FakeObjectStore.prototype, 'getAllKeys').mockImplementation(function (this: InstanceType<typeof FakeObjectStore>, ...args: Parameters<typeof keysBefore>) {
      const request = keysBefore.call(this, ...args)
      request.addEventListener('success', () => {
        if (own(this.transaction.db) && this.name === 'roster' && request.result.length && !interrupted) {
          interrupted = true
          this.transaction.abort()
        }
      })
      return request
    })
    await original.commit([{ type: 'clearAccount', accountId: 'account-a' }])
    expect((await original.loadAccount('account-a')).roster).toEqual([])
    await expect(stale.commit([{ type: 'put', store: 'roster', value: room('account-a', 'late') }])).rejects.toThrow('another window')
    await original.commit([{ type: 'put', store: 'roster', value: room('account-a', 'new') }])
    await vi.waitFor(() => expect(interrupted).toBe(true))
    keysSpy.mockRestore()
    stale.close()
    original.close()
    const resumed = await openLocalSyncDb(factory)
    const probe = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('gugu.localSync.v2')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await vi.waitFor(async () => {
      const count = await new Promise<number>((resolve, reject) => {
        const request = probe.transaction('roster').objectStore('roster').count(IDBKeyRange.bound(['account-a'], ['account-a', []]))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      expect(count).toBe(0)
    })
    expect(keys(await resumed.loadAccount('account-a')).roster).toEqual(['account-a/new'])
    expect(keys(await resumed.loadAccount('account-ab')).roster).toEqual(['account-ab/other'])
    resumed.close()
    probe.close()
  })

  it('keeps an account whose id the cleared one prefixes, and lands the clear before the put queued after it', async () => {
    const { adapter } = await seeded()
    const other = await adapter.loadAccount('account-ab')
    expect(keys(other)).toMatchObject({ roster: ['account-ab/live'], identity: ['account-ab/user-1'] })
    await adapter.commit([
      { type: 'clearAccount', accountId: 'account-a' },
      { type: 'put', store: 'roster', value: room('account-a', 'after-clear') },
    ])
    expect(keys(await adapter.loadAccount('account-a'))).toMatchObject({ roster: ['account-a/after-clear'], identity: [], chat: [] })
    expect(await adapter.loadAccount('account-ab')).toEqual(other)
    await adapter.retireAccount!('account-a')
    expect(Object.values(await adapter.loadAccount('account-a')).flat()).toEqual([])
    expect(await adapter.loadAccount('account-ab')).toEqual(other)
    adapter.close()
  })
})
