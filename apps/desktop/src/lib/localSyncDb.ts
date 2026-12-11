import { displayIdentityFromRow, identityFromRow, profileFromRow } from './displayIdentity'
import { createIndexedDbHandle, requestResult, transactionDone, type IndexedDbHandle } from './indexedDbHandle'
import { ACCOUNT_REVISION_CURSOR_KEY } from './accountRevisionCursor'
import { rendererLogger } from './log'

const cacheLog = rendererLogger('im/local-cache')

// @@@fresh-database (#3967) - the cache lives in `gugu.localSync.v2`: the same stores without secondary indexes.
// `gugu.localSync.v1` (schema history below) carried an `accountId` index that Chromium never cleans: every deleted row
// leaves its index entry (#3956; 1.3M / 191 MB on one install). Removing it in place costs ~90 s (Chromium deletes an
// index entry by entry, undo-logged); deleting a whole database is deferred and takes milliseconds. So the live rows
// are copied into a new database and the old one is deleted only after the copy read back identical.
const DB_NAME = 'gugu.localSync.v2'
// Version 2: a chat row carries the server's unread fields (first_unread, calls, first_call); an older build stored a
// count instead. The upgrade empties the chat rows and the revision cursor (with the cursor kept, the list would take
// the empty store as current), so the account snapshot builds them again. Everything else stays.
// Version 3: the `presence` store is gone. Only the account snapshot wrote it and nothing read it; agent presence lives in
// agentPresenceStore, read while someone looks at it.
// Version 4: a person is two cells (@@@identity-cell, @@@profile-cell): the new `profile` store holds what is not drawn
// everywhere. A stored identity row keeps its identity fields; its profile is read again where a profile is shown.
const DB_VERSION = 4
const MIGRATION_STORE = 'migration'
const LEGACY_DB_NAME = 'gugu.localSync.v1'
// v4(#7290):消息行多了指向字节的列(file_item_id / file_blob_id 等)。老客户端存下的行没有这几列,
// 新客户端照它们画会把新式附件当成「文件已删除」(安卓从旧包升上来实测,2026-10-17)。
// ⇒ 升级时丢掉缓存的消息窗口和从它们推出来的东西:`view`(消息窗口视图、账号修订记录)与 `sync_state`(修订游标 ——
//   游标留着,会话列表就当本机已是最新、只拿空的消息仓推可见会话,列表变空,安卓实测)。游标归零 = 冷启动那条路:
//   重新拿一次快照,打开会话时按新的选列取消息。会话、身份、成员、在线、发件箱照留。
// v5:消息搬进独立的消息存储(localMessageStore,和桌面 SQLite 同一份契约)。这里的 message / stream 两张表和消息窗口、
//   到达认领、清空历史三类视图行都删掉;它们是缓存,新存储从空开始,按页和修订重新长出来。
// v6 adds an owner retirement tombstone. Ordinary cache clears never remove it.
const LEGACY_SCHEMA_VERSION = 6
// v7 adds the stores the current schema grew since (profile, @@@profile-cell). Only a database that keeps serving after its
// copy failed is opened at v7; reading it for the copy never upgrades it, so a window of an older build holding it open
// does not block the read.
const LEGACY_SERVING_VERSION = 7
const RETIRED_ACCOUNTS = 'retired_accounts'
const LEGACY_CHAT_LIST_PREFIX = 'gugu.chatListCache.v2:'

export const IM_STORE_NAMES = [
  'identity',
  'profile',
  'chat',
  'membership',
  'outbox',
  'view',
  'sync_state',
] as const

export type ImStoreName = (typeof IM_STORE_NAMES)[number]
export type LocalImRow = { accountId: string; [key: string]: unknown }

export type LocalImDbOperation =
  | { type: 'put'; store: ImStoreName; value: LocalImRow }
  | { type: 'delete'; store: ImStoreName; key: IDBValidKey }
  | { type: 'clearAccount'; accountId: string }

/** View rows of the message cache this database held before v5. */
const MESSAGE_VIEW_PREFIXES = ['message-window:', 'message-revision:', 'history-cleared:']

