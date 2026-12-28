// @vitest-environment jsdom
// A conversation opening as its messages arrive: a page is read while this window keeps committing to the store.
import { afterEach, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { createLocalMessageStore } from '../../../../apps/desktop/src/lib/messages/localMessageStore'

const stores: ReturnType<typeof createLocalMessageStore>[] = []
afterEach(() => { for (const store of stores.splice(0)) store.close(); vi.unstubAllGlobals() })

it('answers a page while its own writes keep committing', async () => {
  const factory = new IDBFactory()
  vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const store = createLocalMessageStore({ indexedDb: factory }); stores.push(store)
  const owner = crypto.randomUUID()
  const put = (seq: number) => store.ingest(owner, { writes: [{ type: 'put', message: messageItemFromRow({ id: crypto.randomUUID(), chat_id: 'room', seq,
    sender_user_id: owner, content_type: 'text', content: `m${seq}`, created_at: '2026-11-02T00:00:00Z' }, owner)! }] })
  for (let seq = 1; seq <= 30; seq++) await put(seq)
  let writing = true, next = 30
  const writer = (async () => { while (writing) await put(++next) })()
  try {
    for (let read = 0; read < 10; read++) expect((await store.page(owner, { chatId: 'room', limit: 30 })).rows).toHaveLength(30)
  } finally { writing = false; await writer }
})
