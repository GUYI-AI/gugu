import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openFixture, type FixtureDb } from '@tooling/utils/db'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { ImMessageBatch, ImMessageCoverage, ImMessagePage, ImMessageWrite, MessageKey } from '@shared/core/im-messages'
import { createImMessageStore } from './store'
import { createLocalMessageStore } from '../../../../../src/lib/messages/localMessageStore'

vi.mock('@main/db/client', () => ({ db: {}, sqlite: {} }))

// @@@client-state-model - one storage contract, two adapters. Every case runs against the desktop's session SQLite and the
// phone's IndexedDB store; a behaviour that differs between them is a failing case, not a platform note.

type Store = {
  hiddenIds(accountId: string, messages: readonly MessageKey[]): Promise<string[]>
  ingest(accountId: string, batch: ImMessageBatch): Promise<ImMessageWrite[]>
  windows(accountId: string, chatIds: string[], limit: number): Promise<MessageItem[]>
  page(accountId: string, page: ImMessagePage): Promise<{ rows: MessageItem[]; covered: boolean; ev: number | null }>
  coverage(accountId: string, chatId: string): Promise<ImMessageCoverage>
  clearAccount(accountId: string): Promise<void>
}
type Rig = { store: Store; reopen(): Store; close(): void }

const subjects: [string, () => Promise<Rig>][] = [
  ['sqlite', async () => {
    const fixture: FixtureDb = await openFixture('empty')
    const wrap = (store: ReturnType<typeof createImMessageStore>): Store => ({
      hiddenIds: async (...args) => store.hiddenIds(...args),
      ingest: async (...args) => store.ingest(...args),
      windows: async (...args) => store.windows(...args),
      page: async (...args) => store.page(...args),
      coverage: async (...args) => store.coverage(...args),
      clearAccount: async (...args) => store.clearAccount(...args),
    })
    return { store: wrap(createImMessageStore(fixture.sqlite)), reopen: () => wrap(createImMessageStore(fixture.sqlite)), close: () => fixture.close() }
  }],
  ['indexeddb', async () => {
    const indexedDb = new IDBFactory()
    const opened: { close(): void }[] = []
    const open = () => { const store = createLocalMessageStore({ indexedDb }); opened.push(store); return store }
    return { store: open(), reopen: open, close: () => { for (const store of opened) store.close() } }
  }],
]

const account = 'account-a'
const message = (id: string, content = 'orchid original', seq = 1, over: Partial<MessageItem> = {}) => {
  const row = {
    ...messageItemFromRow({ id, chat_id: 'chat-a', seq, content, content_type: 'text',
      sender_user_id: account, created_at: '2026-11-02T00:00:00Z', thread_root_id: null }, account)!, ...over,
  }
  delete row.local_send_state
  return row
}
const batch = (...messages: MessageItem[]): ImMessageBatch => ({ writes: messages.map(message => ({ type: 'put', message })) })
const ids = (rows: MessageItem[]) => rows.map(row => row.id)

