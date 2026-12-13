// @vitest-environment node
// A read position is a seat's. An observer of a topic (a member of its group without a seat in it) has none: the server
// refuses it (chat member not found), and in the outbox it would retry for ever. It is not sent; a receipt still is.
import { afterEach, expect, it, vi } from 'vitest'

const enqueued = vi.hoisted(() => [] as unknown[])
vi.mock('../../../../apps/desktop/src/lib/outbox/kinds/read', () => ({ enqueueRead: async (target: unknown) => { enqueued.push(target) } }))
const { cloudReadTarget, followReadSeats, writeRead } = await import('../../../../apps/desktop/src/lib/readWriter')

afterEach(() => { followReadSeats(null); enqueued.length = 0 })

it('sends a read only where the account holds a seat', async () => {
  followReadSeats(id => id === 'group-1')
  await writeRead(cloudReadTarget('group-1', null, 4))
  await writeRead(cloudReadTarget('topic-1', null, 4))
  await writeRead(cloudReadTarget('topic-1', 'root', 4))
  await writeRead({ kind: 'receipt', chatId: 'topic-1', messageId: 'm1', readerUserId: 'me' })
  expect(enqueued).toEqual([{ kind: 'main', chatId: 'group-1', seq: 4 }, { kind: 'receipt', chatId: 'topic-1', messageId: 'm1', readerUserId: 'me' }])
})

it('with no account to say (signed out, or not open yet), reads go as before', async () => {
  await writeRead(cloudReadTarget('topic-1', null, 4))
  expect(enqueued).toHaveLength(1)
})
