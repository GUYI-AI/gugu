import { requireMessagePageLimit as requireReadLimit } from '../../session/shared/core/im-message-page-limit';
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { ImMessageBatch, ImMessagePage, ImMessagePageResult, ImMessageWrite, MessageStore } from '../../session/shared/core/im-messages'
import { chatsOfBatch, messageStoreOperations, requireId, type AgentSender, type ChatAccessRow, type MessageStoreAdapter, type SeqRange } from '../../session/shared/core/im-message-store'
import { createIndexedDbHandle, requestResult, transactionDone } from '../indexedDbHandle'
import { MAX_WINDOW } from '../../store/chatMessageWindow'

// @@@client-state-model - the phone's adapter of the one message storage contract (session/shared/core/im-message-store).
// The contract runs synchronously over this account's rows held in memory; each batch then commits to IndexedDB in one
// transaction before the call returns. A chat's rows are read from IndexedDB the first time anything touches that chat,
// so opening the account costs the same whether it has ten conversations or a thousand.

function requireActiveAccount(retired: unknown) {
  if (retired) throw Object.assign(new Error('im_account_retired'), { code: 'im_account_retired' })
}

// A refresh can project the same replies again. Compare the complete merged record, including the event number
// and nested file and quote fields. The UI's message equality only covers what it draws.
function sameStoredValue(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth > 16) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
  } else if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key)
    && sameStoredValue(Reflect.get(a, key), Reflect.get(b, key), depth + 1))
}

const DB_NAME = 'gugu.messages.v1'
const STORES = ['messages', 'ranges', 'tombstones', 'access', 'overlays'] as const
const RETIRED_ACCOUNTS = 'retired_accounts'
const READ_REVISIONS = 'read_revisions'
const CHAT_SEQUENCE = 'chat_sequence'
type StoreName = (typeof STORES)[number]
type MessageRecord = { accountId: string; id: string; chatId: string; message: MessageItem }
type RangeRecord = { accountId: string; chatId: string; root: string; ranges: SeqRange[] }
type TombstoneRecord = { accountId: string; chatId: string; messageId: string }
type OverlayRecord = { accountId: string; chatId: string; messageId: string; agentSender: AgentSender }
type AccessRecord = ChatAccessRow & { accountId: string }
type Operation = { store: StoreName; put: object } | { store: StoreName; delete: IDBValidKey | IDBKeyRange }

const accountRange = (accountId: string) => IDBKeyRange.bound([accountId], [accountId, []])
const chatRange = (accountId: string, chatId: string) => IDBKeyRange.bound([accountId, chatId], [accountId, chatId, []])

