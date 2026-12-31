// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, expect, it, vi } from 'vitest'
import { createOutbox, type Outbox, type OutboxItem, type OutboxStorage } from '../../../../apps/desktop/src/lib/outbox/core'
import { openOutboxStorage } from '../../../../apps/desktop/src/lib/outbox/storage'
import { fakeAccount, memoryStorage } from '../store/chatOutboxHarness'

const boxes: Outbox[] = []
afterEach(() => { for (const box of boxes.splice(0)) box.dispose() })

const quiet = { name: 'note', lane: () => 'ordered', ready: () => false, send: vi.fn(async () => undefined) }
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength
function open(storage: OutboxStorage) {
  const box = createOutbox({ storage, account: fakeAccount('me'), now: () => 1 })
  boxes.push(box)
  return box
}
function row(id: string, order: number, state: OutboxItem['state'], dependsOn: string[] = []): OutboxItem {
  return { accountId: 'me', id, kind: 'note', lane: 'ordered', order, dependsOn, payload: { text: 'sample' }, state, attempts: 0, rev: 0 }
}

it.each([32, 9_000])('concurrent intents coalesce behind a held commit without exceeding the count or byte budget (%i-byte bodies)', async size => {
  const storage = openOutboxStorage(new IDBFactory())
  const first = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const batches: OutboxItem[][] = []
  const write = async (owner: string, puts: readonly OutboxItem[], removes: readonly string[]) => {
    batches.push([...puts])
    if (batches.length === 1) { first.resolve(); await release.promise }
    return storage.write(owner, puts, removes)
  }
  const box = open({ ...storage, write })
  box.register(quiet)
  await box.loaded()
  const ids = Array.from({ length: 310 }, (_, i) => `n-${i}`)
  const accepted: string[] = []
  const writes = ids.map(id => box.enqueue('note', 'x'.repeat(size), { id }).then(item => { accepted.push(item.id); return item }))
  await first.promise
  expect(batches.map(batch => batch.length)).toEqual([1])
  expect(accepted).toEqual([])
  expect(box.items()).toEqual([])
  release.resolve()
  await Promise.all(writes)
  expect(accepted).toEqual(ids)
  expect(batches.flat().map(item => item.id)).toEqual(ids)
  expect(batches.some(batch => batch.length > 1)).toBe(true)
  expect(Math.max(...batches.map(batch => batch.length))).toBeLessThanOrEqual(32)
  expect(Math.max(...batches.map(batch => batch.reduce((n, item) => n + bytes(item), 0)))).toBeLessThanOrEqual(128 * 1024)
  if (size === 9_000) expect(Math.max(...batches.map(batch => batch.length))).toBeLessThan(32)
  expect(new Set((await storage.list('me')).map(item => item.id))).toEqual(new Set(ids))
})

it('does not publish recovered rows until the last bounded write-back commits', async () => {
  const storage = memoryStorage()
  const old = Array.from({ length: 73 }, (_, i) => row(`old-${i}`, i, 'sending'))
  await storage.write('me', old, [])
  const second = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const lengths: number[] = []
  storage.beforeWrite = async puts => {
    lengths.push(puts.length)
    if (lengths.length === 2) { second.resolve(); await release.promise }
  }
  const box = open(storage)
  box.register(quiet)
  const loading = box.loaded()
  await Promise.race([second.promise, loading])
  expect(lengths).toEqual([32, 32])
  expect(box.items()).toEqual([])
  release.resolve()
  await loading
  expect(lengths).toEqual([32, 32, 9])
  expect(box.items().map(item => item.state)).toEqual(old.map(() => 'queued'))
})

