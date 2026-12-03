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

const DB_NAME = 'gugu.messages.v1'
const STORES = ['messages', 'ranges', 'tombstones', 'access', 'accounts', 'overlays'] as const
const RETIRED_ACCOUNTS = 'retired_accounts'
type StoreName = (typeof STORES)[number]
type MessageRecord = { accountId: string; id: string; chatId: string; claimed: string | null; message: MessageItem }
type RangeRecord = { accountId: string; chatId: string; root: string; ranges: SeqRange[] }
type TombstoneRecord = { accountId: string; chatId: string; messageId: string }
type OverlayRecord = { accountId: string; chatId: string; messageId: string; agentSender: AgentSender }
type AccessRecord = ChatAccessRow & { accountId: string }
type Operation = { store: StoreName; put: object } | { store: StoreName; delete: IDBValidKey | IDBKeyRange }

const accountRange = (accountId: string) => IDBKeyRange.bound([accountId], [accountId, []])
const chatRange = (accountId: string, chatId: string) => IDBKeyRange.bound([accountId, chatId], [accountId, chatId, []])

function openDatabase(indexedDb: IDBFactory): Promise<IDBDatabase> {
  const opening = indexedDb.open(DB_NAME, 3)
  opening.onupgradeneeded = (event) => {
    const db = opening.result
    if (event.oldVersion < 1) {
      db.createObjectStore('messages', { keyPath: ['accountId', 'id'] }).createIndex('chat', ['accountId', 'chatId'])
      db.createObjectStore('ranges', { keyPath: ['accountId', 'chatId', 'root'] })
      db.createObjectStore('tombstones', { keyPath: ['accountId', 'chatId', 'messageId'] })
      db.createObjectStore('access', { keyPath: ['accountId', 'chatId'] })
      db.createObjectStore('accounts', { keyPath: 'accountId' })
    }
    if (event.oldVersion < 2) db.createObjectStore(RETIRED_ACCOUNTS, { keyPath: 'accountId' })
    if (event.oldVersion < 3) {
      // The desktop's session migration 0062, the same step: coverage stored before event numbers is as of none
      // (im-message-store @@@range-ev), and my agents' names move to their own overlay (@@@mine-overlay).
      if (event.oldVersion >= 1) opening.transaction!.objectStore('ranges').clear()
      db.createObjectStore('overlays', { keyPath: ['accountId', 'chatId', 'messageId'] })
    }
  }
  return requestResult(opening)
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
  through: string | null = null
  operations: Operation[] = []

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
        return found && { message: found.message, claimedRevision: found.claimed }
      },
      putRow: (message, claimed) => {
        const ids = this.chat(message.chat_id)
        const previous = this.messages.get(message.id)
        if (previous && previous.chatId !== message.chat_id) this.byChat.get(previous.chatId)?.delete(message.id)
        const value: MessageRecord = { accountId, id: message.id, chatId: message.chat_id, claimed, message }
        this.messages.set(message.id, value)
        ids.add(message.id)
        record({ store: 'messages', put: value })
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
        .sort((a, b) => a.seq - b.seq).slice(-limit)),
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
        this.chat(chatId)
        if (this.tombstones.get(chatId)!.delete('')) record({ store: 'tombstones', delete: [accountId, chatId, ''] })
      },
      access: chatId => this.access.get(chatId),
      putAccess: row => {
        this.link(row, this.access.get(row.chatId))
        this.access.set(row.chatId, row)
        record({ store: 'access', put: { ...row, accountId } satisfies AccessRecord })
      },
      accessChildren: sourceChatId => [...this.children.get(sourceChatId) ?? []].flatMap(id => this.access.get(id) ?? []),
      throughRevision: () => this.through,
      setThroughRevision: revision => {
        this.through = revision
        record({ store: 'accounts', put: { accountId, through: revision } })
      },
      clear: () => {
        // The wrapper drops this account's memory after the commit; the next use reads the emptied disk.
        for (const store of ['messages', 'ranges', 'tombstones', 'access', 'overlays'] as const) record({ store, delete: accountRange(accountId) })
        record({ store: 'accounts', delete: accountId })
      },
    }
  }
}

