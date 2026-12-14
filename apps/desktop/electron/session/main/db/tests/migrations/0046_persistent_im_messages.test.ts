import { openFixture } from '@tooling/utils/db'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { applyMigrations, bundledMigrations, initializeDatabase } from '../../initialize'
import { createImMessageStore } from '../../../core/im-messages/store'
import { createMemoryLocalSyncDb } from '../../../../../../src/lib/localSyncDb'
import { confirmSentMessage, openImRepository } from '../../../../../../src/lib/imRepository'
import { initializeMessages, ingestMessages, prefetchMessages, readMessageCoverage } from '../../../../../../src/lib/messageIngest'
import { openConversation } from '../../../../../../src/lib/conversationReads'
import { clearMessageWindows, messageWindow, publishMessageWindows } from '../../../../../../src/lib/messageWindows'
import { chatService } from '../../../../../../src/lib/chat'
import { fetchChatHistoryPage, readMainMessageAt, restoreChatHistoryAnchor } from '../../../../../../src/store/chatWindowPublication'
import { ChatHistoryWindow } from '../../../../../../src/store/chatHistoryWindow'
import { loadMessageOverlays } from '../../../../../../src/lib/chatMessageRevalidation'

const network = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], reactions: [] as Record<string, unknown>[], from: vi.fn(), rpc: vi.fn() }))
vi.mock('@main/db/client', () => ({ db: {}, sqlite: {} }))
vi.mock('../../../../../../src/platform', () => ({ platform: { localMessages: 'sqlite' } }))
vi.mock('../../../../../../src/lib/supabase', () => ({
  chatDb: { from: network.from, rpc: network.rpc }, identityDb: {}, dataClient: {}, syncSchemaClientSession: vi.fn(), getCurrentAuthUserId: vi.fn(),
}))
vi.mock('../../../../../../src/lib/chatCanonicalStorage', () => ({ forwardCanonicalMessage: vi.fn(), uploadCanonicalGroupAvatar: vi.fn() }))

const previousUnpublishedWhen = 1793624400000
const skippedWhen = 1793536200000
const all = bundledMigrations()
const migration = all.find(entry => entry.tag.endsWith('_persistent_im_messages'))!

let fixture: Awaited<ReturnType<typeof openFixture>> | undefined
afterEach(() => { fixture?.close(); fixture = undefined; vi.unstubAllGlobals(); clearMessageWindows('account'); vi.restoreAllMocks() })

const message = (seq: number, chat = 'chat', sender = 'account') => {
  const value = messageItemFromRow({ id: `${chat}-${seq}`, chat_id: chat, seq, sender_user_id: sender,
    content_type: 'text', content: `orchid ${seq}`, created_at: '2026-11-03T00:00:00Z' }, 'account')!
  delete value.local_send_state
  return value
}

/** Route the renderer's imMessages IPC straight into a real store on the fixture connection. */
function installStore(store: ReturnType<typeof createImMessageStore>) {
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    const method = channel.replace('imMessages.', '') as keyof typeof store
    if (!channel.startsWith('imMessages.')) throw new Error(`Unexpected IPC ${channel}`)
    return (store[method] as (...args: unknown[]) => unknown)(...args)
  })
  vi.stubGlobal('window', { electronAPI: { invoke, eventOn: () => () => {} }, localStorage: { getItem: () => null, removeItem: () => {} } })
  return invoke
}

async function openStore() {
  fixture = await openFixture('empty')
  return createImMessageStore(fixture.sqlite)
}