function openDatabase(indexedDb: IDBFactory): Promise<IDBDatabase> {
  const opening = indexedDb.open(DB_NAME, 6)
  let blocked = false
  opening.onupgradeneeded = (event) => {
    // Rejecting on blocked does not cancel the native request. Roll back a late upgrade before touching the schema.
    if (blocked) {
      opening.transaction!.abort()
      return
    }
    const db = opening.result
    if (event.oldVersion < 1) {
      db.createObjectStore('messages', { keyPath: ['accountId', 'id'] }).createIndex('chat', ['accountId', 'chatId'])
      db.createObjectStore('ranges', { keyPath: ['accountId', 'chatId', 'root'] })
      db.createObjectStore('tombstones', { keyPath: ['accountId', 'chatId', 'messageId'] })
      db.createObjectStore('access', { keyPath: ['accountId', 'chatId'] })
    }
    if (event.oldVersion < 2) db.createObjectStore(RETIRED_ACCOUNTS, { keyPath: 'accountId' })
    if (event.oldVersion < 3) {
      // The desktop's session migration 0062, the same step: coverage stored before event numbers is as of none
      // (im-message-store @@@range-ev), and my agents' names move to their own overlay (@@@mine-overlay).
      if (event.oldVersion >= 1) opening.transaction!.objectStore('ranges').clear()
      db.createObjectStore('overlays', { keyPath: ['accountId', 'chatId', 'messageId'] })
    }
    // The desktop's session migration 0068, the same step: the store no longer replays the account log, so the
    // cursor it kept goes; every stored row, range and access fact stays.
    if (event.oldVersion >= 1 && event.oldVersion < 4) db.deleteObjectStore('accounts')
    if (event.oldVersion < 5) {
      // Index the sequence already present in durable rows; no application-side copy or rewrite of history.
      opening.transaction!.objectStore('messages').createIndex(CHAT_SEQUENCE, ['accountId', 'chatId', 'message.seq', 'id'])
      db.createObjectStore(READ_REVISIONS)
    }
    // The desktop's session migration 0072, the same step: rows stored before a message carried its wakes have none and
    // nothing sends them again, so the message cache goes once; tombstones, access, overlays and each account's read
    // revision stay (a revision names a generation of writes, not rows; the clear needs no new one: no connection that
    // read rows before it is open now, an older one is closed on the version change).
    if (event.oldVersion >= 1 && event.oldVersion < 6) for (const store of ['messages', 'ranges'] as const) opening.transaction!.objectStore(store).clear()
  }
  return new Promise((resolve, reject) => {
    opening.onblocked = () => {
      blocked = true
      reject(new Error('Local message store upgrade is blocked by another open tab'))
    }
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => {
      const db = opening.result
      if (blocked) { db.close(); return }
      db.onversionchange = () => db.close()
      resolve(db)
    }
  })
}

/** One account's rows in memory. `loaded` chats hold every stored row, range and tombstone of that chat. */
class AccountRows {
  readonly loaded = new Set<string>()
  readonly messages = new Map<string, MessageRecord>()
  readonly byChat = new Map<string, Set<string>>()
  readonly ranges = new Map<string, SeqRange[]>()
  readonly tombstones = new Map<string, Set<string>>()
  readonly overlays = new Map<string, OverlayRecord>()
  readonly access = new Map<string, ChatAccessRow>()
  readonly children = new Map<string, Set<string>>()
  operations: Operation[] = []
  revision: string | undefined

  constructor(readonly accountId: string) {}

  link(row: ChatAccessRow, previous?: ChatAccessRow) {
    if (previous?.sourceChatId) this.children.get(previous.sourceChatId)?.delete(previous.chatId)
    if (row.sourceChatId) {
      const set = this.children.get(row.sourceChatId) ?? new Set<string>()
      set.add(row.chatId)
      this.children.set(row.sourceChatId, set)
    }
  }

  fill(chatId: string, messages: MessageRecord[], ranges: RangeRecord[], tombstones: TombstoneRecord[], overlays: OverlayRecord[]) {
    if (this.loaded.has(chatId)) return
    this.loaded.add(chatId)
    const ids = new Set<string>()
    for (const record of messages) { this.messages.set(record.id, record); ids.add(record.id) }
    this.byChat.set(chatId, ids)
    for (const record of ranges) this.ranges.set(`${chatId}\u0000${record.root}`, record.ranges)
    this.tombstones.set(chatId, new Set(tombstones.map(record => record.messageId)))
    for (const record of overlays) this.overlays.set(record.messageId, record)
  }

  private chat(chatId: string): Set<string> {
    // The batch preloads every chat it touches; anything else is a contract violation, not an empty chat.
    if (!this.loaded.has(chatId)) throw new Error('Local message chat was used before it was read')
    return this.byChat.get(chatId)!
  }