describe.each(subjects)('IM message store contract (%s)', (_name, open) => {
  let rig: Rig
  let store: Store
  const setup = async () => { rig = await open(); store = rig.store }
  afterEach(() => rig?.close())

  it('keeps receipts monotonic when a page re-reads a body without them', async () => {
    await setup()
    await store.ingest(account, batch(message('one', 'orchid', 1, { delivered: true, delivery_status: 'read', readers: ['agent-a'] })))
    await store.ingest(account, batch(message('one', 'orchid revised')))
    const [row] = await store.windows(account, ['chat-a'], 1)
    expect(row).toMatchObject({ content: 'orchid revised', delivered: true, delivery_status: 'read', readers: ['agent-a'] })
  })

  it('keeps an image\'s known size when a later row leaves its file unresolved, through a reopen', async () => {
    await setup()
    const file = { content_type: 'attachment' as const, file_item_id: 'item-a', file_blob_id: null }
    await store.ingest(account, batch(message('picture', 'wide.png', 1, { ...file, file_metadata: { status: 'pending', sha256: null, width: 1800, height: 600 } })))
    // A channel row a server job wrote (the bytes arrived): the file's metadata unresolved.
    await store.ingest(account, batch(message('picture', 'wide.png', 1, { ...file, file_metadata: null })))
    for (const reader of [store, rig.reopen()]) {
      const [row] = await reader.windows(account, ['chat-a'], 1)
      expect(row).toMatchObject({ file_metadata: null, image_dimensions: { width: 1800, height: 600 } })
    }
    await store.ingest(account, batch(message('picture', 'other.png', 1, { ...file, file_item_id: 'item-b', file_metadata: null })))
    const [replaced] = await store.windows(account, ['chat-a'], 1)
    expect(replaced, 'another file does not inherit the size').not.toHaveProperty('image_dimensions')
  })

  it('applies an overlay patch to the stored row only, merged by the same rules', async () => {
    await setup()
    await store.ingest(account, batch(message('one', 'orchid', 1, { readers: ['agent-a'] })))
    await store.ingest(account, batch(message('one', 'orchid edited')))
    await store.ingest(account, { writes: [
      { type: 'patch', chatId: 'chat-a', id: 'one', fields: { readers: ['agent-b'], delivered: true, reactions: [{ emoji: '👍', count: 1, my_reaction: true }] } },
      { type: 'patch', chatId: 'chat-a', id: 'absent', fields: { delivered: true } },
    ] })
    const [row] = await store.windows(account, ['chat-a'], 5)
    expect(row).toMatchObject({ content: 'orchid edited', delivered: true, reactions: [{ emoji: '👍', count: 1, my_reaction: true }] })
    expect(row!.readers?.sort()).toEqual(['agent-a', 'agent-b'])
    expect(await store.windows(account, ['chat-a'], 5)).toHaveLength(1)
  })

  it('keeps stored reactions and refusals when a body-only row rewrites the message; an explicit overlay replaces them', async () => {
    await setup()
    const reactions = [{ emoji: '👍', count: 1, my_reaction: true }]
    const blocks = [{ agent_user_id: 'agent-a', reason: 'agent_archived' as const }]
    await store.ingest(account, batch(message('one', 'orchid original', 1, { reactions, delivery_blocks: blocks })))
    await store.ingest(account, batch(message('one', 'violet revised')))
    expect((await store.windows(account, ['chat-a'], 1))[0]).toMatchObject({ content: 'violet revised', reactions, delivery_blocks: blocks })
    await store.ingest(account, batch(message('one', 'violet revised', 1, { reactions: [], delivery_blocks: [] })))
    expect((await store.windows(account, ['chat-a'], 1))[0]).toMatchObject({ reactions: [], delivery_blocks: [] })
  })

  it('drops a send-time position an older build stored on a confirmed row once the server body arrives', async () => {
    await setup()
    const local_timeline = { afterSeq: 4, createdAt: '2026-11-02T00:00:00Z' }
    await store.ingest(account, batch(message('resent', 'first', 8, { local_timeline })))
    await store.ingest(account, batch(message('resent', 'refreshed', 8, { reactions: [], delivery_blocks: [] })))
    expect((await store.windows(account, ['chat-a'], 10))[0]).not.toHaveProperty('local_timeline')
  })

  it('keeps the main tail covered through the conversation\'s events whose sequence skips numbers thread replies took', async () => {
    await setup()
    await store.ingest(account, { ...batch(message('m1', 'a', 1), message('m2', 'b', 2)), ranges: [{ chatId: 'chat-a', fromSeq: 1, toSeq: 2, ev: 2 }] })
    await store.ingest(account, { ...batch(message('r3', 'reply', 3, { thread_root_id: 'm1' }), message('m4', 'c', 4)),
      channel: { chatId: 'chat-a', from: 2, to: 4 } })
    // A page is covered only up to the cursor it names: the local tail alone never proves nothing newer exists.
    const tail = await store.page(account, { chatId: 'chat-a', beforeSeq: 5, limit: 3 })
    expect(ids(tail.rows)).toEqual(['m1', 'm2', 'm4'])
    expect(tail.covered).toBe(true)
    // A body outside the conversation's events (an outbound acknowledgement) is stored, but proves nothing about the numbers before it.
    await store.ingest(account, batch(message('m9', 'ack', 9)))
    expect((await store.page(account, { chatId: 'chat-a', beforeSeq: 10, limit: 4 })).covered).toBe(false)
  })

  it('keeps device hides across a reopen and isolates them by account', async () => {
    await setup()
    const mine = message('mine')
    const theirs = message('theirs', 'from another member', 2, { sender_user_id: 'other' })
    const rows = [mine, theirs, message('kept', 'still visible', 3)]
    await store.ingest(account, batch(...rows))
    await store.ingest(account, { writes: [mine, theirs].map(row => ({ type: 'delete', chatId: row.chat_id, id: row.id })) })
    const reopened = rig.reopen()
    await reopened.ingest(account, batch(...rows))
    expect(await reopened.hiddenIds(account, rows)).toEqual(['mine', 'theirs'])
    expect(ids(await reopened.windows(account, ['chat-a'], 10))).toEqual(['kept'])
    expect(await reopened.hiddenIds('other', rows)).toEqual([])
  })

  it('a deletion rejects a late write of the same row', async () => {
    await setup()
    await store.ingest(account, batch(message('one')))
    await store.ingest(account, { writes: [{ type: 'delete', chatId: 'chat-a', id: 'one' }] })
    await store.ingest(account, batch(message('one', 'late network response')))
    expect(await store.windows(account, ['chat-a'], 10)).toEqual([])
    expect(await rig.reopen().windows(account, ['chat-a'], 10)).toEqual([])
  })

  it('rolls back rows when a batch fails, on disk and in what the next read sees', async () => {
    await setup()
    await store.ingest(account, batch(message('one')))
    await expect(store.ingest(account, batch(message('one', 'violet revised'), { ...message('invalid-sequence'), seq: Number.NaN })))
      .rejects.toThrow('Invalid message sequence')
    for (const reader of [store, rig.reopen()]) {
      expect((await reader.windows(account, ['chat-a'], 10)).map(row => row.content)).toEqual(['orchid original'])
    }
  })

  it('ignores optimistic sequences and removes send state; two arrivals store the same row', async () => {
    await setup()
    expect(await store.ingest(account, batch({ ...message('optimistic'), seq: -1 }))).toEqual([])
    const row = message('confirmed')
    expect(await store.ingest(account, batch({ ...row, local_send_state: 'sending' })), 'a page fetch stores the body').toEqual([{ type: 'put', message: row }])
    expect(await store.ingest(account, batch(row)), 'a channel arrival stores the same row').toEqual([{ type: 'put', message: row }])
    expect(await rig.reopen().ingest(account, batch(row)), 'and so does a later fetch, reopened').toEqual([{ type: 'put', message: row }])
  })

  it('isolates overlapping message IDs across accounts and clears only an explicitly logged out account', async () => {
    await setup()
    await store.ingest(account, batch(message('same')))
    await store.ingest('account-b', batch(message('same', 'zinnia private')))
    await store.clearAccount(account)
    for (const reader of [store, rig.reopen()]) {
      expect(await reader.windows(account, ['chat-a'], 40)).toEqual([])
      expect((await reader.windows('account-b', ['chat-a'], 40))[0]?.content).toBe('zinnia private')
    }
  })

  it('removes a chat I left and blocks a late page until I hold a seat again', async () => {
    await setup()
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'chat-a', ownMember: true } }] })
    await store.ingest(account, batch(message('one'), message('other', 'violet retained', 1, { chat_id: 'chat-b' })))
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'chat-a', ownMember: false } }] })
    await store.ingest(account, batch(message('late')))
    expect((await store.page(account, { chatId: 'chat-a', limit: 40 })).rows).toEqual([])
    expect(ids((await store.page(account, { chatId: 'chat-b', limit: 40 })).rows)).toEqual(['other'])
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'chat-a', ownMember: true } }, { type: 'put', message: message('new') }] })
    expect(ids((await store.page(account, { chatId: 'chat-a', limit: 40 })).rows)).toEqual(['new'])
  })

  it('loads only bounded main windows and paginates more than fifty stored thread replies without skipping the root', async () => {
    await setup()
    const rows = Array.from({ length: 180 }, (_, i) => message(`main-${i + 1}`, 'main', i + 1))
    rows.push(message('root', 'topic root', 181, { is_thread_root: true }))
    rows.push(...Array.from({ length: 130 }, (_, i) => message(`reply-${i + 1}`, 'reply', i + 182, { thread_root_id: 'root' })))
    await store.ingest(account, batch(...rows))
    const windows = await store.windows(account, ['chat-a'], 40)
    expect(windows).toHaveLength(40)
    expect(windows[0]?.seq).toBe(142)
    expect(windows.at(-1)?.id).toBe('root')
    const all: MessageItem[] = []
    let beforeSeq: number | undefined
    for (;;) {
      const page = (await store.page(account, { chatId: 'chat-a', threadRootId: 'root', beforeSeq, limit: 50 })).rows
      if (page.length === 0) break
      all.push(...page)
      beforeSeq = page[0]!.seq
    }
    expect(new Set(ids(all)).size).toBe(131)
    expect(all.filter(row => row.id === 'root')).toHaveLength(1)
  })

  it('reads canonical rows by id, across chats and after a restart', async () => {
    await setup()
    await store.ingest(account, batch(message('a1', 'x', 2), message('b1', 'y', 1, { chat_id: 'chat-b' })))
    for (const reader of [store, rig.reopen()]) {
      const page = await reader.page(account, { ids: ['b1', 'a1', 'missing'], limit: 64 })
      expect(ids(page.rows)).toEqual(['b1', 'a1'])
      expect(page.covered).toBe(false)
    }
  })

  it('d5: deletes inherited topic histories after a source departure while preserving topics with their own membership', async () => {
    await setup()
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'source', ownMember: true } },
      { type: 'chatAccess', access: { chatId: 'observer', sourceChatId: 'source', ownMember: false } },
      { type: 'chatAccess', access: { chatId: 'participant', sourceChatId: 'source', ownMember: true } },
    ] })
    await store.ingest(account, batch(...['source', 'observer', 'participant'].map(chat_id => message(chat_id, 'orchid history', 1, { chat_id }))))
    const applied = await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'source', ownMember: false } }] })
    expect(applied).toEqual([{ type: 'deleteChat', chatId: 'source' }, { type: 'deleteChat', chatId: 'observer' }])
    const reader = rig.reopen()
    expect(ids(await reader.windows(account, ['source', 'observer', 'participant'], 10))).toEqual(['participant'])
    await reader.ingest(account, batch(message('late-observer', 'late', 2, { chat_id: 'observer' })))
    expect((await reader.page(account, { chatId: 'observer', limit: 40 })).rows).toEqual([])
    // A relation first learned after the departure must also reject a late page.
    await reader.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'late-topic', sourceChatId: 'source', ownMember: false } },
      { type: 'put', message: message('late-topic-row', 'late', 1, { chat_id: 'late-topic' }) },
    ] })
    expect((await reader.page(account, { chatId: 'late-topic', limit: 40 })).rows).toEqual([])
    await reader.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'participant', ownMember: false } }] })
    expect(await reader.windows(account, ['participant'], 10)).toEqual([])
    await expect(reader.ingest(account, { writes: [{ type: 'deleteChat', chatId: 'participant' }] })).rejects.toThrow('deleteChat is what the store applied')
  })

  it('rolls back access cleanup with a failing batch, and does not treat an unknown membership as absent', async () => {
    await setup()
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'chat-a', sourceChatId: null, ownMember: true } },
      { type: 'put', message: message('kept') },
    ] })
    await expect(store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'chat-a', ownMember: false } },
      { type: 'put', message: { ...message('invalid'), seq: Number.NaN } },
    ] })).rejects.toThrow('Invalid message sequence')
    expect(ids(await rig.reopen().windows(account, ['chat-a'], 10))).toEqual(['kept'])
    // A conversation fact with nothing about my seat removes nothing.
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'chat-b', sourceChatId: null } }, { type: 'put', message: message('b', 'x', 1, { chat_id: 'chat-b' }) }] })
    expect(ids(await store.windows(account, ['chat-b'], 10))).toEqual(['b'])
  })

  it('ignores an older seat fact after a newer one, in either direction', async () => {
    await setup()
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'source', ownMember: true, revision: '8' } },
      { type: 'chatAccess', access: { chatId: 'participant', sourceChatId: 'source', ownMember: true, revision: '10' } },
      { type: 'put', message: message('owned-history', 'orchid', 1, { chat_id: 'participant' }) },
    ] })
    // A read that began before I took this seat answers later; and I leave the source group: my own seat keeps it.
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'participant', ownMember: false, revision: '9' } },
      { type: 'chatAccess', access: { chatId: 'source', ownMember: false, revision: '9' } },
    ] })
    expect(ids((await store.page(account, { chatId: 'participant', limit: 10 })).rows)).toEqual(['owned-history'])
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'participant', ownMember: false, revision: '11' } }] })
    // An older positive list response must not reopen a conversation after a newer explicit departure.
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'participant', sourceChatId: 'source', ownMember: true, revision: '10' } },
      { type: 'put', message: message('late-body', 'late', 2, { chat_id: 'participant' }) },
    ] })
    expect((await store.page(account, { chatId: 'participant', limit: 10 })).rows).toEqual([])
  })

  it('d5b: keeps a watched topic on an absent own membership, until its source membership is revoked', async () => {
    await setup()
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'source', ownMember: true, revision: '5' } },
      { type: 'topicList', sourceChatId: 'source', topics: ['observer'], asked: null },
      { type: 'put', message: message('observer-history', 'orchid', 1, { chat_id: 'observer' }) },
    ] })
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'observer', ownMember: false, revision: '6' } }] })
    expect(ids((await store.page(account, { chatId: 'observer', limit: 10 })).rows)).toEqual(['observer-history'])
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'source', ownMember: false, revision: '7' } }] })
    expect((await store.page(account, { chatId: 'observer', limit: 10 })).rows).toEqual([])
  })

  // @@@watcher-topics
  it('a whole topic list that leaves out a topic I watch removes its history; one listed, or one I hold a seat in, stays', async () => {
    await setup()
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'source', ownMember: true, revision: '5' } },
      { type: 'topicList', sourceChatId: 'source', topics: ['watched-gone', 'watched-kept', 'seated'], asked: null },
      { type: 'chatAccess', access: { chatId: 'seated', sourceChatId: 'source', ownMember: true, revision: '5' } },
      ...['watched-gone', 'watched-kept', 'seated'].map(chat_id => ({ type: 'put' as const, message: message(chat_id, 'orchid', 1, { chat_id }) })),
    ] })
    // The topic list writes no seat: the seat the projection wrote stays mine.
    const applied = await store.ingest(account, { writes: [{ type: 'topicList', sourceChatId: 'source', topics: ['watched-kept'], asked: null }] })
    expect(applied).toEqual([{ type: 'deleteChat', chatId: 'watched-gone' }])
    const reader = rig.reopen()
    expect(ids(await reader.windows(account, ['watched-gone', 'watched-kept', 'seated'], 10))).toEqual(['seated', 'watched-kept'])
    await reader.ingest(account, batch(message('late', 'late', 2, { chat_id: 'watched-gone' })))
    expect((await reader.page(account, { chatId: 'watched-gone', limit: 10 })).rows).toEqual([])
    // Listed again, it takes rows again.
    await reader.ingest(account, { writes: [{ type: 'topicList', sourceChatId: 'source', topics: ['watched-gone', 'watched-kept'], asked: null }] })
    await reader.ingest(account, batch(message('back', 'back', 3, { chat_id: 'watched-gone' })))
    expect(ids((await reader.page(account, { chatId: 'watched-gone', limit: 10 })).rows)).toEqual(['back'])
  })

  // A group archived archives its topics with it (no entry opens them; archival is one-way): its topic list answers [],
  // the same rule as a deletion, while the group keeps my seat and its own history.
  it('an archived group\'s whole topic list answers none: its watched topics go; the group and a topic I hold a seat in stay', async () => {
    await setup()
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'source', ownMember: true, revision: '5' } },
      { type: 'topicList', sourceChatId: 'source', topics: ['watched', 'seated'], asked: null },
      { type: 'chatAccess', access: { chatId: 'seated', sourceChatId: 'source', ownMember: true, revision: '5' } },
      ...['source', 'watched', 'seated'].map(chat_id => ({ type: 'put' as const, message: message(chat_id, 'orchid', 1, { chat_id }) })),
    ] })
    // Archived: my seat in the group is still mine.
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'source', ownMember: true, revision: '6' } }] })
    expect(await store.ingest(account, { writes: [{ type: 'topicList', sourceChatId: 'source', topics: [], asked: null }] }))
      .toEqual([{ type: 'deleteChat', chatId: 'watched' }])
    expect(ids(await rig.reopen().windows(account, ['source', 'watched', 'seated'], 10))).toEqual(['seated', 'source'])
  })

  it('one topic asked and answered without it removes that topic alone; an answer naming another topic is refused', async () => {
    await setup()
    await store.ingest(account, { writes: [
      { type: 'chatAccess', access: { chatId: 'source', ownMember: true, revision: '5' } },
      { type: 'topicList', sourceChatId: 'source', topics: ['a', 'b'], asked: null },
      ...['a', 'b'].map(chat_id => ({ type: 'put' as const, message: message(chat_id, 'orchid', 1, { chat_id }) })),
    ] })
    expect(await store.ingest(account, { writes: [{ type: 'topicList', sourceChatId: 'source', topics: [], asked: 'a' }] }))
      .toEqual([{ type: 'deleteChat', chatId: 'a' }])
    expect(ids(await store.windows(account, ['a', 'b'], 10))).toEqual(['b'])
    await expect(store.ingest(account, { writes: [{ type: 'topicList', sourceChatId: 'source', topics: ['b'], asked: 'c' }] }))
      .rejects.toThrow('A topic read answered another topic')
  })

  // @@@range-ev
  it('holds each range as of the event number it was read at; ranges that meet keep the older number', async () => {
    await setup()
    await store.ingest(account, { ...batch(message('m1', 'a', 1), message('m2', 'b', 2), message('m3', 'c', 3)),
      ranges: [{ chatId: 'chat-a', fromSeq: 1, toSeq: 2, ev: 5 }] })
    expect(await store.page(account, { chatId: 'chat-a', beforeSeq: 3, limit: 2 })).toMatchObject({ covered: true, ev: 5 })
    await store.ingest(account, { writes: [], ranges: [{ chatId: 'chat-a', fromSeq: 3, toSeq: 3, ev: 9 }] })
    expect(await store.page(account, { chatId: 'chat-a', beforeSeq: 4, limit: 3 })).toMatchObject({ covered: true, ev: 5 })
    expect(await rig.reopen().page(account, { chatId: 'chat-a', beforeSeq: 4, limit: 3 })).toMatchObject({ covered: true, ev: 5 })
  })

  it('a conversation\'s gapless events move what was read at their start to their end and continue its covered tail', async () => {
    await setup()
    const reply = message('r1', 'in a thread', 4, { thread_root_id: 'm1' })
    await store.ingest(account, { ...batch(message('m1', 'a', 1), message('m2', 'b', 2), reply),
      ranges: [{ chatId: 'chat-a', fromSeq: 1, toSeq: 2, ev: 5 }, { chatId: 'chat-a', threadRootId: 'm1', fromSeq: 4, toSeq: 4, ev: 3 }] })
    // ev 6: a message in another stream took seq 3 and 5 is this one; the main tail still bridges it.
    await store.ingest(account, { ...batch(message('m6', 'f', 6)), channel: { chatId: 'chat-a', from: 5, to: 7 } })
    expect(await store.page(account, { chatId: 'chat-a', beforeSeq: 7, limit: 3 })).toMatchObject({ covered: true, ev: 7 })
    // The thread was read at ev 3, not at the events' start: it stays as of 3.
    expect(await store.page(account, { chatId: 'chat-a', threadRootId: 'm1', beforeSeq: 5, limit: 1 })).toMatchObject({ covered: true, ev: 3 })
    await expect(store.ingest(account, { ...batch({ ...message('x', 'x', 9), chat_id: 'chat-b' }), channel: { chatId: 'chat-a', from: 7, to: 8 } }))
      .rejects.toThrow('only that conversation')
  })

  it('lists a chat\'s ranges by stream, and a read that confirmed a span moves the older ranges inside it to its number', async () => {
    await setup()
    await store.ingest(account, { ...batch(message('m1', 'a', 1), message('m2', 'b', 2), message('r3', 'reply', 3, { thread_root_id: 'm1' })),
      ranges: [{ chatId: 'chat-a', fromSeq: 1, toSeq: 2, ev: 4 }, { chatId: 'chat-a', threadRootId: 'm1', fromSeq: 3, toSeq: 3, ev: 2 }] })
    expect((await store.coverage(account, 'chat-a')).ranges).toEqual([
      { chatId: 'chat-a', threadRootId: null, fromSeq: 1, toSeq: 2, ev: 4 },
      { chatId: 'chat-a', threadRootId: 'm1', fromSeq: 3, toSeq: 3, ev: 2 },
    ])
    await store.ingest(account, { writes: [], verified: [{ chatId: 'chat-a', threadRootId: null, fromSeq: 1, toSeq: 2, ev: 9 }] })
    expect((await store.coverage(account, 'chat-a')).ranges.map(range => range.ev)).toEqual([9, 2])
    // A span older than what is stored changes nothing.
    await store.ingest(account, { writes: [], verified: [{ chatId: 'chat-a', threadRootId: null, fromSeq: 1, toSeq: 2, ev: 3 }] })
    expect((await store.coverage(account, 'chat-a')).ranges.map(range => range.ev)).toEqual([9, 2])
  })

  it('a short newer page is covered when it ends in the newest stored range; rows past every range are not', async () => {
    await setup()
    await store.ingest(account, { ...batch(message('m1', 'a', 1), message('m2', 'b', 2), message('m3', 'c', 3), message('m9', 'i', 9)),
      ranges: [{ chatId: 'chat-a', fromSeq: 1, toSeq: 3, ev: 5 }] })
    expect(await store.page(account, { chatId: 'chat-a', afterSeq: 1, limit: 20 })).toMatchObject({ covered: false })
    await store.ingest(account, { writes: [], ranges: [{ chatId: 'chat-a', fromSeq: 9, toSeq: 9, ev: 5 }] })
    expect(await store.page(account, { chatId: 'chat-a', afterSeq: 1, limit: 2 })).toMatchObject({ covered: true, ev: 5 })
    expect(await store.page(account, { chatId: 'chat-a', afterSeq: 8, limit: 20 })).toMatchObject({ rows: [{ id: 'm9' }], covered: true, ev: 5 })
  })

  it('a row read before the stored one\'s event number changes nothing: a slow page does not undo an edit its channel gave', async () => {
    await setup()
    await store.ingest(account, batch(message('m1', 'edited', 1, { ev: 82 })))
    await store.ingest(account, batch(message('m1', 'original', 1, { ev: 40 })))
    expect((await store.page(account, { chatId: 'chat-a', limit: 1 })).rows[0]).toMatchObject({ content: 'edited', ev: 82 })
    await store.ingest(account, batch(message('m1', 'edited again', 1, { ev: 83 })))
    expect((await store.page(account, { chatId: 'chat-a', limit: 1 })).rows[0]).toMatchObject({ content: 'edited again', ev: 83 })
  })

  // @@@view-v
  it('keeps the view version its rows are of; a different one drops the conversation\'s rows and coverage', async () => {
    await setup()
    // Rows stored before any view version are of no known view: the first one (an open's answer) drops them too.
    await store.ingest(account, { ...batch(message('old', 'a', 1)), ranges: [{ chatId: 'chat-a', fromSeq: 1, toSeq: 1, ev: 1 }] })
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'chat-a', viewV: 0 } }] })
    expect(await store.coverage(account, 'chat-a')).toEqual({ viewV: 0, ranges: [] })
    await store.ingest(account, { ...batch(message('m1', 'a', 1), message('m2', 'b', 2)), ranges: [{ chatId: 'chat-a', fromSeq: 1, toSeq: 2, ev: 4 }] })
    expect(await store.coverage(account, 'chat-a')).toMatchObject({ viewV: 0, ranges: [{ fromSeq: 1, toSeq: 2 }] })
    // The same version again changes nothing.
    await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'chat-a', viewV: 0 } }] })
    expect(ids(await store.windows(account, ['chat-a'], 5))).toEqual(['m1', 'm2'])
    const applied = await store.ingest(account, { writes: [{ type: 'chatAccess', access: { chatId: 'chat-a', viewV: 1 } }] })
    expect(applied).toEqual(expect.arrayContaining([{ type: 'delete', chatId: 'chat-a', id: 'm1' }, { type: 'delete', chatId: 'chat-a', id: 'm2' }]))
    expect(await rig.reopen().coverage(account, 'chat-a')).toEqual({ viewV: 1, ranges: [] })
    expect(await store.windows(account, ['chat-a'], 5)).toEqual([])
  })

  // @@@mine-overlay
  it('keeps which of my agents sent a message apart from the shared row, whichever arrives first', async () => {
    await setup()
    const agent = { id: 'agent-1', name: 'Helper' }
    expect(await store.ingest(account, { writes: [{ type: 'agentSender', chatId: 'chat-a', id: 'm1', agent_sender: agent }] })).toEqual([])
    await store.ingest(account, batch(message('m1', 'sent for me', 1, { sent_by_agent: true, agent_sender: null })))
    expect((await store.windows(account, ['chat-a'], 5))[0]).toMatchObject({ id: 'm1', agent_sender: agent })
    // A later copy of the shared row (an edit, a reaction) does not take it away.
    await store.ingest(account, batch(message('m1', 'edited', 1, { sent_by_agent: true, agent_sender: null })))
    expect((await rig.reopen().page(account, { chatId: 'chat-a', limit: 5 })).rows[0]).toMatchObject({ content: 'edited', agent_sender: agent })
    // The other order: the row first, then my agent's name, which also republishes the row.
    await store.ingest(account, batch(message('m2', 'second', 2, { sent_by_agent: true, agent_sender: null })))
    const [put] = await store.ingest(account, { writes: [{ type: 'agentSender', chatId: 'chat-a', id: 'm2', agent_sender: agent }] })
    expect(put).toMatchObject({ type: 'put', message: { id: 'm2', agent_sender: agent } })
    await store.ingest(account, { writes: [{ type: 'delete', chatId: 'chat-a', id: 'm2' }] })
    expect(ids(await store.windows(account, ['chat-a'], 5))).toEqual(['m1'])
  })
})

