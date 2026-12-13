import { afterEach, expect, it } from 'vitest'
import { createOutbox, type Outbox } from '../../../../apps/desktop/src/lib/outbox/core'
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
