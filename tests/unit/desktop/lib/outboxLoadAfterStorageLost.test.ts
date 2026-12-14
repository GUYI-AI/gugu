import { afterEach, expect, it, vi } from 'vitest'
import { createOutbox, type Outbox, type OutboxItem, type OutboxStorage } from '../../../../apps/desktop/src/lib/outbox/core'
import { fakeAccount, memoryStorage } from '../store/chatOutboxHarness'

/**
 * The phone came back from the background with its storage connection gone: the outbox's first read of its rows failed.
 * That failure is reported once; it is not the outbox's answer for the rest of the page. The next write reads the rows
 * again, finds what was queued before, and queues its own.
 */
let box: Outbox
afterEach(() => box.dispose())

it('a failed first load fails the waiting write once, and the next write loads again', async () => {
  const storage = memoryStorage()
  const lost = new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError')
  // A write queued before the loss, still on disk.
  await storage.write('me', [{ accountId: 'me', id: 'old', kind: 'note', lane: 'notes', order: 1, dependsOn: [], payload: { text: 'before' }, state: 'queued', attempts: 0, rev: 0 }], [])
  const list = storage.list
  let lists = 0
  storage.list = (accountId) => { lists += 1; return lists === 1 ? Promise.reject(lost) : list(accountId) }
  const sent: string[] = []
  box = createOutbox({ storage, account: fakeAccount('me') })
  box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push((item.payload as { text: string }).text) } })

  await expect(box.enqueue('note', { text: 'first' }, { id: 'n1' })).rejects.toThrow('server lost')
  expect(storage.rows.has('me/n1')).toBe(false)

  await box.enqueue('note', { text: 'second' }, { id: 'n2' })
  expect(lists).toBe(2)
  await box.settled('n2')
  expect(sent).toEqual(['before', 'second'])
  expect(await box.loaded()).toBe('me')
})

/** A storage whose answers each test scripts: list by call number, write until it says otherwise. */
function scripted(list: (call: number) => Promise<OutboxItem[]>, write: OutboxStorage['write'] = async () => {}) {
  let lists = 0
  return { storage: { list: () => list(++lists), write } as OutboxStorage, lists: () => lists }
}
const row = (id: string, order: number, state: OutboxItem['state']): OutboxItem =>
  ({ accountId: 'me', id, kind: 'note', lane: 'notes', order, dependsOn: [], payload: {}, state, attempts: 0, rev: 0 })
const quiet = { name: 'note', lane: () => 'notes', ready: () => false, async send() { throw new Error('not reached') } }

it('a load whose write-back fails publishes nothing, and the next load starts from the disk', async () => {
  const failed = new Error('write-back refused')
  // The disk had a write that died in flight; by the next read it is gone (another window sent it).
  const { storage } = scripted(async (call) => call === 1 ? [row('old', 9, 'sending')] : [], async () => { throw failed })
  box = createOutbox({ storage, account: fakeAccount('me'), now: () => 1 })
  box.register(quiet)
  await expect(box.loaded()).rejects.toBe(failed)
  expect(box.get('old')).toBeUndefined()
  expect(box.items()).toEqual([])
  storage.write = async () => {}
  expect(await box.loaded()).toBe('me')
  expect(box.items()).toEqual([])
  expect((await box.enqueue('note', {}, { id: 'new' })).order).toBe(1)
})

it('a load is not seen before its write-back is on disk', async () => {
  let confirm!: () => void
  const { storage } = scripted(async () => [row('old', 9, 'sending')], () => new Promise<void>((resolve) => { confirm = resolve }))
  box = createOutbox({ storage, account: fakeAccount('me'), now: () => 1 })
  const loading = box.loaded()
  await vi.waitFor(() => expect(confirm).toBeDefined())
  expect(box.get('old')).toBeUndefined()
  confirm()
  await loading
  expect(box.get('old')?.state).toBe('queued')
})