  adapter(): MessageStoreAdapter {
    const accountId = this.accountId
    const stream = (chatId: string, root: string | null) => [...this.chat(chatId)].map(id => this.messages.get(id)!.message)
      .filter(message => root ? message.thread_root_id === root || message.id === root : !message.thread_root_id)
    const record = (op: Operation) => { this.operations.push(op) }
    return {
      transaction: body => body(),
      row: id => {
        const found = this.messages.get(id)
        return found && { message: found.message }
      },
      putRow: (message) => {
        const ids = this.chat(message.chat_id)
        const previous = this.messages.get(message.id)
        if (previous && previous.chatId !== message.chat_id) this.byChat.get(previous.chatId)?.delete(message.id)
        const value: MessageRecord = { accountId, id: message.id, chatId: message.chat_id, message }
        this.messages.set(message.id, value)
        ids.add(message.id)
        if (!previous || !sameStoredValue(previous.message, message)) record({ store: 'messages', put: value })
        return message
      },
      deleteRows: (chatId, ids) => {
        const rows = this.chat(chatId)
        for (const id of ids ?? [...rows]) {
          if (!rows.delete(id)) continue
          this.messages.delete(id)
          record({ store: 'messages', delete: [accountId, id] })
        }
      },
      overlays: ids => new Map(ids.flatMap(id => { const found = this.overlays.get(id); return found ? [[id, found.agentSender] as const] : [] })),
      putOverlay: (chatId, messageId, agentSender) => {
        this.chat(chatId)
        const value: OverlayRecord = { accountId, chatId, messageId, agentSender }
        this.overlays.set(messageId, value)
        record({ store: 'overlays', put: value })
      },
      deleteOverlays: (chatId, ids) => {
        this.chat(chatId)
        const doomed = ids ?? [...this.overlays.values()].filter(found => found.chatId === chatId).map(found => found.messageId)
        for (const id of doomed) {
          if (this.overlays.get(id)?.chatId !== chatId) continue
          this.overlays.delete(id)
          record({ store: 'overlays', delete: [accountId, chatId, id] })
        }
      },
      stream: (chatId, root, after, before, limit, newer) => stream(chatId, root)
        .filter(message => message.seq > after && message.seq < before)
        .sort((a, b) => newer ? a.seq - b.seq : b.seq - a.seq).slice(0, limit),
      latest: (chatIds, limit) => [...chatIds].sort().flatMap(chatId => stream(chatId, null)
        .sort(sequenceOrder).slice(-limit)),
      rows: ids => ids.flatMap(id => this.messages.get(id)?.message ?? []),
      createdAt: chatId => [...this.chat(chatId)].map(id => ({ id, createdAt: this.messages.get(id)!.message.created_at })),
      ranges: (chatId, root) => { this.chat(chatId); return this.ranges.get(`${chatId}\u0000${root}`) ?? [] },
      rangeRoots: chatId => {
        this.chat(chatId)
        return [...this.ranges.keys()].filter(key => key.startsWith(`${chatId}\u0000`)).map(key => key.slice(chatId.length + 1))
      },
      setRanges: (chatId, root, ranges) => {
        this.chat(chatId)
        this.ranges.set(`${chatId}\u0000${root}`, [...ranges])
        record({ store: 'ranges', put: { accountId, chatId, root, ranges: [...ranges] } satisfies RangeRecord })
      },
      dropRanges: chatId => {
        this.chat(chatId)
        for (const key of [...this.ranges.keys()]) if (key.startsWith(`${chatId}\u0000`)) {
          this.ranges.delete(key)
          record({ store: 'ranges', delete: [accountId, chatId, key.slice(chatId.length + 1)] })
        }
      },
      tombstoned: (chatId, messageId) => {
        this.chat(chatId)
        const set = this.tombstones.get(chatId)!
        return set.has('') || set.has(messageId)
      },
      tombstone: (chatId, messageId) => {
        this.chat(chatId)
        this.tombstones.get(chatId)!.add(messageId)
        record({ store: 'tombstones', put: { accountId, chatId, messageId } satisfies TombstoneRecord })
      },
      clearDeparture: chatId => {
        // A listed topic may still be cold. Clear the one departure key in
        // this transaction without loading its messages or individual tombstones.
        if (!this.loaded.has(chatId) || this.tombstones.get(chatId)!.delete('')) {
          record({ store: 'tombstones', delete: [accountId, chatId, ''] })
        }
      },
      access: chatId => this.access.get(chatId),
      putAccess: row => {
        const old = this.access.get(row.chatId)
        if (old && old.sourceChatId === row.sourceChatId && old.viewV === row.viewV) return
        this.link(row, old)
        this.access.set(row.chatId, row)
        record({ store: 'access', put: { ...row, accountId } satisfies AccessRecord })
      },
      accessChildren: sourceChatId => [...this.children.get(sourceChatId) ?? []].flatMap(id => this.access.get(id) ?? []),
      clear: () => {
        // The wrapper drops this account's memory after the commit; the next use reads the emptied disk.
        for (const store of STORES) record({ store, delete: accountRange(accountId) })
      },
    }
  }
}