// The phone keeps what a chat window can show (MAX_WINDOW rows per main stream); the desktop keeps every row for local
// search. Rows and their coverage leave together, so an older read is not covered and goes to the server.
describe('phone retention (indexeddb)', () => {
  it('keeps the newest window of a main stream, with coverage only over the kept rows, across a reopen', async () => {
    const { MAX_WINDOW } = await import('../../../../../src/store/chatMessageWindow')
    const indexedDb = new IDBFactory()
    const store = createLocalMessageStore({ indexedDb })
    const count = MAX_WINDOW + 5
    const rows = Array.from({ length: count }, (_, index) => message(`m${index + 1}`, 'orchid', index + 1))
    await store.ingest(account, { writes: rows.map(row => ({ type: 'put', message: row })),       ranges: [{ chatId: 'chat-a', threadRootId: null, fromSeq: 1, toSeq: count, ev: 1 }] })
    const reply = message('reply', 'orchid', count + 1, { thread_root_id: 'm1' })
    await store.ingest(account, batch(reply))
    store.close()
    const reopened = createLocalMessageStore({ indexedDb })
    const window = await reopened.windows(account, ['chat-a'], count)
    expect(window.map(row => row.seq)).toEqual(Array.from({ length: MAX_WINDOW }, (_, index) => index + 6))
    expect(await reopened.page(account, { chatId: 'chat-a', beforeSeq: 6, limit: 5 })).toEqual({ rows: [], covered: false, ev: null })
    expect((await reopened.page(account, { chatId: 'chat-a', beforeSeq: count + 1, limit: 40 })).covered).toBe(true)
    // A thread keeps its replies; retention is per main stream.
    expect(ids((await reopened.page(account, { chatId: 'chat-a', threadRootId: 'm1', limit: 10 })).rows)).toContain('reply')
    reopened.close()
  })
})
