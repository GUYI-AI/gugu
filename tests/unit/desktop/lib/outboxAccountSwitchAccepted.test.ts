import { afterEach, expect, it, vi } from 'vitest'
import { createOutbox, type Outbox } from '../../../../apps/desktop/src/lib/outbox/core'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { freshLink } from '../../../support/freshLink'
import { fakeAccount, memoryStorage } from '../store/chatOutboxHarness'

/**
 * A write reaches the disk under account A, and the person switches to B before the outbox answers. The row is A's and
 * sends when A is back: the caller is told it was accepted. Told otherwise, a composer puts the words back into A's
 * draft and the same message goes twice.
 */
let box: Outbox
afterEach(() => box.dispose())

it('a write already on disk when the account changes is accepted, listed under its own account and sent once', async () => {
  const storage = memoryStorage()
  const account = fakeAccount('a')
  const sent: string[] = []
  box = createOutbox({ storage, account })
  box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push((item.payload as { text: string }).text) } })
  let release: (() => void) | undefined
  storage.beforeWrite = () => new Promise<void>(resolve => { release = resolve })
  const accepted = vi.fn()

  const enqueued = box.enqueue('note', { text: 'hi' }, { id: 'n1', beforePublish: accepted })
  await vi.waitFor(() => expect(release).toBeDefined())
  account.set('b')
  storage.beforeWrite = undefined
  release!()

  await expect(enqueued).resolves.toMatchObject({ id: 'n1', accountId: 'a' })
  expect(accepted).toHaveBeenCalledOnce()
  expect(box.items()).toEqual([])
  account.set('a')
  await vi.waitFor(() => expect(sent).toEqual(['hi']))
})

/** Account A with an enqueue held on its way to disk, then switched to B and back to A. */
async function awayAndBackWhileWriting(merge = false) {
  const storage = memoryStorage()
  const account = fakeAccount('a')
  const sent: string[] = []
  box = createOutbox({ storage, account })
  box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push((item.payload as { text: string }).text) },
    ...(merge ? { merge: (_before: unknown, next: unknown) => next } : {}) })
  await box.loaded()
  let release: (() => void) | undefined
  storage.beforeWrite = () => new Promise<void>(resolve => { release = resolve })
  const enqueued = box.enqueue('note', { text: 'superseded' }, { id: 'n1' })
  await vi.waitFor(() => expect(release).toBeDefined())
  storage.beforeWrite = undefined
  account.set('b')
  account.set('a')
  return { storage, sent, enqueued, release: () => release!() }
}

it('the returning account reads the disk after the write it was waiting for, and sends it once', async () => {
  const { sent, enqueued, release } = await awayAndBackWhileWriting()
  let loaded = false
  void box.loaded().then(() => { loaded = true })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(loaded).toBe(false)
  release()
  await expect(enqueued).resolves.toMatchObject({ id: 'n1', accountId: 'a' })
  await vi.waitFor(() => expect(sent).toEqual(['superseded']))
  await vi.waitFor(() => expect(box.items()).toEqual([]))
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(sent).toEqual(['superseded'])
})

it('a newer write to the same id, sent and settled while the older one is being read back, is the last one sent', async () => {
  const { storage, sent, enqueued, release } = await awayAndBackWhileWriting(true)
  // The next read of A's rows takes a while: what it read is older than what happens meanwhile.
  const list = storage.list
  let slowed = false
  storage.list = async (id) => {
    const rows = await list(id)
    if (id === 'a' && !slowed) { slowed = true; await new Promise(resolve => setTimeout(resolve, 100)) }
    return rows
  }
  release()
  await enqueued
  await box.enqueue('note', { text: 'latest' }, { id: 'n1' })
  await vi.waitFor(() => expect(sent.at(-1)).toBe('latest'))
  await vi.waitFor(() => expect(storage.rows.size).toBe(0))
  await new Promise(resolve => setTimeout(resolve, 150))
  expect(sent.at(-1)).toBe('latest')
  expect(box.items()).toEqual([])
})