export interface LocalImDbAdapter {
  loadAccount(accountId: string): Promise<Record<ImStoreName, LocalImRow[]>>
  commit(operations: readonly LocalImDbOperation[]): Promise<void>
  /** Trusted native deleted only: retire and clear this owner atomically. */
  retireAccount?(accountId: string): Promise<void>
  close(): void
}

const KEY_PATHS: Record<ImStoreName, string[]> = {
  identity: ['accountId', 'id'],
  profile: ['accountId', 'id'],
  chat: ['accountId', 'id'],
  membership: ['accountId', 'chatId', 'identityId'],
  outbox: ['accountId', 'id'],
  view: ['accountId', 'key'],
  sync_state: ['accountId', 'key'],
}

export async function openLocalSyncDb(indexedDb: IDBFactory = window.indexedDB): Promise<LocalImDbAdapter> {
  const handle = createIndexedDbHandle(() => openCurrentDatabase(indexedDb))
  await handle.get()
  return createIndexedDbAdapter(handle)
}

type StoreRows = Record<string, unknown[]>
type MigrationState = 'copied' | 'verified' | 'done'
const COPIED_STORES = [...IM_STORE_NAMES, RETIRED_ACCOUNTS]

/**
 * @@@fresh-database: open `gugu.localSync.v2`, copying `gugu.localSync.v1` into it first if it does not exist yet.
 * Crash-safe at every step: the copy is written by the transaction that creates the new database (it exists complete
 * or not at all), the old database stays the source of truth until the copy read back identical (`verified`), and
 * only then is it deleted (`done`). A copy that does not verify is dropped and the old database keeps serving.
 */
async function openCurrentDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  let source: StoreRows | null = null
  let current = await openFreshDatabase(factory, null)
  if (!current) {
    source = await readLegacyRows(factory)
    current = await openFreshDatabase(factory, source)
    if (!current) throw new Error('Local IM database creation was aborted')
  }
  let state = await readMigrationState(current)
  if (state?.state === 'copied') {
    source ??= await readLegacyRows(factory)
    const copy = await readRows(current)
    // Another window may have verified this copy and started writing to it since we read the state.
    if (!sameRows(copy, source) && (await readMigrationState(current))?.state === 'copied') {
      cacheLog.error({ counts: rowCounts(copy), expected: rowCounts(source) }, 'local IM cache copy did not read back identical; keeping the previous database')
      current.close()
      await deleteDatabase(factory, DB_NAME)
      return openLegacyDatabase(factory, LEGACY_SERVING_VERSION)
    }
    await writeMigrationState(current, 'verified')
    state = { state: 'verified' }
  }
  if (state?.state === 'verified' && await deleteDatabase(factory, LEGACY_DB_NAME)) await writeMigrationState(current, 'done')
  return current
}

/** Opens the current database; creates it from `rows` (null: refuse to create, so the rows can be read first). */
function openFreshDatabase(factory: IDBFactory, rows: StoreRows | null): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION)
    let refused = false
    request.onupgradeneeded = (event) => {
      const transaction = request.transaction!
      const { oldVersion } = event as IDBVersionChangeEvent
      if (oldVersion >= 1 && oldVersion <= 3) {
        if (oldVersion === 1) {
          transaction.objectStore('chat').clear()
          transaction.objectStore('sync_state').clear()
        }
        if (request.result.objectStoreNames.contains('presence')) request.result.deleteObjectStore('presence')
        if (!request.result.objectStoreNames.contains('profile')) request.result.createObjectStore('profile', { keyPath: KEY_PATHS.profile })
        return
      }
      if (oldVersion !== 0) {
        transaction.abort()
        return
      }
      if (!rows) {
        refused = true
        transaction.abort()
        return
      }
      const db = request.result
      db.createObjectStore(RETIRED_ACCOUNTS, { keyPath: 'accountId' })
      db.createObjectStore(MIGRATION_STORE, { keyPath: 'key' })
      for (const name of IM_STORE_NAMES) db.createObjectStore(name, { keyPath: KEY_PATHS[name] })
      for (const name of COPIED_STORES) for (const row of rows[name] ?? []) transaction.objectStore(name).put(row)
      transaction.objectStore(MIGRATION_STORE).put({ key: 'legacy', state: 'copied' satisfies MigrationState })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = (event) => {
      if (!refused) { reject(request.error ?? new Error('Failed to open local IM database')); return }
      event.preventDefault()
      resolve(null)
    }
    request.onblocked = () => reject(new Error('Local IM database upgrade is blocked by another open client'))
  })
}