function openAccountRows(handle: ReturnType<typeof createIndexedDbHandle>, accounts: Map<string, Promise<AccountRows>>,
  accountId: string): Promise<AccountRows> {
  requireId(accountId)
  let opened = accounts.get(accountId)
  if (!opened) {
    opened = (async () => {
      const db = await handle.get()
      const transaction = db.transaction(['access', 'accounts'], 'readonly')
      const [access, progress] = await Promise.all([
        requestResult(transaction.objectStore('access').getAll(accountRange(accountId))) as Promise<AccessRecord[]>,
        requestResult(transaction.objectStore('accounts').get(accountId)) as Promise<{ through: string } | undefined>,
      ])
      const rows = new AccountRows(accountId)
      for (const { accountId: _owner, ...row } of access) { rows.access.set(row.chatId, row); rows.link(row) }
      rows.through = progress?.through ?? null
      return rows
    })()
    accounts.set(accountId, opened)
    opened.catch(() => { if (accounts.get(accountId) === opened) accounts.delete(accountId) })
  }
  return opened
}

/**
 * Chats not read yet are read in one IndexedDB transaction. One chat reads its own rows; several (opening an account
 * publishes every listed chat) read the account's rows once, so the request count does not grow with the chat count.
 */
async function loadAccountMessages(handle: ReturnType<typeof createIndexedDbHandle>, loads: Map<string, Promise<void>>,
  rows: AccountRows, chatIds: Iterable<string>): Promise<void> {
  const keyOf = (chatId: string) => JSON.stringify([rows.accountId, chatId])
  const missing = [...new Set(chatIds)].filter(chatId => !rows.loaded.has(chatId) && !loads.has(keyOf(chatId)))
  if (missing.length) {
    const reading = (async () => {
      const db = await handle.get()
      const transaction = db.transaction(['messages', 'ranges', 'tombstones', 'overlays'], 'readonly')
      const one = missing.length === 1 ? missing[0] : null
      const range = one ? chatRange(rows.accountId, one) : accountRange(rows.accountId)
      const [messages, ranges, tombstones, overlays] = await Promise.all([
        requestResult(one ? transaction.objectStore('messages').index('chat').getAll([rows.accountId, one])
          : transaction.objectStore('messages').getAll(range)) as Promise<MessageRecord[]>,
        requestResult(transaction.objectStore('ranges').getAll(range)) as Promise<RangeRecord[]>,
        requestResult(transaction.objectStore('tombstones').getAll(range)) as Promise<TombstoneRecord[]>,
        requestResult(transaction.objectStore('overlays').getAll(range)) as Promise<OverlayRecord[]>,
      ])
      const byChat = <T extends { chatId: string }>(records: T[]) => {
        const grouped = new Map<string, T[]>()
        for (const record of records) {
          const list = grouped.get(record.chatId)
          if (list) list.push(record)
          else grouped.set(record.chatId, [record])
        }
        return grouped
      }
      const [m, r, t, o] = [byChat(messages), byChat(ranges), byChat(tombstones), byChat(overlays)]
      for (const chatId of missing) rows.fill(chatId, m.get(chatId) ?? [], r.get(chatId) ?? [], t.get(chatId) ?? [], o.get(chatId) ?? [])
    })().finally(() => { for (const chatId of missing) loads.delete(keyOf(chatId)) })
    for (const chatId of missing) loads.set(keyOf(chatId), reading)
  }
  await Promise.all([...new Set(chatIds)].flatMap(chatId => loads.get(keyOf(chatId)) ?? []))
}

/** Only the trusted-deleted finalizer retires an owner; ordinary logout just clears. */
async function retireStoredAccount(handle: ReturnType<typeof createIndexedDbHandle>, accounts: Map<string, Promise<AccountRows>>,
  accountId: string): Promise<void> {
  requireId(accountId)
  const db = await handle.get()
  const transaction = db.transaction([...STORES, RETIRED_ACCOUNTS], 'readwrite')
  const done = transactionDone(transaction)
  try {
    transaction.objectStore(RETIRED_ACCOUNTS).put({ accountId, protocolVersion: 2 })
    for (const name of STORES) transaction.objectStore(name).delete(name === 'accounts' ? accountId : accountRange(accountId))
  } catch (error) { transaction.abort(); await done.catch(() => undefined); throw error }
  await done
  accounts.delete(accountId)
}