it('a failed read of the disk on return keeps the accepted write, which a retry loads and sends without anyone calling', async () => {
  const { storage, sent, enqueued, release } = await awayAndBackWhileWriting()
  const list = storage.list
  let failed = false
  storage.list = async (id) => {
    if (id === 'a' && !failed) { failed = true; throw new DOMException('The database connection is closing.', 'InvalidStateError') }
    return list(id)
  }
  const returning = box.loaded()
  release()
  await expect(enqueued).resolves.toMatchObject({ id: 'n1', accountId: 'a' })
  await expect(returning).rejects.toThrow('closing')
  expect(storage.rows.has('a/n1')).toBe(true)
  expect(sent).toEqual([])
  await vi.waitFor(() => expect(sent).toEqual(['superseded']), { timeout: 3_000 })
})

it('a load that keeps failing is retried a bounded number of times', async () => {
  vi.useFakeTimers()
  try {
    const storage = memoryStorage()
    let reads = 0
    storage.list = async () => { reads += 1; throw new DOMException('The database connection is closing.', 'InvalidStateError') }
    box = createOutbox({ storage, account: fakeAccount('a') })
    await expect(box.loaded()).rejects.toThrow('closing')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(reads).toBe(4)
  } finally { vi.useRealTimers() }
})

it('a load retry after the account changed publishes nothing of the account it failed for', async () => {
  const storage = memoryStorage()
  storage.rows.set('a/old', { accountId: 'a', id: 'old', kind: 'note', lane: 'notes', order: 1, dependsOn: [], payload: { text: 'from a' }, state: 'queued', attempts: 0, rev: 0 } as never)
  const account = fakeAccount('a')
  const list = storage.list
  let failed = false
  storage.list = async (id) => {
    if (id === 'a' && !failed) { failed = true; throw new DOMException('The database connection is closing.', 'InvalidStateError') }
    return list(id)
  }
  const sent: string[] = []
  box = createOutbox({ storage, account })
  box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push((item.payload as { text: string }).text) } })
  await expect(box.loaded()).rejects.toThrow('closing')
  account.set('b')
  await expect(box.loaded()).resolves.toBe('b')
  await new Promise(resolve => setTimeout(resolve, 1_500))
  expect(box.items()).toEqual([])
  expect(sent).toEqual([])
})

it('an account switched away and back while the enqueue returns from its account check refuses the write before it is stored', async () => {
  const storage = memoryStorage()
  const account = fakeAccount('a')
  const sent: string[] = []
  box = createOutbox({ storage, account })
  box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push((item.payload as { text: string }).text) } })
  await box.loaded()
  const enqueued = box.enqueue('note', { text: 'hi' }, { id: 'n1' })
  void enqueued.catch(() => undefined)
  await Promise.resolve()
  account.set('b')
  account.set('a')
  const outcome = await enqueued.then(() => 'accepted', () => 'refused')
  await box.loaded()
  await new Promise(resolve => setTimeout(resolve, 50))
  // Accepted means sent; refused means the caller still holds it. Never accepted and left unsent.
  if (outcome === 'accepted') expect(sent).toEqual(['hi'])
  else expect([...storage.rows.keys()]).toEqual([])
  expect(outcome).toBe('refused')
})

/** Account A's row on disk, and reads of A's rows failing until `mend`: the load and its three retries all fail. */
async function retriesSpent() {
  freshLink()
  const storage = memoryStorage()
  storage.rows.set('a/n1', { accountId: 'a', id: 'n1', kind: 'note', lane: 'notes', order: 1, dependsOn: [], payload: { text: 'from a' }, state: 'queued', attempts: 0, rev: 0 } as never)
  const account = fakeAccount('a')
  const list = storage.list
  let broken = true
  let reads = 0
  storage.list = async (id) => {
    if (id === 'a') { reads += 1; if (broken) throw new DOMException('The database connection is closing.', 'InvalidStateError') }
    return list(id)
  }
  const sent: string[] = []
  box = createOutbox({ storage, account })
  box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push(`${item.accountId}:${(item.payload as { text: string }).text}`) } })
  await expect(box.loaded()).rejects.toThrow('closing')
  await vi.advanceTimersByTimeAsync(120_000)
  expect(reads).toBe(4)
  return { account, sent, reads: () => reads, mend: () => { broken = false } }
}

