// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBDatabase as FakeDatabase, IDBFactory, IDBObjectStore as FakeObjectStore, IDBKeyRange } from 'fake-indexeddb'
import { eraseClosedImAccount, openImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb, openLocalSyncDb, IM_STORE_NAMES } from '../../../../apps/desktop/src/lib/localSyncDb'
import { ownDatabases } from '../../../support/ownIndexedDb'

const room = (chat_id: string) => ({ chat_id, v: 1, seats: [] })
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function rawRows(factory: IDBFactory, owner: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('gugu.localSync.v2'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
  })
  try {
    const transaction = db.transaction(IM_STORE_NAMES, 'readonly')
    const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error) })
    const values = await Promise.all(IM_STORE_NAMES.map(name => new Promise<unknown[]>((resolve, reject) => {
      const request = transaction.objectStore(name).getAll(IDBKeyRange.bound([owner], [owner, []]))
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
    })))
    await done; return values.flat()
  } finally { db.close() }
}
describe('closed original-owner renderer cache', () => {
  it('clears only A real IndexedDB ranges, rejects late A writes and preserves B byte for byte', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory(), adapter = await openLocalSyncDb(factory), a = crypto.randomUUID(), b = crypto.randomUUID()
    const first = await openImRepository(a, { adapter })
    const other = await openImRepository(b, { adapter })
    await first.transaction(tx => tx.putRoster(room('original')))
    await other.transaction(tx => tx.putRoster(room('original')))
    const beforeB = await adapter.loadAccount(b)
    localStorage.setItem('gugu.chatListCache.v2:' + a, 'A legacy')
    localStorage.setItem('gugu.chatListCache.v2:' + b, 'B legacy')
    await eraseClosedImAccount(a, adapter)
    expect(await rawRows(factory, a)).toEqual([])
    expect(localStorage.getItem('gugu.chatListCache.v2:' + a)).toBeNull()
    expect(localStorage.getItem('gugu.chatListCache.v2:' + b)).toBe('B legacy')
    expect(Object.values(await adapter.loadAccount(a)).flat()).toEqual([])
    expect(await adapter.loadAccount(b)).toEqual(beforeB)
    const second = await openLocalSyncDb(factory)
    await expect(second.commit([{ type: 'put', store: 'roster', value: { accountId: a, id: 'other-window', value: room('other-window') } }])).rejects.toThrow('retired')
    await expect(second.commit([{ type: 'clearAccount', accountId: a }])).resolves.toBeUndefined()
    await expect(second.commit([
      { type: 'clearAccount', accountId: a },
      { type: 'put', store: 'roster', value: { accountId: a, id: 'mixed-resurrection', value: room('mixed-resurrection') } },
    ])).rejects.toThrow('Account cache is retired')
    expect(await rawRows(factory, a)).toEqual([])
    await expect(second.commit([{ type: 'put', store: 'roster', value: { accountId: a, id: 'after-normal-clear', value: room('after-normal-clear') } }])).rejects.toThrow('retired')
    second.close()
    const reopened = await openLocalSyncDb(factory)
    await expect(reopened.commit([{ type: 'put', store: 'roster', value: { accountId: a, id: 'reopened', value: room('reopened') } }])).rejects.toThrow('retired')
    expect(await reopened.loadAccount(b)).toEqual(beforeB); reopened.close()
    expect(() => first.transaction(tx => tx.putRoster(room('late')))).toThrow('closed')
    await expect(openImRepository(a, { adapter })).rejects.toThrow('Closed account')
    await other.transaction(tx => tx.putRoster(room('still-active')))
    other.close(); adapter.close()
  })
  it('serializes retirement against a separate connection in both transaction orders', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory(), first = await openLocalSyncDb(factory), second = await openLocalSyncDb(factory)
    const a = crypto.randomUUID(), other = crypto.randomUUID()
    const startedFirst = second.commit([{ type: 'put', store: 'roster', value: { accountId: a, id: 'in-flight', value: room('in-flight') } }])
    await Promise.all([startedFirst, first.retireAccount!(a)])
    expect(await rawRows(factory, a)).toEqual([])
    const retirement = first.retireAccount!(other)
    const late = second.commit([{ type: 'put', store: 'roster', value: { accountId: other, id: 'late', value: room('late') } }])
    const refused = expect(late).rejects.toThrow('retired')
    await retirement; await refused; expect(await rawRows(factory, other)).toEqual([])
    first.close(); second.close()
  })
  it('aborting the logical retirement rolls back the fence and preserves the original generation', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    // Only this test's databases: another file's store still running in this worker must not be aborted or counted.
    const factory = new IDBFactory(), own = ownDatabases(factory), adapter = await openLocalSyncDb(factory), a = crypto.randomUUID()
    await adapter.commit([{ type: 'put', store: 'roster', value: { accountId: a, id: 'original', value: room('original') } }])
    const before = await adapter.loadAccount(a), put = FakeObjectStore.prototype.put
    let aborted = 0
    const failure = vi.spyOn(FakeObjectStore.prototype, 'put').mockImplementation(function(this: InstanceType<typeof FakeObjectStore>, ...args: Parameters<typeof put>) {
      const request = put.apply(this, args)
      if (own(this.transaction.db) && this.name === 'account_reclaim') { this.transaction.abort(); aborted++ }
      return request
    })
    try { await expect(adapter.retireAccount!(a)).rejects.toThrow('IndexedDB transaction failed') } finally { failure.mockRestore() }
    expect(aborted).toBe(1)
    expect(await adapter.loadAccount(a)).toEqual(before)
    await expect(adapter.commit([{ type: 'put', store: 'roster', value: { accountId: a, id: 'not-retired', value: room('not-retired') } }])).resolves.toBeUndefined()
    adapter.close()
  })
  it('a failed physical batch leaves the committed retirement fenced and is reclaimed on reopen', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory(), own = ownDatabases(factory), adapter = await openLocalSyncDb(factory), a = crypto.randomUUID(), b = crypto.randomUUID()
    await adapter.commit([a, b].map(accountId => ({ type: 'put', store: 'roster', value: { accountId, id: 'original', value: room('original') } })))
    const [oldA, oldB] = await Promise.all([rawRows(factory, a), rawRows(factory, b)])
    expect(oldA).toHaveLength(1)
    const remove = FakeObjectStore.prototype.delete
    const attempted: unknown[] = []
    const failure = vi.spyOn(FakeObjectStore.prototype, 'delete').mockImplementation(function(this: InstanceType<typeof FakeObjectStore>, ...args: Parameters<typeof remove>) {
      const request = remove.apply(this, args)
      if (own(this.transaction.db) && this.name === 'roster') { attempted.push(args[0]); this.transaction.abort() }
      return request
    })
    try { await expect(adapter.retireAccount!(a)).rejects.toThrow('IndexedDB transaction failed') } finally { failure.mockRestore() }
    expect(attempted).toEqual([[a, 'original']])
    expect(await rawRows(factory, a)).toEqual(oldA)
    expect(Object.values(await adapter.loadAccount(a)).flat()).toEqual([])
    await expect(adapter.commit([{ type: 'put', store: 'roster', value: { accountId: a, id: 'late', value: room('late') } }])).rejects.toThrow('Account cache is retired')
    adapter.close()
    const reopened = await openLocalSyncDb(factory)
    try {
      await vi.waitFor(async () => { expect(await rawRows(factory, a)).toEqual([]) })
      expect(Object.values(await reopened.loadAccount(a)).flat()).toEqual([])
      expect(await rawRows(factory, b)).toEqual(oldB)
      await expect(reopened.commit([{ type: 'put', store: 'roster', value: { accountId: a, id: 'after-reopen', value: room('after-reopen') } }])).rejects.toThrow('Account cache is retired')
    } finally { reopened.close() }
  })
  it('waits for the original already-started commit before clearing, so its late completion cannot recreate A', async () => {
    const adapter = createMemoryLocalSyncDb(), a = crypto.randomUUID(), entered = deferred(), release = deferred()
    const repository = await openImRepository(a, { adapter })
    const writing = repository.transaction(async tx => { entered.resolve(); await release.promise; tx.putRoster(room('late')) })
    await entered.promise
    let cleared = false
    const cleaning = eraseClosedImAccount(a, adapter).then(() => { cleared = true })
    await Promise.resolve(); expect(cleared).toBe(false)
    release.resolve(); await writing; await cleaning
    expect(Object.values(await adapter.loadAccount(a)).flat()).toEqual([])
  })
  it('drains the production-owned connection when changing accounts before a submitted write settles', async () => {
    const factory = new IDBFactory(), own = ownDatabases(factory), a = crypto.randomUUID(), b = crypto.randomUUID()
    vi.stubGlobal('indexedDB', factory)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const original = await openImRepository(a)
    const close = vi.fn(), ownClose = FakeDatabase.prototype.close
    vi.spyOn(FakeDatabase.prototype, 'close').mockImplementation(function (this: InstanceType<typeof FakeDatabase>) {
      if (own(this)) close()
      return ownClose.call(this)
    })
    const entered = deferred(), release = deferred()
    const submitted = original.transaction(async tx => { tx.putRoster(room('last-of-a')); entered.resolve(); await release.promise })
    let other: Awaited<ReturnType<typeof openImRepository>> | undefined
    try {
      await entered.promise
      original.close()
      expect(() => original.transaction(tx => tx.putRoster(room('too-late')))).toThrow('closed')
      other = await openImRepository(b)
      await other.transaction(tx => tx.putRoster(room('first-of-b')))
      expect(close).not.toHaveBeenCalled()
      release.resolve()
      await submitted
      await vi.waitFor(() => { expect(close).toHaveBeenCalledTimes(1) })
      const reopened = await openImRepository(a)
      try {
        expect(reopened.snapshot().roster.map(row => row.id)).toEqual(['last-of-a'])
        expect(other.snapshot().roster.map(row => row.id)).toEqual(['first-of-b'])
      } finally { reopened.close() }
    } finally { release.resolve(); await submitted; original.close(); other?.close() }
  })
  it('fences an open that began before deletion, including asynchronous loading, before final clearing', async () => {
    const backing = createMemoryLocalSyncDb(), a = crypto.randomUUID(), entered = deferred(), release = deferred()
    const adapter = { ...backing, loadAccount: async (owner: string) => { entered.resolve(); await release.promise; return backing.loadAccount(owner) } }
    const opening = openImRepository(a, { adapter })
    const rejected = expect(opening).rejects.toThrow('Closed account')
    await entered.promise
    const cleaning = eraseClosedImAccount(a, backing)
    release.resolve(); await rejected; await cleaning
    expect(Object.values(await backing.loadAccount(a)).flat()).toEqual([])
  })
})