function openAccountRows(handle: ReturnType<typeof createIndexedDbHandle>, accounts: Map<string, Promise<AccountRows>>,
  accountId: string): Promise<AccountRows> {
  requireId(accountId)
  const cached = accounts.get(accountId)
  if (cached) return cached
  const opened = (async () => {
    const db = await handle.get()
    const rows = new AccountRows(accountId)
    rows.revision = await getOne<string>(db, READ_REVISIONS, accountId)
    await readPages<AccessRecord>(db, 'access', null, accountRange(accountId), 'next', ({ accountId: _owner, ...row }) => {
      rows.access.set(row.chatId, row)
      rows.link(row)
      return true
    })
    return rows
  })()
  accounts.set(accountId, opened)
  opened.catch(() => { if (accounts.get(accountId) === opened) accounts.delete(accountId) })
  return opened
}

// Match the IndexedDB chat_sequence index even for rows inserted out of id order at the same sequence.
const sequenceOrder = (a: MessageItem, b: MessageItem) => a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const READ_ROWS = 64
const READ_BYTES = 128 * 1024
const byteEncoder = new TextEncoder()

// Stop before asking IndexedDB for another value at the budget. Values from older clients have no size metadata,
// so the final value may cross the logical JSON-byte threshold. Never discard such a value or the cursor that read it.
async function readPages<T>(db: IDBDatabase, storeName: StoreName, indexName: string | null, range: IDBKeyRange,
  direction: 'next' | 'prev', take: (row: T) => boolean): Promise<void> {
  let continuation: IDBValidKey | undefined
  for (;;) {
    const tx = db.transaction(storeName, 'readonly')
    const done = transactionDone(tx)
    const store = tx.objectStore(storeName)
    const source = indexName ? store.index(indexName) : store
    const query = continuation === undefined ? range : direction === 'next'
      ? IDBKeyRange.bound(continuation, range.upper, true, range.upperOpen)
      : IDBKeyRange.bound(range.lower, continuation, range.lowerOpen, true)
    const request = source.openCursor(query, direction)
    let rows = 0
    let bytes = 0
    let more = false
    let failure: unknown
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      try {
        const row = cursor.value as T
        if (!take(row)) return
        rows += 1
        bytes += byteEncoder.encode(JSON.stringify(row)).byteLength
        if (rows >= READ_ROWS || bytes >= READ_BYTES) {
          continuation = cursor.key
          // A cursor exactly on the closed high/low edge has nowhere left to continue.
          more = JSON.stringify(direction === 'next' ? range.upper : range.lower) !== JSON.stringify(cursor.key)
          return
        }
        cursor.continue()
      } catch (error) { failure = error; tx.abort() }
    }
    await done.catch(error => { throw failure ?? error })
    if (!more) return
  }
}

async function getOne<T>(db: IDBDatabase, storeName: StoreName | typeof RETIRED_ACCOUNTS | typeof READ_REVISIONS,
  key: IDBValidKey): Promise<T | undefined> {
  const tx = db.transaction(storeName, 'readonly')
  const done = transactionDone(tx)
  const [row] = await Promise.all([requestResult(tx.objectStore(storeName).get(key)) as Promise<T | undefined>, done])
  return row
}