it('replays a partially materialized discard after restart without sending the parent or any child', async () => {
  const storage = memoryStorage()
  const children = Array.from({ length: 75 }, (_, i) => row(`child-${i}`, i + 1, 'queued', ['parent']))
  await storage.write('me', [row('parent', 0, 'queued'), ...children], [])
  const box = open(storage)
  box.register(quiet)
  await box.loaded()
  let childBatches = 0
  storage.beforeWrite = async (puts, removes) => {
    expect(puts.length + removes.length).toBeLessThanOrEqual(32)
    if (puts.some(item => item.id.startsWith('child-')) && ++childBatches === 2) throw new Error('storage lost halfway')
  }
  await box.discard('parent')
  expect(storage.rows.get('me/parent')?.discardFence).toBe(true)
  expect(storage.rows.get('me/child-0')?.state).toBe('failed')
  expect(storage.rows.get('me/child-74')?.state).toBe('queued')
  expect(box.items()).toHaveLength(75)
  expect(box.items().every(item => item.failure?.reason === 'dependency')).toBe(true)
  box.dispose()

  storage.beforeWrite = async (puts, removes) => { expect(puts.length + removes.length).toBeLessThanOrEqual(32) }
  const reopened = open(storage)
  const send = vi.fn(async () => undefined)
  reopened.register({ ...quiet, ready: () => true, send })
  await reopened.loaded()
  expect(send).not.toHaveBeenCalled()
  expect(storage.rows.has('me/parent')).toBe(false)
  expect([...storage.rows.values()].every(item => item.failure?.reason === 'dependency')).toBe(true)
})

it('holds a concurrent dependent until the durable discard decision and does not send it', async () => {
  const storage = memoryStorage()
  await storage.write('me', [row('parent', 0, 'queued')], [])
  const box = open(storage)
  box.register(quiet)
  await box.loaded()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  storage.beforeWrite = async (_puts, removes) => {
    if (removes.includes('parent')) { entered.resolve(); await release.promise }
  }
  const discarded = box.discard('parent')
  await entered.promise
  const queued = box.enqueue('note', {}, { id: 'dependent', dependsOn: ['parent'] })
  expect(box.get('dependent')).toBeUndefined()
  release.resolve()
  await discarded
  expect((await queued).failure?.reason).toBe('dependency')
  expect(storage.rows.get('me/dependent')?.state).toBe('failed')
})

const outboxError = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ error: outboxError }) }))

it('rejects and logs only the uncloneable row in one physical batch', async () => {
  outboxError.mockClear()
  const storage = openOutboxStorage(new IDBFactory())
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const batches: string[][] = []
  const box = open({
    ...storage,
    async write(owner, puts, removes) {
      batches.push(puts.map(item => item.id))
      if (batches.length === 1) { entered.resolve(); await release.promise }
      // The queue takes plain data only, so a row the database refuses is made here, under it.
      await storage.write(owner, puts.map(item => item.id === 'n-15' ? { ...item, payload: { cannotClone: () => null } } : item), removes)
    },
  })
  box.register(quiet)
  await box.loaded()
  const held = box.enqueue('note', {}, { id: 'held' })
  await entered.promise
  const ids = Array.from({ length: 31 }, (_, i) => `n-${i}`)
  const results = Promise.allSettled(ids.map((id, i) =>
    box.enqueue('note', { i }, { id })))
  for (let i = 0; i < 62; i++) await Promise.resolve()
  release.resolve()
  await held
  const outcomes = await results
  expect(batches).toEqual([['held'], ids])
  expect(outcomes.map(result => result.status)).toEqual(ids.map((_, i) => i === 15 ? 'rejected' : 'fulfilled'))
  expect((await storage.list('me')).map(item => item.id).sort()).toEqual(['held', ...ids.filter((_, i) => i !== 15)].sort())
  expect(box.get('n-15')).toBeUndefined()
  expect(outboxError).toHaveBeenCalledExactlyOnceWith(
    { error: 'Error: Outbox rejected 1 row(s): DataCloneError' }, 'outbox write failed',
  )
})

it('never deletes the parent if a dependent replacement fails', async () => {
  const storage = openOutboxStorage(new IDBFactory())
  const parent = row('parent', 1, 'queued')
  const child = row('child', 2, 'queued', ['parent'])
  await storage.write('me', [parent, child], [])
  await expect(storage.write('me', [
    row('sibling', 3, 'failed', ['parent']), { ...child, payload: () => null },
  ], ['parent'], true)).rejects.toThrow()
  expect(await storage.list('me')).toEqual([child, parent])
})