/** Every row of the previous database (opening it runs its own schema upgrades first). Reads stores, never indexes. */
async function readLegacyRows(factory: IDBFactory): Promise<StoreRows> {
  const legacy = await openLegacyDatabase(factory)
  try { return await readRows(legacy) } finally { legacy.close() }
}

async function readRows(db: IDBDatabase): Promise<StoreRows> {
  // A legacy database below LEGACY_SERVING_VERSION has no profile store: a store it does not have holds no rows.
  const stores = COPIED_STORES.filter(name => db.objectStoreNames.contains(name))
  const transaction = db.transaction(stores, 'readonly')
  const done = transactionDone(transaction)
  const entries = await Promise.all(stores.map(async name => [name, await requestResult<unknown[]>(transaction.objectStore(name).getAll())] as const))
  await done
  return Object.fromEntries(entries)
}

function sameRows(left: StoreRows, right: StoreRows): boolean {
  return COPIED_STORES.every(name => JSON.stringify(left[name] ?? []) === JSON.stringify(right[name] ?? []))
}

function rowCounts(rows: StoreRows): Record<string, number> {
  return Object.fromEntries(COPIED_STORES.map(name => [name, rows[name]?.length ?? 0]))
}

function readMigrationState(db: IDBDatabase): Promise<{ state: MigrationState } | undefined> {
  return requestResult(db.transaction(MIGRATION_STORE, 'readonly').objectStore(MIGRATION_STORE).get('legacy'))
}

async function writeMigrationState(db: IDBDatabase, state: MigrationState): Promise<void> {
  const transaction = db.transaction(MIGRATION_STORE, 'readwrite')
  transaction.objectStore(MIGRATION_STORE).put({ key: 'legacy', state })
  await transactionDone(transaction)
}

/** true once deleted; false when another connection blocks it (retried at the next open) or it failed. */
function deleteDatabase(factory: IDBFactory, name: string): Promise<boolean> {
  return new Promise((resolve) => {
    const request = factory.deleteDatabase(name)
    request.onsuccess = () => resolve(true)
    request.onerror = () => { cacheLog.error({ name, error: request.error }, 'local IM database delete failed'); resolve(false) }
    request.onblocked = () => { cacheLog.warn({ name }, 'local IM database delete is blocked by another connection; retrying at the next open'); resolve(false) }
  })
}

export function createMemoryLocalSyncDb(): LocalImDbAdapter {
  let stores = emptyMemoryStores()
  const retired = new Set<string>()
  return {
    async loadAccount(accountId) {
      assertId(accountId, 'accountId')
      return Object.fromEntries(IM_STORE_NAMES.map((name) => [
        name,
        [...stores[name].values()].filter((row) => row.accountId === accountId).map(cloneRow),
      ])) as Record<ImStoreName, LocalImRow[]>
    },
    async commit(operations) {
      for (const owner of writeOwners(operations)) if (retired.has(owner)) throw new Error('Account cache is retired')
      const next = cloneMemoryStores(stores)
      applyMemoryOperations(next, operations)
      stores = next
    },
    async retireAccount(accountId) {
      assertId(accountId, 'accountId')
      const next = cloneMemoryStores(stores)
      applyMemoryOperations(next, [{ type: 'clearAccount', accountId }])
      stores = next; retired.add(accountId)
    },
    close() {},
  }
}

function writeOwners(operations: readonly LocalImDbOperation[]): string[] {
  return [...new Set(operations.flatMap(operation => {
    if (operation.type === 'clearAccount') return []
    const owner = operation.type === 'put' ? operation.value.accountId : Array.isArray(operation.key) ? operation.key[0] : null
    if (typeof owner !== 'string') return []
    assertId(owner, 'operation.accountId'); return [owner]
  }))]
}