async function readKeys<T>(db: IDBDatabase, storeName: StoreName, keys: readonly IDBValidKey[]): Promise<T[]> {
  const results: T[] = []
  let offset = 0
  while (offset < keys.length) {
    const tx = db.transaction(storeName, 'readonly')
    const done = transactionDone(tx)
    const store = tx.objectStore(storeName)
    let reads = 0
    let bytes = 0
    let failure: unknown
    const next = (): void => {
      const request = store.get(keys[offset++]!)
      request.onsuccess = () => {
        try {
          reads++
          const row = request.result as T | undefined
          if (row !== undefined) {
            bytes += byteEncoder.encode(JSON.stringify(row)).byteLength
            results.push(row)
          }
          if (offset < keys.length && reads < READ_ROWS && bytes < READ_BYTES) next()
        } catch (error) { failure = error; tx.abort() }
      }
    }
    next()
    await done.catch(error => { throw failure ?? error })
  }
  return results
}

/** Writes apply the existing synchronous merge contract; hydrate only the touched chats, in short transactions. */
async function loadAccountMessages(handle: ReturnType<typeof createIndexedDbHandle>, loads: Map<string, Promise<void>>,
  rows: AccountRows, chatIds: Iterable<string>): Promise<void> {
  for (const chatId of new Set(chatIds)) {
    if (rows.loaded.has(chatId)) continue
    const key = JSON.stringify([rows.accountId, chatId])
    let reading = loads.get(key)
    if (!reading) {
      reading = (async () => {
        const db = await handle.get()
        const range = chatRange(rows.accountId, chatId)
        const messages: MessageRecord[] = []
        const ranges: RangeRecord[] = []
        const tombstones: TombstoneRecord[] = []
        const overlays: OverlayRecord[] = []
        // The four scans are independent. Keep each page bounded and publish only the complete chat.
        await Promise.all([
          // The sequence index, unlike the chat index, has unique keys to resume from.
          readPages<MessageRecord>(db, 'messages', CHAT_SEQUENCE, range, 'next', row => { messages.push(row); return true }),
          readPages<RangeRecord>(db, 'ranges', null, range, 'next', row => { ranges.push(row); return true }),
          readPages<TombstoneRecord>(db, 'tombstones', null, range, 'next', row => { tombstones.push(row); return true }),
          readPages<OverlayRecord>(db, 'overlays', null, range, 'next', row => { overlays.push(row); return true }),
        ])
        // Preserve the old primary-key tie order in the synchronous adapter.
        messages.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        rows.fill(chatId, messages, ranges, tombstones, overlays)
      })().finally(() => { loads.delete(key) })
      loads.set(key, reading)
    }
    await reading
  }
}

/** Only the trusted-deleted finalizer retires an owner; ordinary logout just clears. */
async function retireStoredAccount(handle: ReturnType<typeof createIndexedDbHandle>, accounts: Map<string, Promise<AccountRows>>,
  accountId: string): Promise<void> {
  requireId(accountId)
  const db = await handle.get()
  const transaction = db.transaction([...STORES, RETIRED_ACCOUNTS, READ_REVISIONS], 'readwrite')
  const done = transactionDone(transaction)
  try {
    transaction.objectStore(RETIRED_ACCOUNTS).put({ accountId, protocolVersion: 2 })
    transaction.objectStore(READ_REVISIONS).put(crypto.randomUUID(), accountId)
    for (const name of STORES) transaction.objectStore(name).delete(accountRange(accountId))
  } catch (error) { transaction.abort(); await done.catch(() => undefined); throw error }
  await done
  accounts.delete(accountId)
}