it('a write-back that lands after the account signed out and back in publishes nothing', async () => {
  const writes: Array<() => void> = []
  const { storage } = scripted(async (call) => call === 1 ? [row('old', 9, 'sending')] : [row('fresh', 1, 'queued')],
    () => new Promise<void>((resolve) => { writes.push(resolve) }))
  const account = fakeAccount('me')
  box = createOutbox({ storage, account, now: () => 1 })
  const stale = box.loaded()
  await vi.waitFor(() => expect(writes).toHaveLength(1))
  account.set(null); await box.loaded()
  account.set('me'); await box.loaded()
  const states: string[] = []
  let publishes = 0
  box.subscribe(() => { publishes += 1 })
  box.register({ ...quiet, onState: (item) => { states.push(item.id) } })
  const before = states.length
  writes[0]()
  await stale
  expect(publishes).toBe(0)
  expect(states.slice(before)).toEqual([])
  expect(box.items().map((item) => item.id)).toEqual(['fresh'])
})

it('a reader woken by the sign-out waits on the new account\'s load', async () => {
  const { storage } = scripted(async () => [])
  const account = fakeAccount('me')
  box = createOutbox({ storage, account, now: () => 1 })
  await box.loaded()
  let during: Promise<string | null> | undefined
  const stop = box.subscribe(() => { during ??= box.loaded() })
  account.set(null)
  stop()
  expect(await during).toBeNull()
})

it('a write whose "sending" could not be saved goes again on its own, with the same id', async () => {
  vi.useFakeTimers()
  try {
    const storage = memoryStorage()
    const sent: string[] = []
    box = createOutbox({ storage, account: fakeAccount('me') })
    await box.loaded()
    let refuse = false
    storage.beforeWrite = async (puts) => { if (refuse && puts.some((item) => item.state === 'sending')) { refuse = false; throw new Error('Connection to Indexed Database server lost. Refresh the page to try again') } }
    refuse = true
    box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push(item.id) } })
    await box.enqueue('note', {}, { id: 'n1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual(['n1'])
    expect(box.items()).toEqual([])
  } finally { vi.useRealTimers() }
})

it('a kick after a failed load loads the rows, and they go', async () => {
  const { storage, lists } = scripted(async (call) => call === 1 ? Promise.reject(new Error('lost')) : [row('old', 1, 'queued')])
  const sent: string[] = []
  box = createOutbox({ storage, account: fakeAccount('me') })
  box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push(item.id) } })
  await expect(box.loaded()).rejects.toThrow('lost')
  box.kick()
  await vi.waitFor(() => expect(sent).toEqual(['old']))
  expect(lists()).toBe(2)
})

const storageLost = () => new Error('Connection to Indexed Database server lost. Refresh the page to try again')

it('a write the network did not take, whose "waiting" could not be saved, goes again on its own once storage is back', async () => {
  vi.useFakeTimers()
  try {
    const storage = memoryStorage()
    let tries = 0
    box = createOutbox({ storage, account: fakeAccount('me') })
    await box.loaded()
    storage.beforeWrite = async (puts) => { if (puts.some((item) => item.state === 'waiting')) throw storageLost() }
    box.register({ name: 'note', lane: () => 'notes', async send() { tries += 1; if (tries === 1) throw new TypeError('Failed to fetch') } })
    await box.enqueue('note', {}, { id: 'n1' })
    let settled = false
    void box.settled('n1').then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(tries).toBe(1)
    storage.beforeWrite = undefined // the storage is back; nothing else happens
    await vi.advanceTimersByTimeAsync(70_000)
    expect(tries).toBe(2)
    expect(settled).toBe(true)
    expect(storage.rows.has('me/n1')).toBe(false)
  } finally { vi.useRealTimers() }
})

it('a write the target took, whose removal could not be saved, settles at once and is taken off the disk once storage is back', async () => {
  vi.useFakeTimers()
  try {
    const storage = memoryStorage()
    const sent: string[] = []
    box = createOutbox({ storage, account: fakeAccount('me') })
    await box.loaded()
    box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push(item.id) } })
    storage.beforeWrite = async (_puts, removes) => { if (removes.length) throw storageLost() }
    await box.enqueue('note', {}, { id: 'n1' })
    let settled = false
    void box.settled('n1').then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(true)
    expect(storage.rows.has('me/n1')).toBe(true)
    storage.beforeWrite = undefined
    await vi.advanceTimersByTimeAsync(70_000)
    expect(storage.rows.has('me/n1')).toBe(false)
    expect(sent).toEqual(['n1'])
  } finally { vi.useRealTimers() }
})