export function clearClosedLegacyChatList(accountId: string): void {
  assertId(accountId, 'accountId')
  const key = LEGACY_CHAT_LIST_PREFIX + accountId
  window.localStorage.removeItem(key)
  if (window.localStorage.getItem(key) !== null) throw new Error('Closed account legacy cache remains')
}

export async function migrateLegacyChatList(
  adapter: LocalImDbAdapter,
  accountId: string,
  storage: Storage = window.localStorage,
): Promise<void> {
  assertId(accountId, 'accountId')
  const key = `${LEGACY_CHAT_LIST_PREFIX}${accountId}`
  const raw = storage.getItem(key)
  if (raw === null) return

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`legacy chat cache ${key} is not valid JSON`, { cause: error })
  }
  if (!Array.isArray(parsed) || !parsed.every(isLegacyChatRow)) {
    throw new Error(`legacy chat cache ${key} has an invalid row shape`)
  }

  const projected = parsed.slice(0, 300).map((value, order) => ({
    accountId,
    id: value.id,
    order,
    value: stripReadStateVersion(value),
  }))
  const before = (await adapter.loadAccount(accountId)).chat as LegacyChatProjection[]
  await adapter.commit([
    ...before.map((row) => ({ type: 'delete' as const, store: 'chat' as const, key: [accountId, row.id] })),
    ...projected.map((value) => ({ type: 'put' as const, store: 'chat' as const, value })),
  ])
  const migrated = (await adapter.loadAccount(accountId)).chat as LegacyChatProjection[]
  assertChatShadowEqual(projected, migrated, key)
  storage.removeItem(key)
}

type MemoryStores = Record<ImStoreName, Map<string, LocalImRow>>

function emptyMemoryStores(): MemoryStores {
  return Object.fromEntries(IM_STORE_NAMES.map((name) => [name, new Map()])) as MemoryStores
}

function cloneMemoryStores(source: MemoryStores): MemoryStores {
  return Object.fromEntries(IM_STORE_NAMES.map((name) => [name, new Map(source[name])])) as MemoryStores
}

function applyMemoryOperations(stores: MemoryStores, operations: readonly LocalImDbOperation[]): void {
  for (const operation of operations) {
    if (operation.type === 'clearAccount') {
      assertId(operation.accountId, 'accountId')
      for (const store of IM_STORE_NAMES) {
        for (const [key, row] of stores[store]) if (row.accountId === operation.accountId) stores[store].delete(key)
      }
      continue
    }
    if (operation.type === 'put') {
      assertId(operation.value.accountId, 'row.accountId')
      stores[operation.store].set(serializeKey(keyForRow(operation.store, operation.value)), cloneRow(operation.value))
      continue
    }
    stores[operation.store].delete(serializeKey(operation.key))
  }
}

async function openLegacyDatabase(indexedDb: IDBFactory, atLeast = LEGACY_SCHEMA_VERSION): Promise<IDBDatabase> {
  const stored = (await indexedDb.databases()).find(database => database.name === LEGACY_DB_NAME)?.version ?? 0
  return new Promise((resolve, reject) => {
    const request = indexedDb.open(LEGACY_DB_NAME, Math.max(atLeast, stored))
    let migrationError: Error | null = null
    request.onupgradeneeded = (event) => {
      const db = request.result
      const transaction = request.transaction
      if (!transaction) {
        migrationError = new Error('IndexedDB upgrade transaction is missing')
        return
      }
      const oldVersion = (event as IDBVersionChangeEvent).oldVersion
      if (!db.objectStoreNames.contains(RETIRED_ACCOUNTS)) db.createObjectStore(RETIRED_ACCOUNTS, { keyPath: 'accountId' })
      if (oldVersion === 0) {
        createNormalizedStores(db)
        return
      }
      if (oldVersion === 1 || oldVersion === 2) {
        migrateLegacyVersion(db, transaction, oldVersion, (error) => { migrationError = error })
      }
      if (oldVersion >= 3) createNormalizedStores(db)
      if (oldVersion === 3) {
        for (const name of ['view', 'sync_state'] as const) transaction.objectStore(name).clear()
      }
      if (oldVersion === 3 || oldVersion === 4) {
        for (const name of ['message', 'stream']) if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name)
        const cursor = transaction.objectStore('view').openCursor()
        cursor.onsuccess = () => {
          const current = cursor.result
          if (!current) return
          const key = Array.isArray(current.primaryKey) ? String(current.primaryKey[1]) : ''
          if (MESSAGE_VIEW_PREFIXES.some(prefix => key.startsWith(prefix))) current.delete()
          current.continue()
        }
      }
    }
    request.onerror = () => reject(migrationError ?? request.error ?? new Error('Failed to open local IM database'))
    request.onblocked = () => reject(new Error('Local IM database upgrade is blocked by another open client'))
    request.onsuccess = () => resolve(request.result)
  })
}