export function createLocalMessageStore({ indexedDb = globalThis.indexedDB }: { indexedDb?: IDBFactory } = {}): MessageStore & { retireAccount(accountId: string): Promise<void>; close(): void } {
  const handle = createIndexedDbHandle(() => openDatabase(indexedDb))
  const accounts = new Map<string, Promise<AccountRows>>()
  const loads = new Map<string, Promise<void>>()

  const writes = new Map<string, Promise<unknown>>()
  const staleHydration = new Error('Local message rows changed before write')
  const account = (accountId: string) => openAccountRows(handle, accounts, accountId)

  /** Runs the contract in memory, then commits its writes in one IndexedDB transaction. */
  async function commit<T>(accountId: string, chatIds: (rows: AccountRows) => Iterable<string>, body: (rows: AccountRows) => T,
    allowRetired: boolean): Promise<T> {
    const rows = await account(accountId)
    try {
      await loadAccountMessages(handle, loads, rows, chatIds(rows))
      rows.operations = []
      const db = await handle.get()
      // The final write locks the retirement and generation records with the durable rows. If anything changed
      // between bounded hydration transactions, discard all assembled state and rehydrate before attempting again.
      const transaction = db.transaction([...STORES, RETIRED_ACCOUNTS, READ_REVISIONS], 'readwrite')
      const done = transactionDone(transaction)
      let result!: T
      let failure: unknown
      let nextRevision = rows.revision
      const check = transaction.objectStore(RETIRED_ACCOUNTS).get(accountId)
      const revisions = transaction.objectStore(READ_REVISIONS)
      const version = revisions.get(accountId)
      version.onsuccess = () => {
        try {
          if (!allowRetired) requireActiveAccount(check.result)
          if (version.result !== rows.revision) throw staleHydration
          result = body(rows)
          if (rows.operations.length) {
            nextRevision = crypto.randomUUID()
            revisions.put(nextRevision, accountId)
          }
          for (const operation of rows.operations) {
            const store = transaction.objectStore(operation.store)
            if ('put' in operation) store.put(operation.put)
            else store.delete(operation.delete)
          }
          rows.operations = []
        } catch (error) { failure = error; transaction.abort() }
      }
      await done.catch(error => { throw failure ?? error })
      rows.revision = nextRevision
      return result
    } catch (error) {
      // Memory may hold half of a batch, or a batch IndexedDB refused: it is a cache of disk, so read disk again.
      accounts.delete(accountId)
      throw error
    }
  }

  /** After what this instance has queued for the account, and before what it queues next. */
  function queued<T>(accountId: string, task: () => Promise<T>): Promise<T> {
    const previous = writes.get(accountId)
    const pending = (async () => {
      await previous?.catch(() => undefined)
      return task()
    })()
    writes.set(accountId, pending)
    return pending.finally(() => { if (writes.get(accountId) === pending) writes.delete(accountId) })
  }

  function run<T>(accountId: string, chatIds: (rows: AccountRows) => Iterable<string>, body: (rows: AccountRows) => T,
    allowRetired = false): Promise<T> {
    // Serialize writes from this instance; cross-window writers are fenced at the final transaction above.
    return queued(accountId, async () => {
      for (let retry = 0; ; retry++) {
        try { return await commit(accountId, chatIds, body, allowRetired) }
        catch (error) { if (error !== staleHydration || retry >= 2) throw error }
      }
    })
  }

  // The phone keeps what a chat window can show; older history is read from the server again (the desktop keeps it all).
  const operations = (rows: AccountRows) => messageStoreOperations(rows.adapter(), MAX_WINDOW)

  async function activeRevision(db: IDBDatabase, accountId: string): Promise<string | undefined> {
    const tx = db.transaction([READ_REVISIONS, RETIRED_ACCOUNTS], 'readonly')
    const [revision, retired] = await Promise.all([
      requestResult(tx.objectStore(READ_REVISIONS).get(accountId) as IDBRequest<string | undefined>),
      requestResult(tx.objectStore(RETIRED_ACCOUNTS).get(accountId)),
      transactionDone(tx),
    ])
    requireActiveAccount(retired)
    return revision
  }

  // Pages consist of multiple short transactions. Retry if any writer (including a writer in another window)
  // committed while it was assembled; coverage and overlays must not come from a different generation than rows.
  async function stableRead<T>(accountId: string, read: (db: IDBDatabase, held?: AccountRows) => Promise<T>): Promise<T> {
    requireId(accountId)
    const db = await handle.get()
    const attempt = async (): Promise<{ result: T } | null> => {
      const before = await activeRevision(db, accountId)
      // The writer already has the chat it just committed. A pending transaction can have changed its rows
      // before it commits, or an abort can have discarded them. Only use the settled, matching generation.
      const cached = accounts.get(accountId)
      const rows = cached && !writes.has(accountId) ? await cached : undefined
      const held = rows && rows.revision === before && accounts.get(accountId) === cached && !writes.has(accountId)
        ? rows : undefined
      const result = await read(db, held)
      if (before !== await activeRevision(db, accountId)) return null
      return { result }
    }
    // A burst of this window's own writes (a conversation opening as its messages arrive) can commit during every try,
    // so after the first the read takes its turn in the write queue. Another window's writes still make it retry.
    const stable = await attempt() ?? await queued(accountId, attempt) ?? await queued(accountId, attempt)
    if (stable) return stable.result
    throw new Error('Local message page changed during read')
  }

  async function streamRows(db: IDBDatabase, accountId: string, chatId: string, root: string | null,
    after: number, before: number, limit: number, newer: boolean): Promise<MessageItem[]> {
    requireId(chatId)
    if (after >= before) return []
    const key = [accountId, chatId]
    const rows: MessageItem[] = []
    await readPages<MessageRecord>(db, 'messages', CHAT_SEQUENCE,
      IDBKeyRange.bound([...key, after, []], [...key, before], true, true), newer ? 'next' : 'prev', record => {
        const message = record.message
        // Include the whole boundary sequence: the contract used stable id order for tied sequence numbers.
        if (rows.length >= limit && rows[rows.length - 1]!.seq !== message.seq) return false
        if (root ? message.thread_root_id === root || message.id === root : !message.thread_root_id) rows.push(message)
        return true
      })
    // Reverse traversal reverses the index's id tie-breaker. Restore the original stable primary-key order.
    if (!newer) rows.reverse()
    return rows
  }

  async function pageOperations(db: IDBDatabase, accountId: string, messages: readonly MessageItem[],
    streams: readonly { chatId: string; root: string }[]) {
    const overlays = new Map<string, AgentSender>()
    const ranges = new Map<string, SeqRange[]>()
    for (const overlay of await readKeys<OverlayRecord>(db, 'overlays', messages.map(row => [accountId, row.chat_id, row.id]))) {
      overlays.set(overlay.messageId, overlay.agentSender)
    }
    for (const range of await readKeys<RangeRecord>(db, 'ranges', streams.map(({ chatId, root }) => [accountId, chatId, root]))) {
      ranges.set(JSON.stringify([range.chatId, range.root]), range.ranges)
    }
    return messageStoreOperations({
      ...new AccountRows(accountId).adapter(),
      rows: () => [...messages],
      stream: (_chat, _root, _after, _before, limit, newer) => [...messages]
        .sort((a, b) => newer ? a.seq - b.seq : b.seq - a.seq).slice(0, limit),
      latest: (chatIds, limit) => [...chatIds].sort().flatMap(chatId => messages.filter(row => row.chat_id === chatId)
        .sort(sequenceOrder).slice(-limit)),
      ranges: (chatId, root) => ranges.get(JSON.stringify([chatId, root])) ?? [],
      overlays: ids => new Map(ids.flatMap(id => overlays.has(id) ? [[id, overlays.get(id)!] as const] : [])),
    })
  }

  return {
    ingest: (accountId: string, batch: ImMessageBatch): Promise<ImMessageWrite[]> =>
      // Neither the incoming batch nor the accepted rows may expose a reference into the committed window.
      run(accountId, rows => chatsOfBatch(batch, chatId => [...rows.children.get(chatId) ?? []],
        chatId => rows.access.get(chatId)?.sourceChatId ?? null),
        rows => structuredClone(operations(rows).ingest(structuredClone(batch)))),
    async hiddenIds(accountId, messages) {
      requireId(accountId)
      // Search results can span the entire account. Read just their tombstone keys in one snapshot.
      const db = await handle.get()
      const tx = db.transaction([RETIRED_ACCOUNTS, 'tombstones'], 'readonly')
      const tombstones = tx.objectStore('tombstones')
      const [retired, keys] = await Promise.all([
        requestResult(tx.objectStore(RETIRED_ACCOUNTS).get(accountId)),
        Promise.all(messages.map(row => requestResult(tombstones.getKey([accountId, row.chat_id, row.id])))),
      ])
      requireActiveAccount(retired)
      return messages.filter((_, index) => keys[index] !== undefined).map(row => row.id)
    },
    async windows(accountId: string, chatIds: string[], limit: number): Promise<MessageItem[]> {
      requireReadLimit(limit)
      requireId(accountId)
      if (!chatIds.length) return stableRead(accountId, async () => [])
      const chunks = new Map<string, MessageItem[]>()
      // A window contains independent chat tails; an update in one chat cannot invalidate already-read other tails.
      for (const chatId of new Set(chatIds)) {
        chunks.set(chatId, await stableRead(accountId, async (db, held) => {
          // Detach the returned rows just as IndexedDB does. A viewport must never mutate the writer's copy.
          if (held?.loaded.has(chatId)) return structuredClone(operations(held).windows([chatId], limit))
          const messages = await streamRows(db, accountId, chatId, null, 0, Number.MAX_SAFE_INTEGER + 1, limit, false)
          return (await pageOperations(db, accountId, messages, [{ chatId, root: '' }])).windows([chatId], limit)
        }))
      }
      return [...chatIds].sort().flatMap(chatId => chunks.get(chatId)!)
    },
    page: (accountId: string, page: ImMessagePage): Promise<ImMessagePageResult> =>
      stableRead(accountId, async db => {
        requireReadLimit(page.limit)
        if (page.ids) {
          if (!page.ids.length || page.ids.length > 500) throw new Error('Invalid local message id page')
          page.ids.forEach(requireId)
          const records = await readKeys<MessageRecord>(db, 'messages', page.ids.map(id => [accountId, id]))
          const rows = records.map(record => record.message)
          return (await pageOperations(db, accountId, rows, [])).page(page)
        }
        const after = page.afterSeq ?? 0
        const before = page.beforeSeq ?? Number.MAX_SAFE_INTEGER
        if (!Number.isSafeInteger(before) || before < 1 || !Number.isSafeInteger(after) || after < 0) {
          throw new Error('Invalid persistent message cursor')
        }
        const rows = await streamRows(db, accountId, page.chatId!, page.threadRootId ?? null, after, before, page.limit, page.afterSeq !== undefined)
        return (await pageOperations(db, accountId, rows, [{ chatId: page.chatId!, root: page.threadRootId ?? '' }])).page(page)
      }),
    coverage: (accountId: string, chatId: string) => stableRead(accountId, async (db, held) => {
      if (held?.loaded.has(chatId)) return operations(held).coverage(chatId)
      requireId(chatId)
      const rows = new AccountRows(accountId)
      const ranges: RangeRecord[] = []
      const [access, departure] = await Promise.all([
        getOne<AccessRecord>(db, 'access', [accountId, chatId]),
        getOne<TombstoneRecord>(db, 'tombstones', [accountId, chatId, '']),
        readPages<RangeRecord>(db, 'ranges', null, chatRange(accountId, chatId), 'next', row => { ranges.push(row); return true }),
      ])
      if (access) rows.access.set(chatId, access)
      rows.fill(chatId, [], ranges, departure ? [departure] : [], [])
      return operations(rows).coverage(chatId)
    }),
    async clearAccount(accountId: string) {
      await run(accountId, () => [], rows => operations(rows).clear(), true)
      accounts.delete(accountId)
    },
    retireAccount: (accountId) => retireStoredAccount(handle, accounts, accountId),
    close: () => handle.close(),
  }
}