// Simulate the main stream's reusable id; keep the higher write unconfirmed.
it('retiring an older confirmation never deletes the next durable intent under the same id', async () => {
  vi.useFakeTimers()
  try {
    const storage = memoryStorage()
    let failedOnce = false
    storage.beforeWrite = async (_puts, removes) => {
      if (!failedOnce && removes.length) { failedOnce = true; throw storageLost() }
    }
    const hold = Promise.withResolvers<void>()
    const sent: number[] = []
    const id = 'read:main:room'
    box = createOutbox({ storage, account: fakeAccount('me') })
    await box.loaded()
    box.register({
      name: 'position', lane: () => id,
      merge: (before: number, next: number) => Math.max(before, next),
      async send(item) {
        sent.push(item.payload)
        if (item.payload === 7) await hold.promise
      },
    })
    await box.enqueue('position', 6, { id })
    await vi.advanceTimersByTimeAsync(200)
    expect(failedOnce).toBe(true)
    await box.enqueue('position', 7, { id })
    await vi.advanceTimersByTimeAsync(799)
    expect(sent).toEqual([6, 7])
    expect(storage.rows.get('me/' + id)?.payload).toBe(7)
    await vi.advanceTimersByTimeAsync(1)
    expect(box.get(id)?.payload).toBe(7)
    expect(storage.rows.get('me/' + id)?.payload).toBe(7)
    hold.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([6, 7])
    expect(storage.rows.has('me/' + id)).toBe(false)
  } finally { vi.useRealTimers() }
})

it('a refused write settles the already waiting caller even if saving failed also fails', async () => {
  vi.useFakeTimers()
  try {
    const storage = memoryStorage()
    const gate = Promise.withResolvers<void>()
    let sends = 0, failedPuts = 0
    storage.beforeWrite = async (puts) => {
      if (puts.some(row => row.state === 'failed')) {
        failedPuts++
        throw storageLost()
      }
    }
    box = createOutbox({ storage, account: fakeAccount('me') })
    await box.loaded()
    box.register({ name: 'note', lane: () => 'notes', async send() {
      sends++
      await gate.promise
      throw Object.assign(new Error('target refused'), { status: 409 })
    } })
    await box.enqueue('note', {}, { id: 'n1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sends).toBe(1)
    const results: string[] = []
    void box.settled('n1').then(() => { results.push('ok') }, (e: Error) => { results.push(e.message) })
    await vi.advanceTimersByTimeAsync(0)
    expect(results).toEqual([])
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(failedPuts).toBe(1)
    expect(box.get('n1')?.state).toBe('failed')
    expect(storage.rows.get('me/n1')?.state).toBe('sending')
    expect(results).toEqual(['target refused'])
    await vi.advanceTimersByTimeAsync(70_000)
    expect(sends).toBe(1)
    expect(results).toEqual(['target refused'])
  } finally { vi.useRealTimers() }
})

it('a removal that waited on a newer enqueue of the same id still lands when that enqueue is refused', async () => {
  vi.useFakeTimers()
  try {
    const storage = memoryStorage()
    const id = 'read:main:room'
    let removalsRefused = 1
    const newer = Promise.withResolvers<void>()
    storage.beforeWrite = async (puts, removes) => {
      if (removes.length && removalsRefused > 0) { removalsRefused -= 1; throw storageLost() }
      if (puts.some((row) => row.payload === 7)) { await newer.promise; throw storageLost() }
    }
    box = createOutbox({ storage, account: fakeAccount('me') })
    await box.loaded()
    box.register({ name: 'position', lane: () => id, merge: (before: number, next: number) => Math.max(before, next), async send() {} })
    await box.enqueue('position', 6, { id })
    await vi.advanceTimersByTimeAsync(200)
    expect(storage.rows.get('me/' + id)?.payload).toBe(6) // confirmed, its removal refused
    const queued = box.enqueue('position', 7, { id })
    queued.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(5_000) // the removal's turn comes while 7 is still being written
    newer.resolve() // and 7 is refused
    await expect(queued).rejects.toThrow('server lost')
    await vi.advanceTimersByTimeAsync(70_000)
    expect(storage.rows.has('me/' + id)).toBe(false)
  } finally { vi.useRealTimers() }
})