function createNormalizedStores(db: IDBDatabase): void {
  for (const name of IM_STORE_NAMES) {
    if (db.objectStoreNames.contains(name)) continue
    // Legacy schema only: it is copied into the index-free current database and deleted (@@@fresh-database).
    const store = db.createObjectStore(name, { keyPath: KEY_PATHS[name] })
    store.createIndex('accountId', 'accountId')
    if (name === 'membership') store.createIndex('accountChat', ['accountId', 'chatId'])
  }
}

const LEGACY_STORES = ['meta', 'messages', 'chatCursor', 'roster', 'profiles', 'outbox'] as const

function migrateLegacyVersion(
  db: IDBDatabase,
  transaction: IDBTransaction,
  oldVersion: 1 | 2,
  recordError: (error: Error) => void,
): void {
  const present = LEGACY_STORES.filter((name) => db.objectStoreNames.contains(name))
  const rows = new Map<string, unknown[]>()
  let pending = present.length
  const abort = (error: unknown) => {
    const normalized = error instanceof Error ? error : new Error(String(error))
    recordError(new Error(`Local IM schema v${oldVersion} migration failed: ${normalized.message}`, { cause: normalized }))
    transaction.abort()
  }
  const finish = () => {
    try {
      const normalized = normalizeLegacyRows(rows, oldVersion)
      for (const name of present) db.deleteObjectStore(name)
      createNormalizedStores(db)
      for (const [store, values] of Object.entries(normalized) as [ImStoreName, LocalImRow[]][]) {
        const target = transaction.objectStore(store)
        for (const value of values) target.put(value)
      }
    } catch (error) {
      abort(error)
    }
  }
  if (pending === 0) {
    createNormalizedStores(db)
    return
  }
  for (const name of present) {
    const read = transaction.objectStore(name).getAll()
    read.onerror = () => abort(read.error ?? new Error(`cannot read legacy ${name}`))
    read.onsuccess = () => {
      rows.set(name, read.result)
      pending -= 1
      if (pending === 0) finish()
    }
  }
}