describe('0046 migration', () => {
  let connection: Database.Database | undefined
  afterEach(() => { connection?.close(); connection = undefined })

  it('follows the published migration sequence and the previous unpublished timestamp', () => {
    expect(migration).toBeDefined()
    expect(migration.tag).toBe('0046_persistent_im_messages')
    const others = all.filter(entry => entry.tag < migration.tag)
    expect(migration.when).toBeGreaterThan(Math.max(previousUnpublishedWhen, ...others.map(entry => entry.when)))
  })

  it('rejects an obsolete message schema instead of silently skipping its replacement', () => {
    connection = new Database(':memory:')
    // Preserve the previous unpublished shape and migration timestamp. There is deliberately no
    // compatibility migration for this schema: a profile using it must fail before serving data.
    applyMigrations(connection, [{
      tag: '0045_previous_message_schema',
      when: previousUnpublishedWhen,
      sql: `CREATE TABLE im_messages (account_id text NOT NULL, id text NOT NULL, item text NOT NULL);
--> statement-breakpoint
INSERT INTO im_messages VALUES ('account', 'retained', '{"content":"retained body"}');`,
    }])
    const rows = connection.prepare('SELECT * FROM im_messages').all()
    const journal = connection.prepare('SELECT * FROM __drizzle_migrations').all()

    // Negative control through the production runner: a timestamp below the recorded one does
    // nothing, even though the obsolete table has an incompatible shape.
    expect(() => applyMigrations(connection!, [{ ...migration, when: skippedWhen }])).not.toThrow()
    expect(connection.prepare('SELECT * FROM im_messages').all()).toEqual(rows)
    expect(connection.prepare('SELECT * FROM __drizzle_migrations').all()).toEqual(journal)

    expect(() => applyMigrations(connection!, [migration])).toThrow(/im_messages.*already exists/i)
    expect(connection.prepare('SELECT * FROM im_messages').all()).toEqual(rows)
    expect(connection.prepare('SELECT * FROM __drizzle_migrations').all()).toEqual(journal)
  })

  it('upgrades the preceding schema once with empty tables, then keeps bodies across disposable search rebuilds', async () => {
    fixture = await openFixture('empty', { through: all[all.indexOf(migration) - 1]!.tag })
    const sql = fixture.sqlite
    sql.prepare('INSERT INTO kv(key,value) VALUES (?,?)').run('existing-session-state', 'kept')
    applyMigrations(sql, [migration])
    const journal = sql.prepare('SELECT * FROM __drizzle_migrations').all()
    applyMigrations(sql, [migration])
    expect(sql.prepare('SELECT * FROM __drizzle_migrations').all()).toEqual(journal)
    expect(sql.pragma('table_info(im_messages)')).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'rest' }), expect.objectContaining({ name: 'seq' }),
    ]))
    for (const table of ['im_messages', 'im_message_accounts', 'im_message_chats', 'im_message_tombstones']) {
      expect(sql.prepare(`SELECT * FROM ${table}`).all()).toEqual([])
    }
    const retained = { ...message(1), id: 'old', content: 'orchid retained', created_at: '2026-11-02T00:00:00Z' }
    // The current store runs only after all migrations; 0046's installation
    // and idempotence were asserted above on its own historical schema.
    applyMigrations(sql, all.filter(entry => entry.tag > migration.tag))
    const store = createImMessageStore(sql)
    store.ingest('account', { writes: [{ type: 'put', message: retained }] })
    sql.prepare('INSERT INTO kv(key,value) VALUES(?,?)').run('fts_version', 'obsolete')
    await initializeDatabase(sql)
    applyMigrations(sql, [migration])
    expect(store.page('account', { chatId: 'chat', limit: 10 }).rows).toEqual([retained])
    expect(sql.prepare('SELECT value FROM kv WHERE key=?').get('existing-session-state')).toEqual({ value: 'kept' })
    expect(sql.pragma('foreign_key_check')).toEqual([])
  })
})

