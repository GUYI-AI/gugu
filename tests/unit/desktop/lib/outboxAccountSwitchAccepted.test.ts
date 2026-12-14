import { afterEach, expect, it, vi } from 'vitest'
import { createOutbox, type Outbox } from '../../../../apps/desktop/src/lib/outbox/core'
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

it('a failed read of the disk on return keeps the accepted write, which the next kick loads and sends', async () => {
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
  box.kick('note')
  await vi.waitFor(() => expect(sent).toEqual(['superseded']))
})