function normalizeLegacyRows(rows: Map<string, unknown[]>, oldVersion: 1 | 2): Record<ImStoreName, LocalImRow[]> {
  const normalized = Object.fromEntries(IM_STORE_NAMES.map((name) => [name, []])) as unknown as Record<ImStoreName, LocalImRow[]>
  const meta = rows.get('meta')?.find((row) => isRecord(row) && row.key === 'session')
  const validMeta = isRecord(meta)
    && meta.schemaVersion === oldVersion
    && typeof meta.userId === 'string'
    && meta.userId.length > 0
  const legacyDataExists = LEGACY_STORES.some((name) => (rows.get(name)?.length ?? 0) > 0)
  if (legacyDataExists && !validMeta) throw new Error('legacy cached rows have no valid meta.session owner')
  const accountId = validMeta ? meta.userId as string : null

  for (const raw of rows.get('profiles') ?? []) {
    if (!accountId || !isRecord(raw)) throw new Error('invalid legacy profile row')
    const id = requiredString(raw.userId, 'profile.userId')
    const type = raw.type
    if (type !== 'human' && type !== 'agent') throw new Error('profile.type must be human or agent')
    const guguNumber = raw.gugu_number === undefined || raw.gugu_number === null
      ? null
      : requiredFiniteNumber(raw.gugu_number, 'profile.gugu_number')
    const value = displayIdentityFromRow({
      id, type, display_name: requiredString(raw.display_name, 'profile.display_name'),
      avatar: optionalString(raw.avatar, 'profile.avatar'), gugu_number: guguNumber,
      bio: null, owner_user_id: null, agent_public: null, desired_status: null,
      device_id: null, category: null, is_official: null, local_path: null,
      created_at: null, updated_at: null,
    })
    normalized.identity.push({ accountId, id, value })
  }
  for (const raw of rows.get('roster') ?? []) {
    if (!accountId || !isRecord(raw)) throw new Error('invalid legacy roster row')
    normalized.membership.push({
      accountId,
      chatId: requiredString(raw.chatId, 'roster.chatId'),
      identityId: requiredString(raw.userId, 'roster.userId'),
      value: raw,
    })
  }
  // Legacy message windows ('messages', 'chatCursor') are a cache the v5 message store rebuilds; they are not carried.
  for (const raw of rows.get('outbox') ?? []) {
    if (!isRecord(raw)) throw new Error('invalid legacy outbox row')
    const owner = requiredString(raw.senderUserId, 'outbox.senderUserId')
    const id = requiredString(raw.clientMessageId, 'outbox.clientMessageId')
    requiredString(raw.chatId, 'outbox.chatId')
    if (!isLegacyOutboxPayload(raw.payload)
      || !['pending', 'sending', 'failed'].includes(String(raw.state))
      || !Number.isInteger(raw.attempts)
      || (raw.lastError !== null && typeof raw.lastError !== 'string')
      || typeof raw.enqueuedAt !== 'string'
      || typeof raw.updatedAt !== 'string') {
      throw new Error(`invalid legacy outbox payload ${id}`)
    }
    normalized.outbox.push({ accountId: owner, id, value: raw })
  }
  assertNoConflictingRows(normalized)
  return normalized
}

function assertNoConflictingRows(rows: Record<ImStoreName, LocalImRow[]>): void {
  for (const store of IM_STORE_NAMES) {
    const seen = new Map<string, string>()
    for (const row of rows[store]) {
      const key = serializeKey(keyForRow(store, row))
      const value = JSON.stringify(row)
      const prior = seen.get(key)
      if (prior !== undefined && prior !== value) throw new Error(`conflicting legacy ${store} row ${key}`)
      seen.set(key, value)
    }
  }
}

