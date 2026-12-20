// @vitest-environment jsdom
// A message row carries the agents it wakes (message_row's `wakes`), so my new message's first read ring needs no
// further read. Rows stored before had none and nothing sends them again: the phone's message cache goes once at v6
// (the desktop's session migration 0072), keeping tombstones, view versions and overlays; nothing unsent lives there.
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { IN_FILTER_CHUNK } from '@gugu/core/shared/inChunks'
import { requestResult } from '../../../../apps/desktop/src/lib/indexedDbHandle'
import { createLocalMessageStore } from '../../../../apps/desktop/src/lib/messages/localMessageStore'
import { openLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { createReactHarness, message } from '../../../support/testHarness'

const rpc = vi.hoisted(() => ({ asked: [] as Array<{ table: string; ids: string[] }>, inFlight: new Map<string, number>(), most: new Map<string, number>() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { from: (table: string) => {
  let ids: string[] = []
  const query = {
    select: () => query, order: () => query,
    in: (_column: string, list: string[]) => { ids = list; rpc.asked.push({ table, ids }); return query },
    // Each read answers a moment later, so reads asked together are seen in flight together.
    then: (resolve: (value: unknown) => unknown) => {
      rpc.inFlight.set(table, (rpc.inFlight.get(table) ?? 0) + 1)
      rpc.most.set(table, Math.max(rpc.most.get(table) ?? 0, rpc.inFlight.get(table)!))
      setTimeout(() => { rpc.inFlight.set(table, rpc.inFlight.get(table)! - 1); resolve({ data: [], error: null }) }, 5)
    },
    range: async () => {
      const data = ids.filter(id => id === 'woke').map(id => ({ message_id: id, agent_user_id: 'agent-1' }))
      return { data, error: null, count: data.length }
    },
  }
  return query
} } }))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', async (original) => ({ ...await original<object>(), ingestMessages: async () => [] }))
const { loadMessageOverlays } = await import('../../../../apps/desktop/src/lib/chatMessageRevalidation')
const { useMessageDelivery } = await import('../../../../apps/desktop/src/hooks/useMessageDelivery')

const stores: Array<{ close: () => void }> = []
afterEach(() => { for (const store of stores.splice(0)) store.close(); vi.unstubAllGlobals(); rpc.asked.length = 0; rpc.most.clear() })
const owner = 'aaaaaaaa-0000-4000-8000-000000000001'
const row = (id: string, seq: number, extra: Record<string, unknown> = {}) => messageItemFromRow({ id, chat_id: 'room', seq, sender_user_id: owner,
  content_type: 'text', content: id, created_at: '2026-12-13T00:00:00Z', ...extra }, owner)!

describe('a message row with its wakes', () => {
  it('reads wakes as they come; absent or malformed stays unknown, never an empty list', () => {
    expect(row('a', 1, { wakes: ['agent-1', 'agent-2'] }).wakes).toEqual(['agent-1', 'agent-2'])
    expect(row('b', 1, { wakes: [] }).wakes).toEqual([])
    expect(row('c', 1)).not.toHaveProperty('wakes')
    expect(row('d', 1, { wakes: [7] })).not.toHaveProperty('wakes')
  })

  it('my new message\'s ring is drawn from its row, with no further read', async () => {
    let facts: ReturnType<typeof useMessageDelivery>['recipientFacts'] | null = null
    const rows: MessageItem[] = [row('mine', 3, { wakes: ['agent-1'] }), row('unknown', 4), message({ id: 'theirs', chat_id: 'room', seq: 5, sender_user_id: 'peer', is_mine: false, wakes: ['agent-1'] })]
    function Probe() { facts = useMessageDelivery(rows, {}).recipientFacts; return null }
    const harness = createReactHarness()
    try {
      await harness.render(createElement(Probe))
      expect([...facts!.wakes.entries()].map(([id, agents]) => [id, [...agents]])).toEqual([['mine', ['agent-1']]])
      expect(rpc.asked).toEqual([])
    } finally { harness.cleanup() }
  })

  it('a page read asks the wakes of my sent messages that came without them, and no request when there are none', async () => {
    const page = [row('woke', 2), row('quiet', 3), row('known', 4, { wakes: [] }), row('gone', 5, { retracted_at: '2026-12-13T00:00:01Z' }),
      message({ id: 'theirs', chat_id: 'room', seq: 6, sender_user_id: 'peer', is_mine: false })]
    const overlays = await loadMessageOverlays(page, owner)
    expect(rpc.asked.filter(read => read.table === 'message_agent_wakes')).toEqual([{ table: 'message_agent_wakes', ids: ['woke', 'quiet'] }])
    expect(overlays.get('woke')?.wakes).toEqual(['agent-1'])
    expect(overlays.get('quiet')?.wakes).toEqual([])
    expect(overlays.get('known')).not.toHaveProperty('wakes')
    rpc.asked.length = 0
    await loadMessageOverlays([row('known', 4, { wakes: [] }), message({ id: 'theirs', chat_id: 'room', seq: 6, sender_user_id: 'peer', is_mine: false })], owner)
    expect(rpc.asked.filter(read => read.table === 'message_agent_wakes')).toEqual([])
  })

  it('more ids than one read takes: each table reads its chunks side by side, one request a chunk', async () => {
    // The unread locator's 120 messages: two chunks for each overlay table.
    const page = Array.from({ length: 120 }, (_, index) => message({ id: `m-${index}`, chat_id: 'room', seq: index + 1, sender_user_id: 'peer', is_mine: false }))
    await loadMessageOverlays(page, owner)
    const tables = ['message_reactions', 'message_deliveries', 'message_agent_delivery_blocks']
    for (const table of tables) {
      const reads = rpc.asked.filter(read => read.table === table)
      expect(rpc.most.get(table)).toBe(2)
      expect(reads.map(read => read.ids.length)).toEqual([IN_FILTER_CHUNK, 120 - IN_FILTER_CHUNK])
      expect(reads.flatMap(read => read.ids)).toEqual(page.map(item => item.id))
    }
  })
})

describe('the phone\'s message cache at v6', () => {
  /** The database as a build at v4, or at v5 (#5647: the chat sequence index and the read revisions), left it. */
  function stored(factory: IDBFactory, version: 4 | 5, fill: (tx: IDBTransaction) => void): Promise<void> {
    const opening = factory.open('gugu.messages.v1', version)
    opening.onupgradeneeded = () => {
      const db = opening.result
      const messages = db.createObjectStore('messages', { keyPath: ['accountId', 'id'] })
      messages.createIndex('chat', ['accountId', 'chatId'])
      db.createObjectStore('ranges', { keyPath: ['accountId', 'chatId', 'root'] })
      db.createObjectStore('tombstones', { keyPath: ['accountId', 'chatId', 'messageId'] })
      db.createObjectStore('access', { keyPath: ['accountId', 'chatId'] })
      db.createObjectStore('retired_accounts', { keyPath: 'accountId' })
      db.createObjectStore('overlays', { keyPath: ['accountId', 'chatId', 'messageId'] })
      if (version === 5) {
        messages.createIndex('chat_sequence', ['accountId', 'chatId', 'message.seq', 'id'])
        db.createObjectStore('read_revisions')
      }
      fill(opening.transaction!)
    }
    return requestResult(opening).then(db => db.close())
  }
  const v4 = (factory: IDBFactory, fill: (tx: IDBTransaction) => void) => stored(factory, 4, fill)
  const cached = (tx: IDBTransaction) => {
    tx.objectStore('messages').put({ accountId: owner, id: 'kept', chatId: 'room', message: row('kept', 1) })
    tx.objectStore('ranges').put({ accountId: owner, chatId: 'room', root: '', ranges: [{ fromSeq: 1, toSeq: 1, ev: 4 }] })
    tx.objectStore('tombstones').put({ accountId: owner, chatId: 'room', messageId: 'deleted' })
    tx.objectStore('access').put({ accountId: owner, chatId: 'room', sourceChatId: null, viewV: 3 })
    tx.objectStore('overlays').put({ accountId: owner, chatId: 'room', messageId: 'kept', agentSender: { id: 'agent-1', name: 'A' } })
  }
  /** What the upgrade must leave: #5647's v5 schema, tombstones, view versions and overlays; no rows, no coverage. */
  async function upgraded(factory: IDBFactory) {
    const db = await requestResult(factory.open('gugu.messages.v1'))
    try {
      expect(db.version).toBe(6)
      expect([...db.objectStoreNames]).toContain('read_revisions')
      const tx = db.transaction(['messages', 'ranges', 'tombstones', 'access', 'overlays', 'read_revisions'], 'readonly')
      expect([...tx.objectStore('messages').indexNames]).toContain('chat_sequence')
      return {
        messages: await requestResult(tx.objectStore('messages').getAll()), ranges: await requestResult(tx.objectStore('ranges').getAll()),
        tombstones: await requestResult(tx.objectStore('tombstones').getAll()), access: await requestResult(tx.objectStore('access').getAll()),
        overlays: await requestResult(tx.objectStore('overlays').getAll()), revisions: await requestResult(tx.objectStore('read_revisions').getAll()),
      }
    } finally { db.close() }
  }

  it('v4 to v6 at once: #5647\'s v5 step runs, the cached rows and coverage go; tombstones, view versions and overlays stay', async () => {
    const factory = new IDBFactory()
    vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    await v4(factory, cached)
    const store = open(factory)
    expect(await store.page(owner, { chatId: 'room', beforeSeq: 2, limit: 5 })).toMatchObject({ rows: [], covered: false })
    store.close()
    expect(await upgraded(factory)).toMatchObject({ messages: [], ranges: [], tombstones: [{ messageId: 'deleted' }], access: [{ viewV: 3 }], overlays: [{ messageId: 'kept' }] })
  })

  it('v5 (with #5647\'s step) to v6: the cached rows and coverage go; its index, its store and the account\'s read revision stay', async () => {
    const factory = new IDBFactory()
    vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    await stored(factory, 5, (tx) => { cached(tx); tx.objectStore('read_revisions').put('generation-1', owner) })
    const store = open(factory)
    expect(await store.page(owner, { chatId: 'room', beforeSeq: 2, limit: 5 })).toMatchObject({ rows: [], covered: false })
    store.close()
    expect(await upgraded(factory)).toMatchObject({ messages: [], ranges: [], tombstones: [{ messageId: 'deleted' }], access: [{ viewV: 3 }],
      overlays: [{ messageId: 'kept' }], revisions: ['generation-1'] })
  })

  it('opened again at v6, nothing is cleared', async () => {
    const factory = new IDBFactory()
    vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const first = open(factory)
    await first.ingest(owner, { writes: [{ type: 'put', message: row('after', 3, { wakes: ['agent-1'] }) }] })
    first.close()
    const again = open(factory)
    expect((await again.windows(owner, ['room'], 10)).map(row => [row.id, row.wakes])).toEqual([['after', ['agent-1']]])
  })
  const open = (factory: IDBFactory) => { const store = createLocalMessageStore({ indexedDb: factory }); stores.push(store); return store }

  it('rows and coverage go once; tombstones, view versions and overlays stay', async () => {
    const factory = new IDBFactory()
    vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    await v4(factory, (tx) => {
      tx.objectStore('messages').put({ accountId: owner, id: 'kept', chatId: 'room', message: row('kept', 1) })
      tx.objectStore('ranges').put({ accountId: owner, chatId: 'room', root: '', ranges: [{ fromSeq: 1, toSeq: 1, ev: 4 }] })
      tx.objectStore('tombstones').put({ accountId: owner, chatId: 'room', messageId: 'deleted' })
      tx.objectStore('access').put({ accountId: owner, chatId: 'room', sourceChatId: null, viewV: 3 })
      tx.objectStore('overlays').put({ accountId: owner, chatId: 'room', messageId: 'kept', agentSender: { id: 'agent-1', name: 'A' } })
    })
    const store = open(factory)
    expect(await store.page(owner, { chatId: 'room', beforeSeq: 2, limit: 5 })).toMatchObject({ rows: [], covered: false })
    // The tombstone still holds: a deleted message never comes back.
    await store.ingest(owner, { writes: [{ type: 'put', message: row('deleted', 2) }, { type: 'put', message: row('next', 3, { wakes: [] }) }] })
    expect((await store.windows(owner, ['room'], 10)).map(row => [row.id, row.wakes])).toEqual([['next', []]])
    const db = await requestResult(factory.open('gugu.messages.v1'))
    try {
      expect(db.version).toBe(6)
      const tx = db.transaction(['access', 'overlays'], 'readonly')
      expect(await requestResult(tx.objectStore('access').getAll())).toMatchObject([{ chatId: 'room', viewV: 3 }])
      expect(await requestResult(tx.objectStore('overlays').getAll())).toHaveLength(1)
    } finally { db.close() }
  })

  it('a message still sending at the upgrade stays: it is the account\'s outbox, and an unconfirmed row is never stored here', async () => {
    const factory = new IDBFactory()
    vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const local = await openLocalSyncDb(factory)
    const sending = { accountId: owner, id: 'client-1', value: { clientMessageId: 'client-1', senderUserId: owner, chatId: 'room', payload: { content: 'hi', contentType: 'text', toUserIds: null, replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
      state: 'sending', attempts: 1, lastError: null, enqueuedAt: '2026-12-13T00:00:00Z', updatedAt: '2026-12-13T00:00:00Z' } }
    await local.commit([{ type: 'put', store: 'outbox', value: sending }])
    await v4(factory, (tx) => { tx.objectStore('messages').put({ accountId: owner, id: 'kept', chatId: 'room', message: row('kept', 1) }) })
    const store = open(factory)
    await store.ingest(owner, { writes: [{ type: 'put', message: row('client-1', -1) }] })
    expect(await store.windows(owner, ['room'], 10)).toEqual([])
    expect((await local.loadAccount(owner)).outbox.map(row => row.id)).toEqual(['client-1'])
    local.close()
  })
})
