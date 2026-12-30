// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBIndex, IDBKeyRange, IDBObjectStore as FakeStore } from 'fake-indexeddb'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import type { ImMessageBatch } from '../../../../apps/desktop/src/session/shared/core/im-messages'
import { createLocalMessageStore } from '../../../../apps/desktop/src/lib/messages/localMessageStore'
import { chatDb } from '../../../../apps/desktop/src/lib/supabase'
import { confirmRejoinedView } from '../../../../apps/desktop/src/lib/conversationReads'
import { initializeMessages, ingestMessages, readMessageCoverage } from '../../../../apps/desktop/src/lib/messageIngest'
import { eraseClosedImAccount } from '../../../../apps/desktop/src/lib/imRepository'
import { openLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { identityFromRow } from '../../../../apps/desktop/src/lib/displayIdentity'
import { displayIdentity } from '../../../support/testHarness'
import { ownDatabases } from '../../../support/ownIndexedDb'
import { requestResult, transactionDone } from '../../../../apps/desktop/src/lib/indexedDbHandle'

const names = ['messages', 'ranges', 'tombstones', 'access', 'overlays']
const stores: ReturnType<typeof createLocalMessageStore>[] = []
afterEach(() => { for (const store of stores.splice(0)) store.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function fixture() {
  const factory = new IDBFactory()
  vi.stubGlobal('indexedDB', factory); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const open = () => { const store = createLocalMessageStore({ indexedDb: factory }); stores.push(store); return store }
  // The prototype spies below act on this test's databases only, never on another file's store still running here.
  return { factory, own: ownDatabases(factory), open, a: crypto.randomUUID(), b: crypto.randomUUID() }
}
function batch(owner: string, id: string): ImMessageBatch {
  const message = messageItemFromRow({ id, chat_id: 'room', seq: 1, sender_user_id: owner,
    content_type: 'text', content: 'private cached message', created_at: '2026-11-02T00:00:00Z' }, owner)!
  return { writes: [{ type: 'chatAccess', access: { chatId: 'room', viewV: 1 } },
    { type: 'put', message }, { type: 'delete', chatId: 'room', id: 'absent' }],     ranges: [{ chatId: 'room', fromSeq: 1, toSeq: 1, ev: 1 }] }
}
async function snapshot(factory: IDBFactory, owner: string) {
  const db = await requestResult(factory.open('gugu.messages.v1'))
  try {
    const transaction = db.transaction([...names, 'retired_accounts'], 'readonly')
    const done = transactionDone(transaction)
    const rows = await Promise.all([...names, 'retired_accounts'].map(async name => [name,
      (await requestResult(transaction.objectStore(name).getAll()) as { accountId: string }[]).filter(row => row.accountId === owner)] as const))
    await done
    return Object.fromEntries(rows)
  } finally { db.close() }
}
const dataRows = (rows: Awaited<ReturnType<typeof snapshot>>) => names.flatMap(name => rows[name])

describe('trusted deletion of the separate phone message database', () => {
  // Since v6 a stored message carries its wakes; rows stored before go once (messageCacheWakes.test.ts).
  it('upgrades the dev v1 message database: its cached rows and coverage go, nothing is left half', async () => {
    const f = fixture(), opening = f.factory.open('gugu.messages.v1', 1)
    opening.onupgradeneeded = () => {
      const db = opening.result
      db.createObjectStore('messages', { keyPath: ['accountId', 'id'] }).createIndex('chat', ['accountId', 'chatId'])
      db.createObjectStore('ranges', { keyPath: ['accountId', 'chatId', 'root'] })
      db.createObjectStore('tombstones', { keyPath: ['accountId', 'chatId', 'messageId'] })
      db.createObjectStore('access', { keyPath: ['accountId', 'chatId'] })
      db.createObjectStore('accounts', { keyPath: 'accountId' })
      const put = batch(f.a, 'kept').writes.find(write => write.type === 'put')!
      if (put.type !== 'put') throw new Error('Missing message fixture')
      opening.transaction!.objectStore('messages').put({ accountId: f.a, id: 'kept', chatId: 'room', claimed: '7', message: put.message })
      opening.transaction!.objectStore('accounts').put({ accountId: f.a, through: '7' })
      opening.transaction!.objectStore('ranges').put({ accountId: f.a, chatId: 'room', root: '', ranges: [{ fromSeq: 1, toSeq: 1 }] })
    }
    const previous = await requestResult(opening); previous.close()
    const store = f.open()
    expect((await store.windows(f.a, ['room'], 10)).map(row => row.id)).toEqual([])
    expect((await snapshot(f.factory, f.a)).retired_accounts).toEqual([])
    expect((await snapshot(f.factory, f.a)).ranges).toEqual([])
    expect(await store.page(f.a, { chatId: 'room', beforeSeq: 2, limit: 1 })).toMatchObject({ covered: false, ev: null })
  })

  // The build before kept the account log's cursor in `accounts`; the new one opens it once: the cursor goes and the access
  // fact stays. Since v6 the cached rows and their coverage go too (messageCacheWakes.test.ts).
  it('upgrades the v3 message database in place: the log cursor goes, access stays, rows and ranges go', async () => {
    const f = fixture(), opening = f.factory.open('gugu.messages.v1', 3)
    const put = batch(f.a, 'kept').writes.find(write => write.type === 'put')!
    if (put.type !== 'put') throw new Error('Missing message fixture')
    opening.onupgradeneeded = () => {
      const db = opening.result
      db.createObjectStore('messages', { keyPath: ['accountId', 'id'] }).createIndex('chat', ['accountId', 'chatId'])
      db.createObjectStore('ranges', { keyPath: ['accountId', 'chatId', 'root'] })
      db.createObjectStore('tombstones', { keyPath: ['accountId', 'chatId', 'messageId'] })
      db.createObjectStore('access', { keyPath: ['accountId', 'chatId'] })
      db.createObjectStore('accounts', { keyPath: 'accountId' })
      db.createObjectStore('retired_accounts', { keyPath: 'accountId' })
      db.createObjectStore('overlays', { keyPath: ['accountId', 'chatId', 'messageId'] })
      const tx = opening.transaction!
      tx.objectStore('messages').put({ accountId: f.a, id: 'kept', chatId: 'room', message: put.message })
      tx.objectStore('ranges').put({ accountId: f.a, chatId: 'room', root: '', ranges: [{ fromSeq: 1, toSeq: 1, ev: 4 }] })
      tx.objectStore('access').put({ accountId: f.a, chatId: 'room', sourceChatId: null, ownMember: true, membershipRevoked: false,
        archived: true, membershipRevision: '5', chatRevision: '5', viewV: null })
      tx.objectStore('accounts').put({ accountId: f.a, through: '42' })
    }
    const previous = await requestResult(opening); previous.close()
    const store = f.open()
    expect(await store.page(f.a, { chatId: 'room', beforeSeq: 2, limit: 1 })).toMatchObject({ rows: [], covered: false })
    const upgraded = await requestResult(f.factory.open('gugu.messages.v1'))
    try {
      expect(upgraded.version).toBe(6)
      expect([...upgraded.objectStoreNames]).not.toContain('accounts')
    } finally { upgraded.close() }
    // Its access fact stays: a seat I hold keeps the history, archived or not.
    await store.ingest(f.a, { writes: [{ type: 'put', message: { ...put.message, id: 'next', seq: 2 } }] })
    expect((await store.windows(f.a, ['room'], 10)).map(row => row.id)).toEqual(['next'])
    store.close()
  })

  it('purges every A row, rejects cached/late/reopened A writes, and keeps B unchanged', async () => {
    const f = fixture(), first = f.open(), second = f.open()
    await first.ingest(f.a, batch(f.a, 'a')); await first.ingest(f.b, batch(f.b, 'b'))
    expect(await second.windows(f.a, ['room'], 10)).toHaveLength(1)
    const beforeB = await snapshot(f.factory, f.b)
    await first.retireAccount(f.a)
    expect(dataRows(await snapshot(f.factory, f.a))).toEqual([])
    expect((await snapshot(f.factory, f.a)).retired_accounts).toHaveLength(1)
    await expect(second.ingest(f.a, batch(f.a, 'late'))).rejects.toThrow('im_account_retired')
    await expect(second.windows(f.a, ['room'], 10)).rejects.toThrow('im_account_retired')
    await second.clearAccount(f.a)
    first.close(); second.close()
    const reopened = f.open()
    await expect(reopened.ingest(f.a, { writes: [{ type: 'chatAccess', access: { chatId: 'room', viewV: 1 } }] })).rejects.toThrow('im_account_retired')
    await expect(reopened.ingest(f.a, batch(f.a, 'after-restart'))).rejects.toThrow('im_account_retired')
    expect(await snapshot(f.factory, f.b)).toEqual(beforeB)
    await reopened.ingest(f.b, batch(f.b, 'new-b'))
    expect((await reopened.windows(f.b, ['room'], 10)).map(row => row.id).sort()).toEqual(['b', 'new-b'])
    await reopened.retireAccount(f.a)
    expect(dataRows(await snapshot(f.factory, f.a))).toEqual([])
  })

  it('purges an already-dispatched write and refuses a write ordered after retirement', async () => {
    const f = fixture(), first = f.open(), second = f.open()
    await first.ingest(f.b, batch(f.b, 'b')); await second.windows(f.a, ['room'], 10)
    let entered!: () => void
    const writingRows = new Promise<void>(resolve => { entered = resolve })
    const original = FakeStore.prototype.put
    vi.spyOn(FakeStore.prototype, 'put').mockImplementation(function(this: InstanceType<typeof FakeStore>, ...args: Parameters<typeof original>) {
      const result = original.apply(this, args)
      if (f.own(this.transaction.db) && this.name === 'messages') entered()
      return result
    })
    const writing = second.ingest(f.a, batch(f.a, 'in-flight'))
    await writingRows
    await Promise.all([writing, first.retireAccount(f.a)])
    expect(dataRows(await snapshot(f.factory, f.a))).toEqual([])
    const retiring = first.retireAccount(f.b)
    const refused = expect(second.ingest(f.b, batch(f.b, 'late-b'))).rejects.toThrow('im_account_retired')
    await retiring; await refused
    expect(dataRows(await snapshot(f.factory, f.b))).toEqual([])
  })

  it('rolls back the retirement marker and all deletes together when cleanup fails', async () => {
    const f = fixture(), store = f.open()
    await store.ingest(f.a, batch(f.a, 'original'))
    const before = await snapshot(f.factory, f.a), original = FakeStore.prototype.delete
    const failure = vi.spyOn(FakeStore.prototype, 'delete').mockImplementation(function(this: InstanceType<typeof FakeStore>, ...args: Parameters<typeof original>) {
      if (f.own(this.transaction.db) && this.name === 'access') throw new Error('Injected message cleanup failure')
      return original.apply(this, args)
    })
    await expect(store.retireAccount(f.a)).rejects.toThrow('Injected message cleanup failure')
    failure.mockRestore()
    expect(await snapshot(f.factory, f.a)).toEqual(before)
    await store.ingest(f.a, batch(f.a, 'still-normal'))
  })

  it('the existing trusted-deleted finalizer retires both databases before returning', async () => {
    const f = fixture(), otherWindow = f.open(), sync = await openLocalSyncDb(f.factory)
    try {
      initializeMessages(f.a); initializeMessages(f.b)
      await ingestMessages(f.a, batch(f.a, 'a')); await ingestMessages(f.b, batch(f.b, 'b'))
      await sync.commit([{ type: 'put', store: 'roster', value: { accountId: f.a, id: 'room', value: { chat_id: 'room', v: 7, seats: [] } } }])
      const beforeB = await snapshot(f.factory, f.b)
      await eraseClosedImAccount(f.a, sync)
      expect(dataRows(await snapshot(f.factory, f.a))).toEqual([])
      expect(Object.values(await sync.loadAccount(f.a)).flat()).toEqual([])
      await expect(otherWindow.ingest(f.a, batch(f.a, 'late'))).rejects.toThrow('im_account_retired')
      initializeMessages(f.a)
      await expect(ingestMessages(f.a, batch(f.a, 'reopened'))).rejects.toThrow('im_account_retired')
      expect(await snapshot(f.factory, f.b)).toEqual(beforeB)
    } finally { sync.close() }
  })

  it('ordinary logout clearing still permits the same owner to write after reopening', async () => {
    const f = fixture(), store = f.open()
    await store.ingest(f.a, batch(f.a, 'before')); await store.clearAccount(f.a)
    await store.ingest(f.a, batch(f.a, 'after'))
    expect((await store.windows(f.a, ['room'], 10)).map(row => row.id)).toEqual(['after'])
    expect((await snapshot(f.factory, f.a)).retired_accounts).toEqual([])
  })

  it('upgrades formal dev v5 to v6 by adding retirement without changing existing rows', async () => {
    const factory = new IDBFactory(), opening = factory.open('gugu.localSync.v1', 5)
    opening.onupgradeneeded = () => {
      const keys: Record<string, string[]> = { identity: ['accountId', 'id'], chat: ['accountId', 'id'], membership: ['accountId', 'chatId', 'identityId'],
        presence: ['accountId', 'identityId'], outbox: ['accountId', 'id'], view: ['accountId', 'key'], sync_state: ['accountId', 'key'] }
      for (const [name, keyPath] of Object.entries(keys)) {
        const store = opening.result.createObjectStore(name, { keyPath }); store.createIndex('accountId', 'accountId')
        if (name === 'membership') store.createIndex('accountChat', ['accountId', 'chatId'])
      }
      opening.transaction!.objectStore('identity').put({ accountId: 'owner', id: 'peer', value: displayIdentity('peer') })
    }
    await new Promise<void>((resolve, reject) => { opening.onsuccess = () => { opening.result.close(); resolve() }; opening.onerror = () => reject(opening.error) })
    const adapter = await openLocalSyncDb(factory)
    try {
      expect((await adapter.loadAccount('owner')).identity).toEqual([{ accountId: 'owner', id: 'peer', value: identityFromRow(displayIdentity('peer')) }])
      await adapter.retireAccount!('owner')
      await expect(adapter.commit([{ type: 'put', store: 'roster', value: { accountId: 'owner', id: 'late', value: { chat_id: 'late', v: 1, seats: [] } } }])).rejects.toThrow('retired')
    } finally { adapter.close() }
  })

})


it.each(['first', 'last'] as const)('opens a cold group without reading 148 topic histories when the directory arrives %s', async order => {
  const f = fixture()
  const topics = Array.from({ length: 148 }, (_, i) => `topic-${i}`)
  const seed = f.open()
  await seed.ingest(f.a, { writes: [{ type: 'topicList', sourceChatId: 'room', topics, asked: null }] })
  seed.close()
  const scan = vi.fn()
  const read = IDBIndex.prototype.openCursor
  vi.spyOn(IDBIndex.prototype, 'openCursor').mockImplementation(function (this: IDBIndex, ...args) {
    if (f.own(this.objectStore.transaction.db) && this.name === 'chat_sequence') scan()
    return read.apply(this, args)
  })
  const cold = f.open()
  const directory = () => cold.ingest(f.a, { writes: [{ type: 'topicList', sourceChatId: 'room', topics, asked: null }] })
  if (order === 'first') await directory()
  await cold.ingest(f.a, { ...batch(f.a, 'new'), openedFrom: { chatId: 'room', viewV: null } })
  if (order === 'last') await directory()
  expect(scan).toHaveBeenCalledTimes(1)
  expect((await cold.windows(f.a, ['room'], 40)).map(row => row.id)).toEqual(['new'])
})

it('a cold topic reappearing in its directory clears only its departure, not an individual deletion', async () => {
  const f = fixture()
  const seed = f.open()
  await seed.ingest(f.a, { writes: [
    { type: 'topicList', sourceChatId: 'room', topics: ['topic', 'sibling'], asked: null },
    { type: 'delete', chatId: 'topic', id: 'hidden' },
    { type: 'chatAccess', access: { chatId: 'topic', unreadable: true } },
  ] })
  seed.close()
  const cold = f.open()
  expect((await cold.coverage(f.a, 'topic')).departed).toBe(true)
  await cold.ingest(f.a, { writes: [{ type: 'topicList', sourceChatId: 'room', topics: ['topic'], asked: 'topic' }] })
  const verify = f.open()
  expect((await verify.coverage(f.a, 'topic')).departed).toBeFalsy()
  expect(await verify.hiddenIds(f.a, [{ id: 'hidden', chat_id: 'topic' }])).toEqual(['hidden'])
})

it.each(['leave', 'omitted'] as const)('still purges cold child history on %s', async change => {
  const f = fixture()
  const seed = f.open()
  const put = batch(f.a, 'child').writes.find(write => write.type === 'put')!
  await seed.ingest(f.a, { writes: [
    { type: 'topicList', sourceChatId: 'room', topics: ['topic'], asked: null },
    { type: 'put', message: { ...put.message, chat_id: 'topic' } },
  ], ranges: [{ chatId: 'topic', fromSeq: 1, toSeq: 1, ev: 1 }] })
  expect((await seed.windows(f.a, ['topic'], 10)).map(row => row.id)).toEqual(['child'])
  seed.close()
  const cold = f.open()
  await cold.ingest(f.a, batch(f.a, 'new'))
  await cold.ingest(f.a, { writes: [change === 'leave'
    ? { type: 'chatAccess', access: { chatId: 'room', unreadable: true } }
    : { type: 'topicList', sourceChatId: 'room', topics: [], asked: null }] })
  const verify = f.open()
  expect(await verify.windows(f.a, ['topic'], 10)).toEqual([])
  expect(await verify.coverage(f.a, 'topic')).toMatchObject({ ranges: [], departed: true })
})

it('publishes the committed window without rescanning it, but never reuses it after another writer changes the view', async () => {
  const f = fixture()
  const store = f.open()
  await store.ingest(f.a, batch(f.a, 'one'))
  const scan = vi.fn()
  const read = IDBIndex.prototype.openCursor
  vi.spyOn(IDBIndex.prototype, 'openCursor').mockImplementation(function (this: IDBIndex, ...args) {
    if (f.own(this.objectStore.transaction.db) && this.name === 'chat_sequence') scan()
    return read.apply(this, args)
  })
  const first = await store.windows(f.a, ['room'], 40)
  expect(first.map(row => row.id)).toEqual(['one'])
  expect(scan).not.toHaveBeenCalled()
  first[0]!.content = 'edited in a viewport'
  expect((await store.windows(f.a, ['room'], 40))[0]!.content).toBe('private cached message')
  expect((await store.coverage(f.a, 'room')).viewV).toBe(1)

  await f.open().ingest(f.a, { writes: [{ type: 'chatAccess', access: { chatId: 'room', viewV: 2 } }] })
  scan.mockClear()
  expect(await store.windows(f.a, ['room'], 40)).toEqual([])
  expect(scan).toHaveBeenCalled()
  expect(await store.coverage(f.a, 'room')).toEqual({ viewV: 2, ranges: [] })
})

it('keeps the committed rows and their overlays separate from callers and in index order', async () => {
  const f = fixture()
  const store = f.open()
  const row = batch(f.a, 'z').writes.find(write => write.type === 'put')!
  const sender = { id: null, name: 'Original' }
  const accepted = await store.ingest(f.a, { writes: [
    row, { type: 'put', message: { ...row.message, id: 'a' } },
    { type: 'agentSender', chatId: 'room', id: 'z', agent_sender: sender },
  ] })
  sender.name = 'modified input'
  accepted.find(write => write.type === 'put')!.message.content = 'modified output'
  const cold = f.open()
  expect(await store.windows(f.a, ['room'], 1)).toEqual(await cold.windows(f.a, ['room'], 1))
  expect(await store.windows(f.a, ['room'], 2)).toEqual(await cold.windows(f.a, ['room'], 2))
})

it('orders a coverage read after a failed write without carrying its error into another chat', async () => {
  const { a } = fixture()
  initializeMessages(a)
  await ingestMessages(a, batch(a, 'kept'))
  const failed = ingestMessages(a, { writes: [], ranges: [{ chatId: 'other', fromSeq: 0, toSeq: 1, ev: 1 }] })
  const opening = readMessageCoverage(a, 'room')
  await Promise.all([
    expect(failed).rejects.toThrow('Invalid message coverage range'),
    expect(opening).resolves.toMatchObject({ viewV: 1, ranges: [{ fromSeq: 1, toSeq: 1, ev: 1 }] }),
  ])
})

it.each([null, 0])('accepts two windows opening from view %s when both return the same new view', async viewV => {
  const f = fixture()
  const first = f.open(), second = f.open()
  const chatId = 'room'
  if (viewV !== null) await first.ingest(f.a, { writes: [{ type: 'chatAccess', access: { chatId, viewV } }] })
  const before = await first.coverage(f.a, chatId)
  expect(before.viewV).toBe(viewV)
  const opening = { ...batch(f.a, 'same'), openedFrom: { chatId, viewV } }
  await first.ingest(f.a, opening)
  await second.ingest(f.a, opening)
  expect((await f.open().windows(f.a, [chatId], 10)).map(row => row.id)).toEqual(['same'])
  // A matching answer must never reopen a chat since revoked by another window.
  await first.ingest(f.a, { writes: [{ type: 'chatAccess', access: { chatId, unreadable: true } }] })
  await expect(second.ingest(f.a, opening)).rejects.toThrow('Conversation access changed')
  expect(await f.open().windows(f.a, [chatId], 10)).toEqual([])
})

it('a late quote check cannot replace a newer view or erase its messages', async () => {
  const { a, open } = fixture()
  initializeMessages(a)
  await ingestMessages(a, batch(a, 'previous'))
  await ingestMessages(a, { writes: [{ type: 'chatAccess', access: { chatId: 'room', unreadable: true } }] })
  const asked = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const rpc = vi.spyOn(chatDb, 'rpc').mockImplementation((async (name: string) => {
    expect(name).toBe('open_chat')
    asked.resolve()
    await resume.promise
    return { data: { ev: 1, latest_seq: 0, view_v: 1, changed: [], latest: [], reads: [], people: [],
      room: { roster: { v: 1 }, settings: { v: 1 }, tasks: { v: 0 }, announcements: { v: 0 } } }, error: null }
  }) as never)
  const signal = new AbortController().signal
  const checking = confirmRejoinedView(a, 'room', signal)
  await asked.promise
  const other = open()
  const fresh = batch(a, 'newer')
  fresh.writes[0] = { type: 'chatAccess', access: { chatId: 'room', viewV: 2 } }
  await other.ingest(a, fresh)
  resume.resolve()
  await expect(checking).rejects.toThrow('Conversation access changed')
  expect((await other.coverage(a, 'room')).viewV).toBe(2)
  expect((await other.windows(a, ['room'], 10)).map(row => row.id)).toEqual(['newer'])
  await confirmRejoinedView(a, 'room', signal)
  expect(rpc).toHaveBeenCalledTimes(1)
})

it('takes an opening snapshot after an already queued departure, even on an immediate rejoin', async () => {
  const { a } = fixture()
  initializeMessages(a)
  await ingestMessages(a, batch(a, 'previous'))
  const leave = ingestMessages(a, { writes: [{ type: 'chatAccess', access: { chatId: 'room', unreadable: true } }] })
  const opening = readMessageCoverage(a, 'room')
  await leave
  const current = await opening
  expect(current).toEqual({ viewV: 1, departed: true, ranges: [] })
  await ingestMessages(a, { ...batch(a, 'rejoined'), openedFrom: { chatId: 'room', ...current } })
  expect((await readMessageCoverage(a, 'room')).departed).toBeUndefined()
})

it.each(['departure', 'new view'])('rejects an older open after a concurrent %s, but accepts a fresh open', async change => {
  const f = fixture()
  const store = f.open(), other = f.open()
  await store.ingest(f.a, batch(f.a, 'initial'))
  const chatId = 'room'
  const late = { ...batch(f.a, 'late'), openedFrom: { chatId, viewV: 1 } }
  const access = change === 'departure' ? { chatId, unreadable: true as const } : { chatId, viewV: 2 }
  await other.ingest(f.a, { writes: [{ type: 'chatAccess', access }] })
  await expect(store.ingest(f.a, late)).rejects.toThrow('Conversation access changed')
  expect(await f.open().windows(f.a, [chatId], 10)).toEqual([])
  const current = await store.coverage(f.a, chatId)
  expect(!!current.departed).toBe(change === 'departure')
  await store.ingest(f.a, { ...batch(f.a, 'fresh'), openedFrom: { chatId, ...current } })
  expect((await f.open().windows(f.a, [chatId], 10)).map(row => row.id)).toEqual(['fresh'])
})

it('keeps accepted puts and coverage while writing only changed stored messages', async () => {
  const f = fixture()
  const put = batch(f.a, 'reply').writes.find(write => write.type === 'put')!
  if (put.type !== 'put') throw new Error('Missing message fixture')
  const reply = { ...put.message, ev: 1, reply_to_message_id: 'old', reply_to_content: 'earlier', to_user_ids: ['reader'] }
  const first = f.open()
  await first.ingest(f.a, { writes: [{ type: 'put', message: reply }], ranges: [{ chatId: 'room', fromSeq: 1, toSeq: 1, ev: 1 }] })
  const ids: string[] = []
  const original = FakeStore.prototype.put
  vi.spyOn(FakeStore.prototype, 'put').mockImplementation(function (this: InstanceType<typeof FakeStore>, ...args: Parameters<typeof original>) {
    if (f.own(this.transaction.db) && this.name === 'messages') ids.push((args[0] as { id: string }).id)
    return original.apply(this, args)
  })
  const store = f.open()
  const newest = { ...reply, id: 'new', seq: 2, ev: 2 }
  const applied = await store.ingest(f.a, {
    writes: [{ type: 'put', message: reply }, { type: 'put', message: newest }],
    verified: [{ chatId: 'room', fromSeq: 1, toSeq: 1, ev: 2 }],
  })
  expect(ids).toEqual(['new'])
  expect(applied).toMatchObject([
    { type: 'put', message: { id: 'reply', ev: 1, reply_to_content: 'earlier' } },
    { type: 'put', message: { id: 'new', ev: 2 } },
  ])
  expect((await f.open().coverage(f.a, 'room')).ranges).toMatchObject([{ ev: 2 }])

  // A new projection at the same event can still change a quote. An event-only advance must also survive a restart.
  const changed = { ...reply, reply_to_content: 'edited' }
  for (const message of [changed, { ...changed, ev: 3 }, reply, { ...changed, ev: 3, to_user_ids: ['other'] }]) {
    await store.ingest(f.a, { writes: [{ type: 'put', message }] })
  }
  expect(ids).toEqual(['new', 'reply', 'reply', 'reply'])
  expect((await f.open().windows(f.a, ['room'], 10))[0]).toMatchObject({ ev: 3, reply_to_content: 'edited', to_user_ids: ['other'] })
})

it('keeps an equal replay write-free but invalidates a cached reader on a range or reaction change', async () => {
  const f = fixture(), reader = f.open(), writer = f.open()
  const put = batch(f.a, 'held').writes.find(write => write.type === 'put')!
  const message = { ...put.message, ev: 1, reactions: [{ emoji: 'ok', count: 1, my_reaction: false }] }
  const span = { chatId: 'room', fromSeq: 1, toSeq: 1, ev: 1 }
  await reader.ingest(f.a, { writes: [{ type: 'put', message }], ranges: [span] })
  const original = FakeStore.prototype.put
  const tables: string[] = []
  vi.spyOn(FakeStore.prototype, 'put').mockImplementation(function (this: InstanceType<typeof FakeStore>, ...args: Parameters<typeof original>) {
    if (f.own(this.transaction.db)) tables.push(this.name)
    return original.apply(this, args)
  })
  const replay = { ...message, reactions: [{ count: 1, my_reaction: false, emoji: 'ok' }] }
  const writes = [{ type: 'put' as const, message: replay }]
  await writer.ingest(f.a, { writes })
  expect(tables).toEqual([])
  await writer.ingest(f.a, { writes, verified: [{ ...span, ev: 2 }] })
  expect(tables.splice(0).sort()).toEqual(['ranges', 'read_revisions'])
  expect((await reader.coverage(f.a, 'room')).ranges).toMatchObject([{ ev: 2 }])
  await writer.ingest(f.a, { writes: [{ type: 'put', message: { ...replay, reactions: [{ ...replay.reactions[0]!, count: 2 }] } }] })
  expect(tables.sort()).toEqual(['messages', 'read_revisions'])
  expect(await reader.windows(f.a, ['room'], 10)).toMatchObject([{ ev: 1, reactions: [{ count: 2 }] }])
})

it('starts all four cold chat reads before the first cursor answers', async () => {
  const f = fixture()
  const opened: string[] = []
  let firstAnswer: string[] | undefined
  const observe = (name: string, cursor: IDBRequest<IDBCursorWithValue | null>) => {
    opened.push(name)
    cursor.addEventListener('success', () => { firstAnswer ??= [...opened] }, { once: true })
  }
  const indexCursor = IDBIndex.prototype.openCursor
  vi.spyOn(IDBIndex.prototype, 'openCursor').mockImplementation(function (this: IDBIndex, ...args) {
    const cursor = indexCursor.apply(this, args)
    if (f.own(this.objectStore.transaction.db) && this.name === 'chat_sequence') observe(this.objectStore.name, cursor)
    return cursor
  })
  const storeCursor = FakeStore.prototype.openCursor
  vi.spyOn(FakeStore.prototype, 'openCursor').mockImplementation(function (this: InstanceType<typeof FakeStore>, ...args) {
    const cursor = storeCursor.apply(this, args)
    if (f.own(this.transaction.db) && this.name !== 'access') observe(this.name, cursor)
    return cursor
  })
  const cold = f.open()
  await cold.ingest(f.a, batch(f.a, 'first'))
  expect(firstAnswer?.sort()).toEqual(['messages', 'overlays', 'ranges', 'tombstones'])
  await cold.ingest(f.a, batch(f.a, 'second'))
  expect(opened).toHaveLength(4)
})

it('discards a partial cold read on abort and reloads all chat data for the next write', async () => {
  const f = fixture()
  await f.open().ingest(f.a, batch(f.a, 'original'))
  const cold = f.open()
  const before = await snapshot(f.factory, f.a)
  const original = FakeStore.prototype.openCursor
  const fault = vi.spyOn(FakeStore.prototype, 'openCursor').mockImplementation(function (this: InstanceType<typeof FakeStore>, ...args) {
    const cursor = original.apply(this, args)
    if (f.own(this.transaction.db) && this.name === 'overlays') {
      cursor.addEventListener('success', () => this.transaction.abort(), { once: true })
    }
    return cursor
  })
  await expect(cold.ingest(f.a, batch(f.a, 'failed'))).rejects.toThrow('IndexedDB transaction aborted')
  fault.mockRestore()
  expect(await snapshot(f.factory, f.a)).toEqual(before)
  const applied = await cold.ingest(f.a, { writes: [
    { type: 'patch', chatId: 'room', id: 'original', fields: { delivery_status: 'read' } },
  ] })
  expect(applied).toMatchObject([{ type: 'put', message: { id: 'original', delivery_status: 'read' } }])
  expect(await cold.hiddenIds(f.a, [{ chat_id: 'room', id: 'absent' }])).toEqual(['absent'])
})

it('reads bounded sequence pages across a cold durable store, preserving overlays and coverage', async () => {
  const f = fixture()
  const writer = f.open()
  // Start the real schema, then seed more durable history than one read batch without triggering renderer retention.
  await writer.windows(f.a, ['room'], 1)
  const db = await requestResult(f.factory.open('gugu.messages.v1'))
  const tx = db.transaction(['messages', 'ranges', 'overlays', 'tombstones'], 'readwrite')
  const done = transactionDone(tx)
  const operation = batch(f.a, 'template').writes.find(write => write.type === 'put')
  if (operation?.type !== 'put') throw new Error('Missing message fixture')
  for (let seq = 1; seq <= 200; seq++) {
    const id = String(seq).padStart(3, '0')
    const message = { ...operation.message, id, seq, content: 'x'.repeat(3072) }
    tx.objectStore('messages').put({ accountId: f.a, id, chatId: 'room', message })
  }
  tx.objectStore('ranges').put({ accountId: f.a, chatId: 'room', root: '', ranges: [{ fromSeq: 1, toSeq: 200, ev: 7 }] })
  tx.objectStore('overlays').put({ accountId: f.a, chatId: 'room', messageId: '196', agentSender: { name: 'cached name' } })
  tx.objectStore('tombstones').put({ accountId: f.a, chatId: 'room', messageId: 'withdrawn' })
  await done
  db.close()

  const getAll = vi.fn(), ownGetAll = IDBIndex.prototype.getAll
  vi.spyOn(IDBIndex.prototype, 'getAll').mockImplementation(function (this: IDBIndex, ...args: Parameters<typeof ownGetAll>) {
    if (f.own(this.objectStore.transaction.db)) getAll(...args)
    return ownGetAll.apply(this, args)
  })
  const store = f.open()
  const older = await store.page(f.a, { chatId: 'room', beforeSeq: 201, limit: 100 })
  expect(older.rows.map(row => row.seq)).toEqual(Array.from({ length: 100 }, (_, i) => i + 101))
  expect(older).toMatchObject({ covered: true, ev: 7 })
  expect(older.rows.find(row => row.id === '196')?.agent_sender?.name).toBe('cached name')
  const newer = await store.page(f.a, { chatId: 'room', afterSeq: 20, beforeSeq: 121, limit: 100 })
  expect(newer.rows.map(row => row.seq)).toEqual(Array.from({ length: 100 }, (_, i) => i + 21))
  expect(newer).toMatchObject({ covered: true, ev: 7 })
  expect(await store.hiddenIds(f.a, [{ chat_id: 'room', id: 'withdrawn' }])).toEqual(['withdrawn'])
  expect(getAll).not.toHaveBeenCalled()
})

it('leaves v4 unchanged after a blocked upgrade until the application explicitly retries', async () => {
  const f = fixture()
  const opening = f.factory.open('gugu.messages.v1', 4)
  opening.onupgradeneeded = () => {
    const db = opening.result
    db.createObjectStore('messages', { keyPath: ['accountId', 'id'] }).createIndex('chat', ['accountId', 'chatId'])
    db.createObjectStore('ranges', { keyPath: ['accountId', 'chatId', 'root'] })
    db.createObjectStore('tombstones', { keyPath: ['accountId', 'chatId', 'messageId'] })
    db.createObjectStore('overlays', { keyPath: ['accountId', 'chatId', 'messageId'] })
    db.createObjectStore('access', { keyPath: ['accountId', 'chatId'] })
    db.createObjectStore('retired_accounts', { keyPath: 'accountId' })
    const operation = batch(f.a, 'kept-before-upgrade').writes.find(write => write.type === 'put')
    if (operation?.type !== 'put') throw new Error('Missing message fixture')
    opening.transaction!.objectStore('messages').put({
      accountId: f.a, id: operation.message.id, chatId: 'room', message: operation.message,
    })
  }
  const old = await requestResult(opening)
  const notified = new Promise<void>(resolve => { old.onversionchange = () => resolve() })
  const store = f.open()
  try {
    await expect(store.page(f.a, { chatId: 'room', beforeSeq: 2, limit: 1 })).rejects.toThrow('blocked by another open tab')
    await notified
    expect(old.version).toBe(4)
  } finally { old.close() }
  // This native v4 open queues behind the abandoned upgrade, not behind a second application request.
  // If the abandoned request changed the physical version, the old client now gets VersionError.
  const stillV4 = await requestResult(f.factory.open('gugu.messages.v1', 4))
  try {
    expect(stillV4.version).toBe(4)
    const tx = stillV4.transaction('messages', 'readonly')
    const done = transactionDone(tx)
    const messages = tx.objectStore('messages')
    expect([...messages.indexNames]).toEqual(['chat'])
    expect(await requestResult(messages.get([f.a, 'kept-before-upgrade']))).toMatchObject({
      message: { content: 'private cached message', seq: 1 },
    })
    await done
  } finally { stillV4.close() }

  // Only this intentional app retry should perform and commit the upgrade; at v6 it clears the cached rows
  // (messageCacheWakes.test.ts), so the row kept at v4 goes only now.
  expect((await store.page(f.a, { chatId: 'room', beforeSeq: 2, limit: 1 })).rows).toEqual([])
  const upgraded = await requestResult(f.factory.open('gugu.messages.v1'))
  try { expect(upgraded.version).toBe(6) } finally { upgraded.close() }
})

it('rebuilds cold writer state when another writer commits between hydration and write', async () => {
  const f = fixture()
  const writer = f.open()
  await writer.ingest(f.a, batch(f.a, 'contended'))
  const db = await requestResult(f.factory.open('gugu.messages.v1'))
  const seed = batch(f.a, 'contended').writes.find(write => write.type === 'put')
  if (seed?.type !== 'put') throw new Error('Missing message fixture')
  const original = IDBIndex.prototype.openCursor
  let intervened: Promise<void> | undefined
  vi.spyOn(IDBIndex.prototype, 'openCursor').mockImplementation(function (this: IDBIndex, ...args) {
    const cursor = original.apply(this, args)
    if (f.own(this.objectStore.transaction.db) && this.name === 'chat_sequence' && !intervened) cursor.addEventListener('success', () => {
      if (intervened || !cursor.result) return
      const tx = db.transaction(['messages', 'read_revisions'], 'readwrite')
      intervened = transactionDone(tx)
      tx.objectStore('messages').put({
        accountId: f.a, id: 'contended', chatId: 'room', message: { ...seed.message, content: 'the newer body' },
      })
      tx.objectStore('read_revisions').put('intervening-commit', f.a)
    }, { once: true })
    return cursor
  })
  try {
    const cold = f.open()
    const applied = await cold.ingest(f.a, { writes: [
      { type: 'patch', chatId: 'room', id: 'contended', fields: { delivery_status: 'read' } },
    ] })
    expect(intervened).toBeDefined()
    await intervened
    expect(applied).toMatchObject([{ type: 'put', message: { content: 'the newer body', delivery_status: 'read' } }])
  } finally { db.close() }
})

it('checks retirement and revision once for cached windows and coverage, twice for disk reads', async () => {
  const f = fixture(), writer = f.open(), cold = f.open()
  await writer.ingest(f.a, batch(f.a, 'sent'))
  const reads: string[] = []
  const get = FakeStore.prototype.get
  vi.spyOn(FakeStore.prototype, 'get').mockImplementation(function (this: InstanceType<typeof FakeStore>, ...args) {
    if (f.own(this.transaction.db) && this.transaction.mode === 'readonly' && args[0] === f.a) reads.push(this.name)
    return get.apply(this, args)
  })
  const guards = ['read_revisions', 'retired_accounts']
  expect(await cold.windows(f.a, ['room'], 10)).toMatchObject([{ id: 'sent' }])
  expect(reads.splice(0)).toEqual([...guards, ...guards])
  expect(await writer.windows(f.a, ['room'], 10)).toMatchObject([{ id: 'sent' }])
  expect(reads.splice(0)).toEqual(guards)
  const coverage = await cold.coverage(f.a, 'room')
  expect(reads.splice(0)).toEqual([...guards, ...guards])
  expect(await writer.coverage(f.a, 'room')).toEqual(coverage)
  expect(reads).toEqual(guards)
})

it('rejects stale warm windows after a separate writer deletes, clears or retires an account', async () => {
  const f = fixture(), writer = f.open(), other = f.open()
  await writer.ingest(f.a, batch(f.a, 'remove'))
  await writer.ingest(f.b, batch(f.b, 'separate'))
  await other.ingest(f.a, { writes: [{ type: 'delete', chatId: 'room', id: 'remove' }] })
  expect(await writer.windows(f.a, ['room'], 10)).toEqual([])
  await writer.ingest(f.a, batch(f.a, 'before-clear'))
  await other.clearAccount(f.a)
  expect(await writer.windows(f.a, ['room'], 10)).toEqual([])
  await writer.ingest(f.a, batch(f.a, 'before-retirement'))
  await other.retireAccount(f.a)
  await expect(writer.windows(f.a, ['room'], 10)).rejects.toThrow('im_account_retired')
  expect(await writer.windows(f.b, ['room'], 10)).toMatchObject([{ id: 'separate' }])
})

it('does not expose the tentative window of an aborted write', async () => {
  const f = fixture(), store = f.open()
  await store.ingest(f.a, batch(f.a, 'committed'))
  const put = FakeStore.prototype.put
  let during: ReturnType<typeof store.windows> | undefined
  vi.spyOn(FakeStore.prototype, 'put').mockImplementation(function (this: InstanceType<typeof FakeStore>, ...args) {
    if (f.own(this.transaction.db) && this.name === 'messages' && !during) {
      during = store.windows(f.a, ['room'], 10)
      throw new Error('abort after updating the in-memory window')
    }
    return put.apply(this, args)
  })
  await expect(store.ingest(f.a, batch(f.a, 'tentative'))).rejects.toThrow('abort after updating')
  expect(await during).toMatchObject([{ id: 'committed' }])
  expect(await store.windows(f.a, ['room'], 10)).toMatchObject([{ id: 'committed' }])
})

it('discards a detached window if a delete is ahead of its revision check', async () => {
  const f = fixture(), store = f.open(), id = crypto.randomUUID()
  await store.ingest(f.a, batch(f.a, id))
  const db = await requestResult(f.factory.open('gugu.messages.v1'))
  const clone = globalThis.structuredClone
  let intervened: Promise<void> | undefined
  vi.spyOn(globalThis, 'structuredClone').mockImplementation((value, options) => {
    const copy = clone(value, options)
    if (!intervened && Array.isArray(copy) && copy[0]?.id === id) {
      const tx = db.transaction(['messages', 'read_revisions'], 'readwrite')
      intervened = transactionDone(tx)
      tx.objectStore('messages').delete([f.a, id])
      tx.objectStore('read_revisions').put('deleted-after-copy', f.a)
    }
    return copy
  })
  try {
    expect(await store.windows(f.a, ['room'], 10)).toEqual([])
    expect(intervened).toBeDefined()
    await intervened
  } finally { db.close() }
})