function createIndexedDbAdapter(handle: IndexedDbHandle): LocalImDbAdapter {
  return {
    async loadAccount(accountId) {
      assertId(accountId, 'accountId')
      const db = await handle.get()
      const transaction = db.transaction([...IM_STORE_NAMES, RETIRED_ACCOUNTS], 'readonly')
      const done = transactionDone(transaction)
      const retired = requestResult<unknown>(transaction.objectStore(RETIRED_ACCOUNTS).get(accountId))
      const entries = await Promise.all(IM_STORE_NAMES.map(async (name) => {
        const values = await requestResult<LocalImRow[]>(transaction.objectStore(name).getAll(accountRange(accountId)))
        return [name, values] as const
      }))
      const isRetired = await retired
      await done
      if (isRetired) return Object.fromEntries(IM_STORE_NAMES.map(name => [name, []])) as unknown as Record<ImStoreName, LocalImRow[]>
      const raw = Object.fromEntries(entries) as Record<ImStoreName, LocalImRow[]>
      // Validate user-authored data first; never discard an invalid unsent message.
      const outbox = raw.outbox.map((row) => validateCurrentRow('outbox', row, accountId))
      // @@@row-level-cache - server-derived rows are a cache: one row an older build wrote in a shape this build rejects
      // drops that row only. Everything else stays the first frame. The row leaves the database with the revision cursor, so
      // the whole list read (@@@whole-list) runs behind this start and the next start does not meet the row again.
      const dropped: DroppedRow[] = []
      const removed: LocalImDbOperation[] = [{ type: 'delete', store: 'sync_state', key: [accountId, ACCOUNT_REVISION_CURSOR_KEY] }]
      const rows = Object.fromEntries(IM_STORE_NAMES.map((name) => [name, name === 'outbox' ? outbox : raw[name].flatMap((row) => {
        try { return [validateCurrentRow(name, row, accountId)] } catch (error) {
          dropped.push(droppedRow(name, row, error))
          removed.push({ type: 'delete', store: name, key: KEY_PATHS[name].map(field => (row as unknown as Record<string, string>)[field]!) })
          return []
        }
      })])) as Record<ImStoreName, LocalImRow[]>
      if (dropped.length === 0) return rows
      cacheLog.error({ accountId, count: dropped.length, dropped: dropped.slice(0, 20) }, 'dropped local IM rows this build rejects; reading the whole list again')
      await this.commit(removed)
      return { ...rows, sync_state: rows.sync_state.filter((row) => row.key !== ACCOUNT_REVISION_CURSOR_KEY) }
    },
    async commit(operations) {
      if (operations.length === 0) return
      const touched = operations.some((operation) => operation.type === 'clearAccount')
        ? [...IM_STORE_NAMES]
        : [...new Set(operations.flatMap((operation) => operation.type === 'clearAccount' ? [] : [operation.store]))]
      const db = await handle.get()
      const transaction = db.transaction([...touched, RETIRED_ACCOUNTS], 'readwrite')
      let enqueueError: unknown
      // Requests in one transaction run in the order they were placed, so a clear's range delete lands before the
      // replacement puts that follow it.
      const enqueue = (): void => {
        try {
          for (const operation of operations) {
            if (operation.type === 'clearAccount') {
              assertId(operation.accountId, 'accountId')
              for (const store of IM_STORE_NAMES) deleteAccountRows(transaction.objectStore(store), operation.accountId)
            } else if (operation.type === 'put') {
              assertId(operation.value.accountId, 'row.accountId')
              transaction.objectStore(operation.store).put(operation.value)
            } else {
              transaction.objectStore(operation.store).delete(operation.key)
            }
          }
        } catch (error) {
          enqueueError = error
          transaction.abort()
        }
      }
      const done = transactionDone(transaction)
      const owners = writeOwners(operations)
      let pending = owners.length, refused = false
      if (!pending) enqueue()
      for (const owner of owners) {
        const check: IDBRequest<unknown> = transaction.objectStore(RETIRED_ACCOUNTS).get(owner)
        check.onsuccess = () => {
          if (refused) return
          if (check.result) {
            refused = true; enqueueError = new Error('Account cache is retired'); transaction.abort(); return
          }
          if (--pending === 0) enqueue()
        }
      }
      await done.catch((error: unknown) => { throw enqueueError ?? error })
    },
    async retireAccount(accountId) {
      assertId(accountId, 'accountId')
      const db = await handle.get()
      const transaction = db.transaction([...IM_STORE_NAMES, RETIRED_ACCOUNTS], 'readwrite')
      const done = transactionDone(transaction)
      try {
        transaction.objectStore(RETIRED_ACCOUNTS).put({ accountId, protocolVersion: 2 })
        for (const name of IM_STORE_NAMES) deleteAccountRows(transaction.objectStore(name), accountId)
      } catch (error) { transaction.abort(); await done.catch(() => undefined); throw error }
      await done
    },
    close: () => handle.close(),
  }
}

// @@@account-key-range - every store's primary key starts with accountId (KEY_PATHS), so one account's rows are exactly
// this primary-key range: arrays sort above strings, so [accountId, []] is above every [accountId, <string>, ...].
// (#3956) Reads and clears use it, never the `accountId` index: Chromium leaves a deleted row's index entry behind and
// only a readwrite cursor or a close-time sweep removes it, so a readonly index read walks every row ever deleted —
// one per account revision (`view` operation rows), 1.3M on one install, 6.7 s at every start.
function accountRange(accountId: string): IDBKeyRange {
  return IDBKeyRange.bound([accountId], [accountId, []])
}

function deleteAccountRows(store: IDBObjectStore, accountId: string): void {
  store.delete(accountRange(accountId))
}

