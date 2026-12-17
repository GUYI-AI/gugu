// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ownDatabases } from '../../../support/ownIndexedDb'

const legacyIndex = 'timeline-index'
const currentIndex = 'timeline-index-v2'
const active = 'bounded:device:current'

async function openStore(factory: IDBFactory) {
  const { getAgentWatchStore } = await import('@renderer/lib/remote-sessions/local-store')
  return getAgentWatchStore(factory)
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function seed(keys: string[]) {
  const factory = new IDBFactory()
  const opening = factory.open('gugu.agentWatch.v1', 1)
  opening.onupgradeneeded = () => {
    for (const name of ['meta', 'sessions', 'timeline']) opening.result.createObjectStore(name, { keyPath: 'key' })
  }
  const db = await requestResult(opening)
  const tx = db.transaction(['meta', 'sessions', 'timeline'], 'readwrite')
  const done = new Promise<void>((resolve) => { tx.oncomplete = () => resolve() })
  const put = (name: string, key: string, value: string) => tx.objectStore(name).put({ key, savedAt: 1, value })
  for (const key of keys) put('timeline', key, key.startsWith('native:') ? 'p'.repeat(2 * 1024 * 1024) : 'legacy')
  put('timeline', active, 'active')
  put('meta', currentIndex, 'current')
  put('meta', legacyIndex, 'old index')
  put('meta', 'session-directory', 'other metadata')
  put('sessions', 'device', 'session listing')
  await done
  db.close()
  return factory
}

function deletions(own: (db: IDBDatabase) => boolean, abortBatch?: number) {
  const batches: string[][] = []
  const keysByTx = new WeakMap<IDBTransaction, string[]>()
  const original = IDBObjectStore.prototype.delete
  vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
    const result = original.call(this, key)
    if (!own(this.transaction.db) || (this.name !== 'timeline' && this.name !== 'meta')) return result
    let batch = keysByTx.get(this.transaction)
    if (batch === undefined) {
      batch = []
      keysByTx.set(this.transaction, batch)
      batches.push(batch)
      if (batches.length === abortBatch) result.addEventListener('success', () => this.transaction.abort(), { once: true })
    }
    batch.push(String(key))
    return result
  })
  return batches
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('opens and serves current data before sweeping, then removes old rows, orphan chunks and only the old index', async () => {
  const keys = [
    ...Array.from({ length: 80 }, (_, i) => `a-device:${i}`),
    ...Array.from({ length: 18 }, (_, i) => `z:${'字'.repeat(600)}:${i}`),
    'native:retired-anchor', 'native:already-pruned-anchor#0', 'bounded;older',
  ]
  const factory = await seed(keys)
  // Only this test's database: another file's store, still reading in this worker, opens cursors too.
  const own = ownDatabases(factory)
  const batches = deletions(own)
  const valueCursor = vi.fn()
  const openCursor = IDBObjectStore.prototype.openCursor
  vi.spyOn(IDBObjectStore.prototype, 'openCursor').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<typeof openCursor>) {
    if (own(this.transaction.db)) valueCursor(...args)
    return openCursor.apply(this, args)
  })
  const store = await openStore(factory)
  expect(await store.read('timeline', active)).toMatchObject({ value: 'active' })
  expect(await store.read('meta', legacyIndex)).not.toBeNull()
  expect(batches).toEqual([])

  for (let i = 0; i < 24; i++) {
    await vi.advanceTimersByTimeAsync(250)
    if (!(await store.read('meta', legacyIndex))) break
  }

  expect(valueCursor).not.toHaveBeenCalled()
  expect(await store.read('meta', legacyIndex)).toBeNull()
  expect((await store.readAll('timeline')).map(({ key }) => key)).toEqual([active])
  expect(await store.read('meta', currentIndex)).toMatchObject({ value: 'current' })
  expect(await store.read('meta', 'session-directory')).toMatchObject({ value: 'other metadata' })
  expect(await store.read('sessions', 'device')).toMatchObject({ value: 'session listing' })
  expect(batches.flat().sort()).toEqual([...keys, legacyIndex].sort())
  expect(Math.max(...batches.map((batch) => batch.length))).toBe(32)
  expect(Math.max(...batches.map((batch) => new TextEncoder().encode(batch.join('')).byteLength))).toBeLessThanOrEqual(8192)
})

it('commits partial progress, does not advance on abort, and finishes on another open without deleting new writes', async () => {
  const keys = Array.from({ length: 80 }, (_, i) => `device:${String(i).padStart(2, '0')}`)
  const factory = await seed(keys)
  const batches = deletions(ownDatabases(factory), 2)
  const first = await openStore(factory)
  await vi.advanceTimersByTimeAsync(250)
  expect(await first.read('timeline', keys[0]!)).toBeNull()
  expect(await first.read('timeline', keys[32]!)).not.toBeNull()
  await vi.advanceTimersByTimeAsync(250)
  expect(await first.read('timeline', keys[32]!)).not.toBeNull()
  expect(await first.read('meta', legacyIndex)).not.toBeNull()

  vi.resetModules()
  const resumed = await openStore(factory)
  const newer = 'bounded:device:wrote-while-cleaning'
  await first.writeTimeline({ key: newer, savedAt: 2, row: { key: newer, savedAt: 2, bytes: 100 } })
  for (let i = 0; i < 8; i++) {
    await vi.advanceTimersByTimeAsync(250)
    if (!(await resumed.read('meta', legacyIndex))) break
  }
  expect(batches.length).toBeGreaterThan(2)
  expect(batches[2]?.[0]).toBe(keys[32])
  expect(await resumed.read('meta', legacyIndex)).toBeNull()
  expect((await resumed.readAll('timeline')).map(({ key }) => key)).toEqual([active, newer])
  expect((await resumed.read('meta', currentIndex))?.items).toEqual([{ key: newer, savedAt: 2, bytes: 100 }])
})

it('revisits rows from a still-open older tab on the next open and isolates an indivisible long key', async () => {
  const factory = await seed([])
  const batches = deletions(ownDatabases(factory))
  const older = await openStore(factory)
  await vi.advanceTimersByTimeAsync(250)
  expect(await older.read('meta', legacyIndex)).toBeNull()

  const longKey = `older-tab:${'字'.repeat(3000)}`
  await older.put('timeline', { key: longKey, savedAt: 1 })
  await older.put('timeline', { key: 'z-device:later', savedAt: 1 })
  expect(await older.read('timeline', longKey)).not.toBeNull()
  vi.resetModules()
  const current = await openStore(factory)
  for (let i = 0; i < 4; i++) {
    await vi.advanceTimersByTimeAsync(250)
    await current.read('timeline', active)
  }

  expect(batches).toEqual([[legacyIndex], [longKey], ['z-device:later'], [legacyIndex]])
  expect(await current.readAll('timeline')).toEqual([{ key: active, savedAt: 1, value: 'active' }])
})
