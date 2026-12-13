// @vitest-environment jsdom
// A view change deletes the stored rows and writes the answer's in one batch; its deletions wait for the rows read back
// (messageWindows `refilling`). If that read fails, or the account's windows start over, they still go out: a hidden
// message is never left drawn.
import { afterEach, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'

const fail = vi.hoisted(() => ({ windows: false }))
vi.mock('../../../../apps/desktop/src/lib/messages/localMessageStore', async (original) => {
  const real = await original<typeof import('../../../../apps/desktop/src/lib/messages/localMessageStore')>()
  return { ...real, createLocalMessageStore: (...args: Parameters<typeof real.createLocalMessageStore>) => {
    const store = real.createLocalMessageStore(...args)
    return { ...store, windows: async (...read: Parameters<typeof store.windows>) => { if (fail.windows) throw new Error('store read failed'); return store.windows(...read) } }
  } }
})
const { initializeMessages, ingestMessages } = await import('../../../../apps/desktop/src/lib/messageIngest')
const { acceptMessageWrites, clearMessageWindows, initializeMessageWindows, publishMessageWindows } = await import('../../../../apps/desktop/src/lib/messageWindows')

const owner = 'aaaaaaaa-0000-4000-8000-000000000001'
afterEach(() => { fail.windows = false; clearMessageWindows(owner); vi.unstubAllGlobals() })
const row = (id: string, seq: number) => messageItemFromRow({ id, chat_id: 'room', seq, sender_user_id: owner, content_type: 'text', content: id, created_at: '2026-12-13T00:00:00Z' }, owner)!

it('the rows read back fail: what the batch deleted is published anyway', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory()); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  initializeMessages(owner)
  const publish = vi.fn()
  publishMessageWindows(owner, publish)
  await ingestMessages(owner, { writes: [{ type: 'chatAccess', access: { chatId: 'room', viewV: 1 } }, { type: 'put', message: row('m2', 2) }, { type: 'put', message: row('m3', 3) }],
    ranges: [{ chatId: 'room', fromSeq: 2, toSeq: 3, ev: 3 }] })
  expect(publish.mock.calls.at(-1)![1].map((m: { id: string }) => m.id)).toEqual(['m2', 'm3'])
  publish.mockClear()
  fail.windows = true
  await expect(ingestMessages(owner, { writes: [{ type: 'chatAccess', access: { chatId: 'room', viewV: 2 } }, { type: 'put', message: row('m3', 3) }],
    ranges: [{ chatId: 'room', fromSeq: 3, toSeq: 3, ev: 4 }] })).rejects.toThrow('store read failed')
  expect(publish.mock.calls).toEqual([['room', [], ['m2', 'm3']]])
})

it('the account\'s windows start over: what a batch held is published, not dropped', () => {
  initializeMessageWindows(owner)
  const publish = vi.fn()
  publishMessageWindows(owner, publish)
  acceptMessageWrites(owner, [{ type: 'delete', chatId: 'room', id: 'm2' }, { type: 'put', message: row('m3', 3) }])
  expect(publish).not.toHaveBeenCalled()
  initializeMessageWindows(owner)
  expect(publish.mock.calls).toEqual([['room', [], ['m2']]])
})