function keyForRow(store: ImStoreName, row: LocalImRow): IDBValidKey {
  return KEY_PATHS[store].map((part) => {
    const value = (row as Record<string, unknown>)[part]
    if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${store}.${part} must be a non-empty string`)
    return value
  })
}

function serializeKey(key: IDBValidKey): string {
  return JSON.stringify(key)
}

function cloneRow<T extends LocalImRow>(row: T): T {
  return structuredClone(row)
}

type LegacyChatProjection = { accountId: string; id: string; order: number; value: Record<string, unknown> }

function isLegacyChatRow(value: unknown): value is Record<string, unknown> & { id: string } {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.kind === 'string'
    && typeof value.name === 'string'
    && typeof value.created_at === 'string'
}

function stripReadStateVersion(value: Record<string, unknown>): Record<string, unknown> {
  const { read_state_version: _discarded, ...projection } = value
  return projection
}

function assertChatShadowEqual(expected: LegacyChatProjection[], actual: LegacyChatProjection[], key: string): void {
  const canonical = (rows: LegacyChatProjection[]) => rows
    .map((row) => ({ id: row.id, order: row.order, value: stripReadStateVersion(row.value) }))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  if (JSON.stringify(canonical(expected)) !== JSON.stringify(canonical(actual))) {
    throw new Error(`legacy chat cache shadow mismatch under ${key}`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} must be a non-empty string`)
  return value
}

function optionalString(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null
  return requiredString(value, label)
}

function requiredFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be a finite number`)
  return value
}

function validateCurrentRow(store: ImStoreName, raw: unknown, accountId: string): LocalImRow {
  if (!isRecord(raw) || raw.accountId !== accountId) throw new Error(`invalid current ${store} row`)
  try {
    keyForRow(store, raw as LocalImRow)
    if (store === 'identity' || store === 'profile') {
      const value = store === 'identity' ? identityFromRow(raw.value) : profileFromRow(raw.value)
      if (value.id !== raw.id) throw new Error(`${store} relation`)
      return { ...raw, value } as unknown as LocalImRow
    } else if (store === 'chat') {
      const value = raw.value
      if (!isRecord(value) || value.id !== raw.id
        || typeof value.kind !== 'string' || typeof value.name !== 'string' || typeof value.created_at !== 'string') throw new Error('chat')
    } else if (store === 'membership') {
      if (!isRecord(raw.value) || typeof raw.value.role !== 'string') throw new Error('membership')
    } else if (store === 'outbox') {
      if (!isRecord(raw.value) || raw.value.clientMessageId !== raw.id || raw.value.senderUserId !== accountId
        || typeof raw.value.chatId !== 'string' || !isLegacyOutboxPayload(raw.value.payload)
        || !['pending', 'sending', 'uploading', 'failed'].includes(String(raw.value.state)) || !Number.isInteger(raw.value.attempts)
        || (raw.value.lastError !== null && typeof raw.value.lastError !== 'string')
        || typeof raw.value.enqueuedAt !== 'string' || typeof raw.value.updatedAt !== 'string') throw new Error('outbox')
    }
  } catch (error) {
    throw new Error(`invalid current ${store} row`, { cause: error })
  }
  return raw as LocalImRow
}

type DroppedRow = { store: ImStoreName; key: string; reason: string }

function droppedRow(store: ImStoreName, row: unknown, error: unknown): DroppedRow {
  const key = isRecord(row) ? String(row.id ?? row.key ?? row.identityId ?? '?') : '?'
  const reasons: string[] = []
  for (let cause = error; cause instanceof Error; cause = cause.cause) reasons.push(cause.message)
  return { store, key, reason: reasons.join(' <- ') }
}

function isLegacyOutboxPayload(value: unknown): boolean {
  return isRecord(value)
    && typeof value.content === 'string'
    && typeof value.contentType === 'string'
    && (value.toUserIds === null || (Array.isArray(value.toUserIds) && value.toUserIds.every((id: unknown) => typeof id === 'string' && id.length > 0)))
    && (value.replyToMessageId === null || typeof value.replyToMessageId === 'string')
    && (value.threadRootId === null || typeof value.threadRootId === 'string')
    && typeof value.isThreadRoot === 'boolean'
    && typeof value.isWhisper === 'boolean'
}

function assertId(value: string, label: string): void {
  if (!value) throw new Error(`${label} must be a non-empty string`)
}
