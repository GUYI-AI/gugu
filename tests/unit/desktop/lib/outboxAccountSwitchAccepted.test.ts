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

it.each(['before', 'after'] as const)('switched away and back while the write is on its way to disk: listed and sent once, the load finishing %s the write', async order => {
  const storage = memoryStorage()
  const account = fakeAccount('a')
  const sent: string[] = []
  box = createOutbox({ storage, account })
  box.register({ name: 'note', lane: () => 'notes', async send(item) { sent.push((item.payload as { text: string }).text) } })
  await box.loaded()
  let release: (() => void) | undefined
  storage.beforeWrite = () => new Promise<void>(resolve => { release = resolve })
  const accepted = vi.fn()

  const enqueued = box.enqueue('note', { text: 'hi' }, { id: 'n1', beforePublish: accepted })
  await vi.waitFor(() => expect(release).toBeDefined())
  storage.beforeWrite = undefined
  account.set('b')
  const list = storage.list
  let listed: (() => void) | undefined
  // 'after': the returning account's read of the disk waits until the write is there.
  if (order === 'after') storage.list = async (id) => {
    if (id === 'a') await new Promise<void>(resolve => { listed = resolve })
    return list(id)
  }
  account.set('a')
  if (order === 'before') await box.loaded()
  release!()
  await expect(enqueued).resolves.toMatchObject({ id: 'n1', accountId: 'a' })
  if (order === 'after') {
    await vi.waitFor(() => expect(listed).toBeDefined())
    listed!()
  }

  await vi.waitFor(() => expect(sent).toEqual(['hi']))
  await vi.waitFor(() => expect(box.items()).toEqual([]))
  expect(accepted).toHaveBeenCalledOnce()
  expect(sent).toEqual(['hi'])
})