export function createLocalMessageStore({ indexedDb = globalThis.indexedDB }: { indexedDb?: IDBFactory } = {}): MessageStore & { retireAccount(accountId: string): Promise<void>; close(): void } {
  const handle = createIndexedDbHandle(() => openDatabase(indexedDb))
  const accounts = new Map<string, Promise<AccountRows>>()
  const loads = new Map<string, Promise<void>>()

  const account = (accountId: string) => openAccountRows(handle, accounts, accountId)

  /** Runs the contract in memory, then commits its writes in one IndexedDB transaction. Any failure drops the memory copy. */
  async function run<T>(accountId: string, chatIds: (rows: AccountRows) => Iterable<string>, body: (rows: AccountRows) => T,
    write = false, allowRetired = false): Promise<T> {
    const rows = await account(accountId)
    await loadAccountMessages(handle, loads, rows, chatIds(rows))
    rows.operations = []
    try {
      const db = await handle.get()
      // Every writer locks the retirement marker with its rows. A batch ordered
      // before retirement is purged; one ordered after it cannot recreate data.
      const transaction = db.transaction(write ? [...STORES, RETIRED_ACCOUNTS] : [RETIRED_ACCOUNTS], write ? 'readwrite' : 'readonly')
      const done = transactionDone(transaction)
      let result!: T
      let failure: unknown
      const check = transaction.objectStore(RETIRED_ACCOUNTS).get(accountId)
      check.onsuccess = () => {
        try {
          if (!allowRetired) requireActiveAccount(check.result)
          result = body(rows)
          for (const operation of rows.operations) {
            const store = transaction.objectStore(operation.store)
            if ('put' in operation) store.put(operation.put)
            else store.delete(operation.delete)
          }
          rows.operations = []
        } catch (error) { failure = error; transaction.abort() }
      }
      await done.catch(error => { throw failure ?? error })
      return result
    } catch (error) {
      // Memory may hold half of a batch, or a batch IndexedDB refused: it is a cache of disk, so read disk again.
      accounts.delete(accountId)
      throw error
    }
  }

  // The phone keeps what a chat window can show; older history is read from the server again (the desktop keeps it all).
  const operations = (rows: AccountRows) => messageStoreOperations(rows.adapter(), MAX_WINDOW)

  async function chatsOfIds(rows: AccountRows, ids: readonly string[]): Promise<string[]> {
    const db = await handle.get()
    const store = db.transaction('messages', 'readonly').objectStore('messages')
    const found = await Promise.all(ids.map(id => rows.messages.get(id) ?? requestResult(store.get([rows.accountId, id])) as Promise<MessageRecord | undefined>))
    return [...new Set(found.flatMap(record => record?.chatId ?? []))]
  }

  return {
    ingest: (accountId: string, batch: ImMessageBatch): Promise<ImMessageWrite[]> =>
      run(accountId, rows => chatsOfBatch(batch, chatId => [...rows.children.get(chatId) ?? []],
        chatId => rows.access.get(chatId)?.sourceChatId ?? null),
        rows => operations(rows).ingest(batch), true),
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
    windows: (accountId: string, chatIds: string[], limit: number): Promise<MessageItem[]> =>
      run(accountId, () => chatIds, rows => operations(rows).windows(chatIds, limit)),
    async page(accountId: string, page: ImMessagePage): Promise<ImMessagePageResult> {
      const rows = await account(accountId)
      const chats = page.ids ? await chatsOfIds(rows, page.ids) : [page.chatId!]
      return run(accountId, () => chats, current => operations(current).page(page))
    },
    throughRevision: (accountId: string) => run(accountId, () => [], rows => rows.through),
    coverage: (accountId: string, chatId: string) => run(accountId, () => [chatId], rows => operations(rows).coverage(chatId)),
    async clearAccount(accountId: string) {
      await run(accountId, () => [], rows => operations(rows).clear(), true, true)
      accounts.delete(accountId)
    },
    retireAccount: (accountId) => retireStoredAccount(handle, accounts, accountId),
    close: () => handle.close(),
  }
}