describe('0046 store', () => {
  it('stores query columns once, preserves optional fields and an image\'s known size, and never stores send state', async () => {
    const store = await openStore()
    const value = { ...message(1), image_dimensions: { width: 10, height: 20 } }
    delete value.file_item_id
    delete value.thread_root_id
    delete value.is_whisper
    store.ingest('account', { writes: [{ type: 'put', message: { ...value, local_send_state: 'sending' } }] })
    expect(store.page('account', { chatId: 'chat', limit: 10 }).rows).toEqual([value])
    const row = fixture!.sqlite.prepare('SELECT * FROM im_messages').get() as Record<string, unknown>
    const rest = JSON.parse(String(row.rest))
    expect(Object.keys(rest).filter(key => key in row)).toEqual([])
    expect(rest).not.toHaveProperty('local_send_state')
    expect(fixture!.sqlite.pragma('table_info(im_messages)')).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'item' })]))
  })

  it('e6 refuses an uncovered interval while accepting known visible gaps', async () => {
    const store = await openStore()
    const rows = [...Array.from({ length: 50 }, (_, i) => message(i + 1)), ...Array.from({ length: 51 }, (_, i) => message(i + 80))]
    store.ingest('account', { writes: rows.map(value => ({ type: 'put', message: value })), ranges: [
      { chatId: 'chat', fromSeq: 1, toSeq: 50, ev: 1 }, { chatId: 'chat', fromSeq: 80, toSeq: 130, ev: 1 },
    ] })
    expect(store.page('account', { chatId: 'chat', beforeSeq: 80, limit: 30 })).toMatchObject({ covered: false })
    expect(store.page('account', { chatId: 'chat', beforeSeq: 110, limit: 30 })).toMatchObject({ covered: true })
    expect(store.page('account', { chatId: 'chat', beforeSeq: 51, limit: 60 })).toMatchObject({ covered: true })
    store.ingest('account', { writes: [], ranges: [{ chatId: 'chat', fromSeq: 51, toSeq: 79, ev: 1 }] })
    expect(store.page('account', { chatId: 'chat', beforeSeq: 80, limit: 30 }).covered).toBe(true)
    expect(fixture!.sqlite.prepare('SELECT from_seq,to_seq FROM im_message_ranges').all()).toEqual([{ from_seq: 1, to_seq: 130 }])
    store.ingest('account', { writes: [{ type: 'truncateRange', chatId: 'chat' }] })
    expect(store.page('account', { chatId: 'chat', beforeSeq: 80, limit: 30 }).covered).toBe(false)
    store.clearAccount('account')
    expect(fixture!.sqlite.prepare('SELECT * FROM im_message_ranges').all()).toEqual([])
  })
})