it('a same-account reentry waits for a discard already on its way to disk, not for the old view', async () => {
  const storage = memoryStorage()
  await storage.write('me', [row('parent', 1, 'queued'), row('child', 2, 'queued', ['parent'])], [])
  const account = fakeAccount('me')
  const box = createOutbox({ storage, account })
  boxes.push(box)
  box.register(quiet)
  await box.loaded()
  const entering = Promise.withResolvers<void>()
  const commit = Promise.withResolvers<void>()
  storage.beforeWrite = async (_puts, removes) => {
    if (removes.includes('parent')) { entering.resolve(); await commit.promise }
  }
  const discarding = box.discard('parent')
  await entering.promise
  account.set(null)
  await box.loaded()
  account.set('me')
  const reentry = box.loaded()
  await Promise.resolve()
  expect(box.items()).toEqual([])
  commit.resolve()
  await discarding
  await reentry
  expect(box.get('parent')).toBeUndefined()
  expect(box.get('child')?.failure?.reason).toBe('dependency')
})

it('rejects every admission in a failed physical batch, not the following commit', async () => {
  const base = openOutboxStorage(new IDBFactory())
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const write = async (owner: string, puts: readonly OutboxItem[], removes: readonly string[]) => {
    if (puts.some(item => item.id === 'held')) { entered.resolve(); await release.promise }
    if (puts.some(item => item.id === 'a')) throw new Error('one physical batch aborted')
    return base.write(owner, puts, removes)
  }
  const box = open({ ...base, write })
  box.register(quiet)
  await box.loaded()
  const held = box.enqueue('note', {}, { id: 'held' })
  await entered.promise
  const queued = Promise.allSettled(['a', 'b', 'c'].map(id => box.enqueue('note', {}, { id })))
  // Let all three logical requests reach the FIFO behind the held transaction.
  for (let i = 0; i < 12; i++) await Promise.resolve()
  release.resolve()
  await held
  expect((await queued).map(result => result.status)).toEqual(['rejected', 'rejected', 'rejected'])
  await box.enqueue('note', {}, { id: 'next' })
  expect(box.items().map(item => item.id)).toEqual(['held', 'next'])
  expect((await base.list('me')).map(item => item.id)).toEqual(['held', 'next'])
})

it('a merge inherits its earlier dependency while that parent is being discarded', async () => {
  const storage = memoryStorage()
  await storage.write('me', [row('parent', 0, 'queued'), row('child', 1, 'queued', ['parent'])], [])
  const box = open(storage)
  box.register({ ...quiet, merge: (_old, next) => next })
  await box.loaded()
  const entered = Promise.withResolvers<void>()
  const commit = Promise.withResolvers<void>()
  storage.beforeWrite = async (_puts, removes) => {
    if (removes.includes('parent')) { entered.resolve(); await commit.promise }
  }
  const discarded = box.discard('parent')
  await entered.promise
  const merge = box.enqueue('note', { text: 'latest' }, { id: 'child' })
  commit.resolve()
  await discarded
  expect(await merge).toMatchObject({ payload: { text: 'latest' }, failure: { reason: 'dependency' } })
  expect(storage.rows.get('me/child')).toMatchObject({ state: 'failed', rev: 1 })
})

it('preserves a supported indivisible large item without joining it to a short batch', async () => {
  const storage = openOutboxStorage(new IDBFactory())
  const first = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const written: string[][] = []
  const box = open({
    ...storage,
    async write(owner, puts, removes) {
      written.push(puts.map(item => item.id))
      if (written.length === 1) { first.resolve(); await release.promise }
      await storage.write(owner, puts, removes)
    },
  })
  box.register(quiet)
  await box.loaded()
  const text = '界'.repeat(60_000)
  const writes = ['first', 'large', 'a', 'b'].map(id => box.enqueue('note', id === 'large' ? text : id, { id }))
  await first.promise
  release.resolve()
  await Promise.all(writes)
  expect(written.find(group => group.includes('large'))).toEqual(['large'])
  expect((await storage.list('me')).find(item => item.id === 'large')?.payload).toBe(text)
})
