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