describe('0046 windows over the store', () => {
  it('e4 keeps bounded hot windows equal to real SQLite queries across mixed writes and renderer restarts', async () => {
    const store = await openStore()
    const invoke = installStore(store)
    initializeMessages('account')
    let seed = 54321
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
    for (let i = 0; i < 55; i++) {
      const chatId = random() % 2 ? 'chat' : 'other'
      const seq = random() % 180 + 1
      await ingestMessages('account', { writes: random() % 4 ? [{ type: 'put', message: message(seq, chatId) }]
        : [{ type: 'delete', chatId, id: `${chatId}-${seq}` }] })
      if (i % 9 === 0) {
        clearMessageWindows('account')
        initializeMessages('account')
        await prefetchMessages('account', ['chat', 'other'])
      }
      for (const chat of ['chat', 'other']) expect(messageWindow('account', chat)).toEqual(store.windows('account', [chat], 120))
    }
    let release!: () => void
    const delayed = new Promise<void>(resolve => { release = resolve })
    invoke.mockImplementationOnce(async channel => {
      expect(channel).toBe('imMessages.windows')
      const rows = store.windows('account', ['chat'], 120)
      await delayed
      return rows
    })
    const pending = prefetchMessages('account', ['chat'])
    await ingestMessages('account', 'clear')
    release(); await pending
    expect(messageWindow('account', 'chat')).toBeNull()
    await expect(ingestMessages('account', { writes: [{ type: 'put', message: message(200) }] }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(store.windows('account', ['chat'], 120)).toEqual([])
  })
})

describe('0046 network sources store before they return', () => {
  const rootId = '11111111-1111-4111-8111-111111111111'
  const raw = (seq = 1) => ({ id: `message-${seq}`, chat_id: 'chat', seq, sender_user_id: 'account',
    content_type: 'text', content: `orchid ${seq}`, created_at: '2026-11-03T00:00:00Z' })
  let store: ReturnType<typeof createImMessageStore>
  let repository: Awaited<ReturnType<typeof openImRepository>>
  const stored = () => store.page('account', { chatId: 'chat', limit: 100 }).rows

  beforeEach(async () => {
    network.rows = [raw()]
    network.reactions = []
    network.from.mockImplementation((table: string) => {
      const data = () => table === 'messages_view' ? network.rows : table === 'message_reactions' ? network.reactions : []
      const chain = {
        select: () => chain, eq: () => chain, is: () => chain, not: () => chain, or: () => chain,
        lt: () => chain, gt: () => chain, order: () => chain, in: () => chain,
        limit: async () => ({ data: data(), error: null }),
        // A paged read (a message's wakes) gets its slice of the rows and how many there are in all.
        range: async (from: number, to: number) => ({ data: data().slice(from, to + 1), error: null, count: data().length }),
        maybeSingle: async () => ({ data: table === 'chats' ? { kind: 'group' } : data()[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: data(), error: null }).then(resolve),
      }
      return chain
    })
    store = await openStore()
    installStore(store)
    const adapter = createMemoryLocalSyncDb()
    repository = await openImRepository('account', { adapter })
    // The dev counterfactual gets the same empty SQL observation sink without retrofitting any writer.
    if (messageWindow('account', '') === null) initializeMessages('account')
  })
  afterEach(() => repository?.close())

  it('e2 stores an older network page before history pagination returns it', async () => {
    const rows = await fetchChatHistoryPage('account')('chat', 'older', 80, 30)
    expect(rows).toHaveLength(1)
    expect(stored().map(row => row.id)).toEqual(['message-1'])
  })

  it('e2 stores the first network screen before getMessages returns it', async () => {
    expect(await chatService.getMessages('chat', 'account', 'initialLoad')).toHaveLength(1)
    expect(stored().map(row => row.id)).toEqual(['message-1'])
  })

  it('e2 stores the anchor and its network context before restoring a viewport', async () => {
    const window = { restoreAnchor: async (read: (chatId: string) => Promise<unknown>) => { await read('chat'); return true } } as ChatHistoryWindow
    expect(await restoreChatHistoryAnchor(window, 'account', 'message-1')).toBe(true)
    expect(stored().map(row => row.id)).toEqual(['message-1'])
  })

  it('e2 stores the forward network page used to heal a message gap', async () => {
    network.rows = [raw(51)]
    expect(await chatService.getMessages('chat', 'account', 'loadNewer', 60, undefined, 50)).toHaveLength(1)
    expect(stored().map(row => row.id)).toEqual(['message-51'])
  })

  it('e2 stores thread replies before their thread fetch returns', async () => {
    network.rows = [{ ...raw(2), thread_root_id: rootId }]
    expect(await chatService.getThreadMessages('chat', rootId, 'account', 100)).toHaveLength(1)
    expect(store.page('account', { chatId: 'chat', threadRootId: rootId, limit: 100 }).rows.map(row => row.id)).toEqual(['message-2'])
  })

  it('e2 stores a send acknowledgement in SQLite (the outbox removes its row only after this resolves)', async () => {
    await confirmSentMessage(repository, { clientMessageId: 'message-1', chatId: 'chat', senderUserId: 'account',
      payload: { content: 'orchid 1', contentType: 'text', toUserIds: null, replyToMessageId: null,
        threadRootId: null, isThreadRoot: false, isWhisper: false },
      state: 'sending', attempts: 0, lastError: null, enqueuedAt: '2026-11-03T00:00:00Z', updatedAt: '2026-11-03T00:00:00Z' },
    messageItemFromRow(raw(), 'account')!)
    expect(stored().map(row => row.id)).toEqual(['message-1'])
  })

  // The 69-message acceptance on a desktop that read this group before: 1–32 from then, 72–131 the tail read now.
  const peer = (seq: number) => message(seq, 'chat', 'peer')
  const peers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => peer(from + i))
  const held = async () => {
    const rows = peers
    await ingestMessages('account', { writes: [...rows(1, 32), ...rows(72, 131)].map(value => ({ type: 'put', message: value })),
      ranges: [{ chatId: 'chat', fromSeq: 1, toSeq: 32, ev: 159 }, { chatId: 'chat', fromSeq: 72, toSeq: 131, ev: 159 }] })
    const seqs = () => messageWindow('account', 'chat')!.map(row => row.seq)
    return { seqs }
  }

  it('publishes the stretch through to the tail, not an older range across a hole', async () => {
    const { seqs } = await held()
    expect(seqs()).toEqual(Array.from({ length: 60 }, (_, i) => 72 + i))
    const window = new ChatHistoryWindow('account')
    window.reset('chat', messageWindow('account', 'chat')!)
    expect(window.getSnapshot().hasOlder).toBe(true)
    network.rows = Array.from({ length: 30 }, (_, i) => raw(42 + i))
    network.from.mockClear()
    expect(await window.load('older', fetchChatHistoryPage('account'))).toBe(true)
    expect(network.from).toHaveBeenCalledWith('messages_view')
    expect(window.getSnapshot().messages[0]!.seq).toBe(42)
  })

  it('keeps a row read on its own (a jump\'s) out of the window until the hole is read', async () => {
    const { seqs } = await held()
    network.rows = [raw(52)]
    expect((await readMainMessageAt('account', 'chat', 52))?.seq).toBe(52)
    expect(seqs()).not.toContain(52)
    expect(seqs()[0]).toBe(72)
    network.rows = Array.from({ length: 39 }, (_, i) => raw(33 + i))
    await chatService.getMessages('chat', 'account', 'loadOlder', 60, 72)
    expect(seqs()[0]).toBeLessThanOrEqual(33)
    expect(seqs()).toContain(52)
  })

  it('a live arrival continues the tail; a store holding one old range alone shows it', async () => {
    const { seqs } = await held()
    await ingestMessages('account', { channel: { chatId: 'chat', from: 159, to: 160 }, writes: [{ type: 'put', message: peer(132) }] })
    expect(seqs().slice(-2)).toEqual([131, 132])
    expect(seqs()[0]).toBe(72)
    await ingestMessages('account', { writes: Array.from({ length: 32 }, (_, i) => ({ type: 'put', message: message(1 + i, 'other') })),
      ranges: [{ chatId: 'other', fromSeq: 1, toSeq: 32, ev: 7 }] })
    clearMessageWindows('account')
    initializeMessages('account')
    await prefetchMessages('account', ['other'])
    expect(messageWindow('account', 'other')!.map(row => row.seq)).toEqual(Array.from({ length: 32 }, (_, i) => 1 + i))
  })

  it('my own confirmed send above the covered tail joins it: it is stored before its event covers it', async () => {
    const { seqs } = await held()
    await ingestMessages('account', { writes: [{ type: 'put', message: message(150) }] })
    expect(seqs().slice(-2)).toEqual([131, 150])
  })

  // @@@contiguous-window: only a hole in what the store covers leaves rows behind, not a window moving on past them.
  it('a covered burst larger than the window leaves nothing behind; a tail read across a hole leaves the old stretch', async () => {
    await held()
    const behind: string[] = []
    publishMessageWindows('account', (_chat, _rows, _deleted, left) => { behind.push(...left ?? []) })
    await ingestMessages('account', { writes: peers(132, 331).map(value => ({ type: 'put', message: value })),
      ranges: [{ chatId: 'chat', fromSeq: 132, toSeq: 331, ev: 170 }] })
    expect(messageWindow('account', 'chat')![0]!.seq).toBe(212)
    expect(behind).toEqual([])
    await ingestMessages('account', { writes: peers(400, 459).map(value => ({ type: 'put', message: value })),
      ranges: [{ chatId: 'chat', fromSeq: 400, toSeq: 459, ev: 180 }] })
    expect(messageWindow('account', 'chat')!.map(row => row.seq)).toEqual(Array.from({ length: 60 }, (_, i) => 400 + i))
    expect(behind).toEqual(Array.from({ length: 120 }, (_, i) => `chat-${212 + i}`))
  })

  // @@@commit-publication: what the viewport cache is told, in order, and whether the calls came in one synchronous run
  // (one run draws one frame: a removal and its rows apart would draw the list emptied between).
  const watch = () => {
    const calls: { seqs: number[] | null; removed?: string[]; run: number }[] = []
    let run = 0, open = false
    publishMessageWindows('account', (chatId, rows, removed) => {
      if (chatId !== 'chat') return
      if (!open) { open = true; run += 1; queueMicrotask(() => { open = false }) }
      calls.push({ seqs: rows && rows.map(row => row.seq), ...removed ? { removed: [...removed] } : {}, run })
    })
    return calls
  }
  const channelRow = (seq: number) => ({ ...raw(seq), id: `chat-${seq}`, sender_user_id: 'peer', reactions: [], deliveries: [], delivery_blocks: [], deleted_at: null, ev: seq })
  const room = { roster: { v: 0 }, settings: { v: 0 }, tasks: { v: 0 }, announcements: { v: 0 } }

  // The server's side of @@@view-v: a view other than mine now (1), or none with no tail, is answered from nothing.
  const answerOpen = async (_name: string, args: { p_tail_seq: number; p_view_v: number | null }) => {
    const fresh = (args.p_view_v !== null && args.p_view_v !== 1) || !args.p_tail_seq
    return { error: null, data: { ev: 4, latest_seq: 3, view_v: 1, room, changed: [], reads: [], people: [], latest: fresh ? [channelRow(3)] : null } }
  }
  const seedView = (viewV?: number) => ingestMessages('account', {
    writes: [...viewV === undefined ? [] : [{ type: 'chatAccess' as const, access: { chatId: 'chat', viewV } }], ...[peer(2), peer(3)].map(value => ({ type: 'put' as const, message: value }))],
    ranges: [{ chatId: 'chat', fromSeq: 1, toSeq: 3, ev: 3 }] })

  it('a view change replaces the stored rows with one request and one write: the list is never published emptied', async () => {
    await seedView(0)
    const calls = watch()
    network.rpc.mockClear()
    // I hid message 2 on another device: my view is now 1, and only 3 is in it.
    network.rpc.mockImplementation(answerOpen)
    await openConversation('account', 'chat')
    expect(network.rpc.mock.calls.map(([, args]) => [(args as { p_tail_seq: number }).p_tail_seq, (args as { p_view_v: number | null }).p_view_v])).toEqual([[3, 0]])
    expect(stored().map(row => row.seq)).toEqual([3])
    expect(calls).toEqual([{ seqs: [], removed: ['chat-2', 'chat-3'], run: 1 }, { seqs: [3], run: 1 }])
    expect((await readMessageCoverage('account', 'chat')).ranges.map(range => [range.fromSeq, range.toSeq])).toEqual([[1, 3]])
  })

  it('rows stored before their view was known are read again from nothing, and still replaced in one write', async () => {
    await seedView()
    const calls = watch()
    network.rpc.mockClear()
    network.rpc.mockImplementation(answerOpen)
    await openConversation('account', 'chat')
    expect(network.rpc.mock.calls.map(([, args]) => [(args as { p_tail_seq: number }).p_tail_seq, (args as { p_view_v: number | null }).p_view_v])).toEqual([[3, null], [0, null]])
    expect(stored().map(row => row.seq)).toEqual([3])
    expect(calls).toEqual([{ seqs: [], removed: ['chat-2', 'chat-3'], run: 1 }, { seqs: [3], run: 1 }])
  })

  it('a failed read-back still removes what its commit removed, and the next commit, even an empty one, reads it again', async () => {
    await held()
    const calls = watch()
    vi.spyOn(store, 'windows').mockImplementationOnce(() => { throw new Error('local read failed') })
    await expect(ingestMessages('account', { writes: [{ type: 'delete', chatId: 'chat', id: 'chat-130' }, { type: 'delete', chatId: 'chat', id: 'chat-131' },
      { type: 'put', message: { ...peer(129), content: 'edited' } }] })).rejects.toThrow('local read failed')
    expect(calls).toEqual([{ seqs: [], removed: ['chat-130', 'chat-131'], run: 1 }])
    await ingestMessages('account', { writes: [] })
    expect(calls.at(-1)?.seqs?.slice(-2)).toEqual([128, 129])
    expect(messageWindow('account', 'chat')!.at(-1)?.content).toBe('edited')
  })

  it('a window read a later commit to its conversation overtook is not published', async () => {
    const { seqs } = await held()
    const calls = watch()
    const real = store.windows.bind(store), gate = Promise.withResolvers<void>()
    // The prefetch reads the window, then is held while the commit lands and publishes its own.
    // The IPC answer is awaited, so a held promise stands for a slow local read.
    vi.spyOn(store, 'windows').mockImplementationOnce((...args) => { const rows = real(...args); return gate.promise.then(() => rows) as unknown as MessageItem[] })
    const prefetch = prefetchMessages('account', ['chat'])
    await ingestMessages('account', { channel: { chatId: 'chat', from: 159, to: 160 },
      writes: [{ type: 'delete', chatId: 'chat', id: 'chat-131' }, { type: 'put', message: peer(132) }] })
    gate.resolve()
    await prefetch
    expect(seqs().slice(-2)).toEqual([130, 132])
    expect(calls.flatMap(call => call.seqs ?? [])).not.toContain(131)
  })

  it('e2 persists a server reaction on the canonical SQLite row rather than a view copy', async () => {
    store.ingest('account', { writes: [{ type: 'put', message: messageItemFromRow(raw(), 'account')! }] })
    network.reactions = [{ message_id: 'message-1', user_id: 'account', emoji: 'x' }]
    await loadMessageOverlays([{ id: 'message-1', chat_id: 'chat' }], 'account')
    expect(stored()[0]!.reactions).toEqual([{ emoji: 'x', count: 1, my_reaction: true }])
  })
})
