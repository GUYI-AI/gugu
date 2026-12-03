// @vitest-environment jsdom
// @@@range-ev — a page read from the network is as of the number the conversation was held to when it was asked for,
// not as of its own rows' newest change: old rows merged onto the verified tail must not pull it back below the channel.
import { afterEach, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { createLocalMessageStore } from '../../../../apps/desktop/src/lib/messages/localMessageStore'
import { heldMessageEv, ingestMessagePage, ingestMessages, initializeMessages, readMessageCoverage } from '../../../../apps/desktop/src/lib/messageIngest'

const stores: ReturnType<typeof createLocalMessageStore>[] = []
afterEach(() => { for (const store of stores.splice(0)) store.close(); vi.unstubAllGlobals() })
const row = (seq: number, ev: number) => ({ id: `m${seq}`, chat_id: 'g', seq, ev, sender_user_id: 'b', content_type: 'text',
  content: `seed ${seq}`, created_at: '2026-11-29T00:00:00Z', to_user_ids: [], is_whisper: false }) as unknown as MessageItem

it('an older page lands as of the held number; the merged range keeps following the channel', async () => {
  const factory = new IDBFactory()
  vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const me = crypto.randomUUID()
  initializeMessages(me)
  // open_chat's tail: 52..81 as of the conversation's 81.
  await ingestMessages(me, { writes: [{ type: 'chatAccess', access: { chatId: 'g', ownMember: true } }], revisions: [],
    ranges: [{ chatId: 'g', threadRootId: null, fromSeq: 52, toSeq: 81, ev: 81 }] })
  const held = await heldMessageEv(me, 'g')
  expect(held).toBe(81)
  // The older page: rows last changed at 1..51.
  await ingestMessagePage(me, Array.from({ length: 51 }, (_, i) => row(i + 1, i + 1)), held, 'g', 60, 52)
  expect((await readMessageCoverage(me, 'g')).ranges).toEqual([{ chatId: 'g', threadRootId: null, fromSeq: 1, toSeq: 81, ev: 81 }])
  // A recall on the channel moves the whole range on.
  await ingestMessages(me, { writes: [{ type: 'delete', chatId: 'g', id: 'm5' }], revisions: [], channel: { chatId: 'g', from: 81, to: 82 } })
  expect((await readMessageCoverage(me, 'g')).ranges).toEqual([{ chatId: 'g', threadRootId: null, fromSeq: 1, toSeq: 81, ev: 82 }])
})

it('a page answers its rows as the store holds them: a row the channel changed since stays changed, a deleted one stays gone', async () => {
  const factory = new IDBFactory()
  vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const me = crypto.randomUUID()
  initializeMessages(me)
  await ingestMessages(me, { writes: [{ type: 'chatAccess', access: { chatId: 'g', ownMember: true } },
    { type: 'put', message: { ...row(2, 82), content: 'edited 2' } }, { type: 'delete', chatId: 'g', id: 'm3' }], revisions: [],
    ranges: [{ chatId: 'g', threadRootId: null, fromSeq: 4, toSeq: 4, ev: 82 }] })
  const shown = await ingestMessagePage(me, [row(1, 1), row(2, 2), row(3, 3)], 81, 'g', 60, 4)
  expect(shown.map(message => [message.seq, message.content])).toEqual([[1, 'seed 1'], [2, 'edited 2']])
})