it('retries spent, the person coming back loads the row, which sends once', async () => {
  vi.useFakeTimers()
  try {
    const { sent, reads, mend } = await retriesSpent()
    mend()
    link.appReturned()
    link.appReturned()
    await vi.advanceTimersByTimeAsync(100)
    expect(sent).toEqual(['a:from a'])
    expect(reads()).toBe(5)
  } finally { vi.useRealTimers() }
})

it('retries spent, any request served loads the row, which sends once', async () => {
  vi.useFakeTimers()
  try {
    const { sent, mend } = await retriesSpent()
    mend()
    link.request()('served')
    link.request()('served')
    await vi.advanceTimersByTimeAsync(100)
    expect(sent).toEqual(['a:from a'])
  } finally { vi.useRealTimers() }
})

it('retries spent, then another account: a return or a served request sends nothing of the first one', async () => {
  vi.useFakeTimers()
  try {
    const { account, sent, reads, mend } = await retriesSpent()
    mend()
    account.set('b')
    await box.loaded()
    link.appReturned()
    link.request()('served')
    await vi.advanceTimersByTimeAsync(100)
    expect(sent).toEqual([])
    expect(box.items()).toEqual([])
    expect(reads()).toBe(4)
  } finally { vi.useRealTimers() }
})

it('before its retries are spent, returns and served requests leave a failed load to its timer', async () => {
  vi.useFakeTimers()
  try {
    freshLink()
    const storage = memoryStorage()
    storage.rows.set('a/n1', { accountId: 'a', id: 'n1', kind: 'note', lane: 'notes', order: 1, dependsOn: [], payload: { text: 'from a' }, state: 'queued', attempts: 0, rev: 0 } as never)
    const list = storage.list
    let broken = true
    let reads = 0
    storage.list = async (id) => {
      if (id === 'a') { reads += 1; if (broken) throw new DOMException('The database connection is closing.', 'InvalidStateError') }
      return list(id)
    }
    const sent: string[] = []
    box = createOutbox({ storage, account: fakeAccount('a') })
    box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push((item.payload as { text: string }).text) } })
    await expect(box.loaded()).rejects.toThrow('closing')
    for (let n = 0; n < 3; n += 1) { link.request()('served'); link.appReturned(); await vi.advanceTimersByTimeAsync(25) }
    expect(reads).toBe(1)
    broken = false
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual(['from a'])
  } finally { vi.useRealTimers() }
})

it('with the last retry still waiting, a return or a served request does not take its place', async () => {
  vi.useFakeTimers()
  try {
    freshLink()
    const storage = memoryStorage()
    storage.rows.set('a/n1', { accountId: 'a', id: 'n1', kind: 'note', lane: 'notes', order: 1, dependsOn: [], payload: { text: 'from a' }, state: 'queued', attempts: 0, rev: 0 } as never)
    const list = storage.list
    let broken = true
    let reads = 0
    storage.list = async (id) => {
      if (id === 'a') { reads += 1; if (broken) throw new DOMException('The database connection is closing.', 'InvalidStateError') }
      return list(id)
    }
    const sent: string[] = []
    box = createOutbox({ storage, account: fakeAccount('a') })
    box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push((item.payload as { text: string }).text) } })
    await expect(box.loaded()).rejects.toThrow('closing')
    await vi.advanceTimersByTimeAsync(5_010)
    expect(reads).toBe(3)
    link.request()('served')
    link.appReturned()
    await vi.advanceTimersByTimeAsync(30)
    expect(reads).toBe(3)
    broken = false
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reads).toBe(4)
    expect(sent).toEqual(['from a'])
  } finally { vi.useRealTimers() }
})
