import { displayIdentityFromRow, identityFromRow, profileFromRow } from './displayIdentity'
import { isStoredConversation } from './sync/conversation'
import { isStoredRoster, mergeStoredRoster, type StoredRoster } from './sync/listAnswers'
import { takeOver } from './sync/olderList'
import { createIndexedDbHandle, requestResult, transactionDone, type IndexedDbHandle } from './indexedDbHandle'
import { rendererLogger } from './log'

const cacheLog = rendererLogger('im/local-cache')

// @@@fresh-database (#3967) - the cache lives in `gugu.localSync.v2`: the same stores without secondary indexes.
// `gugu.localSync.v1` (schema history below) carried an `accountId` index that Chromium never cleans: every deleted row
// leaves its index entry (#3956; 1.3M / 191 MB on one install). Removing it in place costs ~90 s (Chromium deletes an
// index entry by entry, undo-logged); deleting a whole database is deferred and takes milliseconds. So the live rows
// are copied into a new database and the old one is deleted only after the copy read back identical.
const DB_NAME = 'gugu.localSync.v2'
// Version 5 stores my list as its conversations' cells (sync/conversation.ts) and a room's roster as one row. The upgrade
// keeps what only this device has (unsent messages), who people are, and the list as older builds drew it, taken over as
// old cells (@@@older-list). Their seats and their revision log go: the server's are read again.
const DB_VERSION = 5
const MIGRATION_STORE = 'migration'
const LEGACY_DB_NAME = 'gugu.localSync.v1'
// v5: messages live in their own store (localMessageStore); this one's `message` and `stream` are dropped.
// v6 adds an owner retirement tombstone. Ordinary cache clears never remove it.
const LEGACY_SCHEMA_VERSION = 6
// v7 adds the stores the current schema grew since (profile, roster). Only a database that keeps serving after its
// copy failed is opened at v7; reading it for the copy never upgrades it, so a window of an older build holding it open
// does not block the read.
const LEGACY_SERVING_VERSION = 7
const RETIRED_ACCOUNTS = 'retired_accounts'
const LEGACY_CHAT_LIST_PREFIX = 'gugu.chatListCache.v2:'

export const IM_STORE_NAMES = [
  'identity',
  'profile',
  'chat',
  'roster',
  'outbox',
] as const

export type ImStoreName = (typeof IM_STORE_NAMES)[number]
export type LocalImRow = { accountId: string; [key: string]: unknown }

export type LocalImDbOperation =
  | { type: 'put'; store: ImStoreName; value: LocalImRow }
  | { type: 'delete'; store: ImStoreName; key: IDBValidKey }
  | { type: 'clearAccount'; accountId: string }

/** An identity-only write failed after IndexedDB confirmed the owner is not retired. */
export class IdentityWriteError extends Error {}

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
  roster: ['accountId', 'id'],
  outbox: ['accountId', 'id'],
}

export async function openLocalSyncDb(indexedDb: IDBFactory = window.indexedDB): Promise<LocalImDbAdapter> {
  const handle = createIndexedDbHandle(() => openCurrentDatabase(indexedDb))
  await handle.get()
  return createIndexedDbAdapter(handle)
}

type StoreRows = Record<string, unknown[]>
type MigrationState = 'copied' | 'verified' | 'done'
/** What the database before this one held that is still good here. */
const COPIED_STORES = ['identity', 'profile', 'chat', 'outbox', RETIRED_ACCOUNTS]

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
    if (!await legacyDatabaseAbsent(factory)) source = await readLegacyRows(factory)
    current = await openFreshDatabase(factory, source ?? 'empty')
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
      const serving = await openLegacyDatabase(factory, LEGACY_SERVING_VERSION)
      if (!serving) throw new Error('Local IM database copy did not verify and the previous database is gone')
      return serving
    }
    await writeMigrationState(current, 'verified')
    state = { state: 'verified' }
  }
  if (state?.state === 'verified' && await deleteDatabase(factory, LEGACY_DB_NAME)) await writeMigrationState(current, 'done')
  return current
}

// Enumerating is only an optimization: if the result is unknown, keep the normal migration path.
async function legacyDatabaseAbsent(factory: IDBFactory): Promise<boolean> {
  try {
    const databases = await factory.databases?.()
    return databases?.every(db => typeof db.name === 'string' && db.name !== LEGACY_DB_NAME) ?? false
  } catch (error) {
    cacheLog.warn({ error }, 'Cannot list databases; checking the legacy cache directly')
    return false
  }
}

/** null probes without creating; 'empty' initializes a fresh profile without a legacy copy. */
function openFreshDatabase(factory: IDBFactory, rows: StoreRows | 'empty' | null): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION)
    let refused = false
    request.onupgradeneeded = (event) => {
      const transaction = request.transaction!
      const { oldVersion } = event as IDBVersionChangeEvent
      if (oldVersion >= 1 && oldVersion < DB_VERSION) {
        const db = request.result
        takeOverList(transaction.objectStore('chat'))
        for (const name of ['presence', 'membership', 'view', 'sync_state']) if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name)
        for (const name of IM_STORE_NAMES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: KEY_PATHS[name] })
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
      if (rows !== 'empty') {
        for (const name of COPIED_STORES) for (const row of rows[name] ?? []) transaction.objectStore(name).put(row)
      }
      transaction.objectStore(MIGRATION_STORE).put({ key: 'legacy', state: (rows === 'empty' ? 'done' : 'copied') satisfies MigrationState })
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
  if (!legacy) return {}
  try {
    const rows = await readRows(legacy)
    return { ...rows, chat: ((rows.chat ?? []) as LocalImRow[]).flatMap(takeOver) }
  } finally { legacy.close() }
}

/** The rows an older build drew its list from, in this build's shape. */
function takeOverList(store: IDBObjectStore): void {
  const read: IDBRequest<LocalImRow[]> = store.getAll()
  read.onsuccess = () => {
    store.clear()
    for (const row of read.result.flatMap(takeOver)) store.put(row)
  }
}

async function readRows(db: IDBDatabase): Promise<StoreRows> {
  // A legacy database below LEGACY_SERVING_VERSION lacks the newer stores: a store it does not have holds no rows.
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

/** The list an early build kept in localStorage. */
export function clearLegacyChatList(accountId: string): void {
  assertId(accountId, 'accountId')
  const key = LEGACY_CHAT_LIST_PREFIX + accountId
  window.localStorage.removeItem(key)
  if (window.localStorage.getItem(key) !== null) throw new Error('The legacy list cache remains')
}

type MemoryStores = Record<ImStoreName, Map<string, LocalImRow>>

function emptyMemoryStores(): MemoryStores {
  return Object.fromEntries(IM_STORE_NAMES.map((name) => [name, new Map()])) as MemoryStores
}

function cloneMemoryStores(source: MemoryStores): MemoryStores {
  return Object.fromEntries(IM_STORE_NAMES.map((name) => [name, new Map(source[name])])) as MemoryStores
}

/** A roster row written over the one stored (@@@roster-row-merge). */
const mergedRoster = (stored: LocalImRow | undefined, row: LocalImRow): LocalImRow => ({ ...row, value: mergeStoredRoster(stored?.value, row.value as StoredRoster) })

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
      const key = serializeKey(keyForRow(operation.store, operation.value))
      stores[operation.store].set(key, cloneRow(operation.store === 'roster' ? mergedRoster(stores.roster.get(key), operation.value) : operation.value))
      continue
    }
    stores[operation.store].delete(serializeKey(operation.key))
  }
}

/**
 * The previous database, opened at the version it is stored at if higher than `atLeast` (one that kept serving is at v7).
 * Its version is asked of the database itself, by opening it without one first: no list of databases, which some
 * browsers do not have or refuse. Null: there is none; the probe that found so creates none.
 */
async function openLegacyDatabase(indexedDb: IDBFactory, atLeast = LEGACY_SCHEMA_VERSION): Promise<IDBDatabase | null> {
  const opened = await openLegacyAsItIs(indexedDb)
  // As it is, it is what is read, in this one open: another window cannot raise it between two opens.
  if (!opened || opened.version >= atLeast) return opened
  opened.close()
  return openLegacyAt(indexedDb, atLeast)
}

/** The previous database at the version it is stored at, or null when there is none (the open that would create it is
 * aborted). */
function openLegacyAsItIs(indexedDb: IDBFactory): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDb.open(LEGACY_DB_NAME)
    let absent = false
    request.onupgradeneeded = () => {
      // Only a database that does not exist is upgraded by an open without a version: it is not made.
      absent = true
      request.transaction?.abort()
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = (event) => {
      if (!absent) { reject(request.error ?? new Error('Failed to open local IM database')); return }
      event.preventDefault()
      resolve(null)
    }
    request.onblocked = () => reject(new Error('Local IM database upgrade is blocked by another open client'))
  })
}

function openLegacyAt(indexedDb: IDBFactory, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDb.open(LEGACY_DB_NAME, version)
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
      if (oldVersion >= 3 && request.result.version >= LEGACY_SERVING_VERSION) takeOverList(transaction.objectStore('chat'))
      if (oldVersion === 3 || oldVersion === 4) {
        for (const name of ['message', 'stream']) if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name)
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
    db.createObjectStore(name, { keyPath: KEY_PATHS[name] }).createIndex('accountId', 'accountId')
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
  // Legacy rosters and message windows ('roster', 'messages', 'chatCursor') are a cache that is read again; they are not carried.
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
      // drops that row only, here and in the database. The whole list is read at every start, so it comes back.
      const dropped: DroppedRow[] = []
      const removed: LocalImDbOperation[] = []
      const rows = Object.fromEntries(IM_STORE_NAMES.map((name) => [name, name === 'outbox' ? outbox : raw[name].flatMap((row) => {
        try { return [validateCurrentRow(name, row, accountId)] } catch (error) {
          dropped.push(droppedRow(name, row, error))
          removed.push({ type: 'delete', store: name, key: KEY_PATHS[name].map(field => (row as unknown as Record<string, string>)[field]!) })
          return []
        }
      })])) as Record<ImStoreName, LocalImRow[]>
      if (dropped.length === 0) return rows
      cacheLog.error({ accountId, count: dropped.length, dropped: dropped.slice(0, 20) }, 'dropped local IM rows this build rejects')
      await this.commit(removed)
      return rows
    },
    async commit(operations) {
      if (operations.length === 0) return
      const touched = operations.some((operation) => operation.type === 'clearAccount')
        ? [...IM_STORE_NAMES]
        : [...new Set(operations.flatMap((operation) => operation.type === 'clearAccount' ? [] : [operation.store]))]
      const db = await handle.get()
      const transaction = db.transaction([...touched, RETIRED_ACCOUNTS], 'readwrite')
      let enqueueError: unknown
      const abortEnqueue = (error: unknown) => {
        enqueueError = error
        transaction.abort()
      }
      // Requests in one transaction run in the order they were placed, so a clear's range delete lands before the
      // replacement puts that follow it.
      const enqueue = (): void => {
        try {
          for (const operation of operations) {
            if (operation.type === 'clearAccount') {
              assertId(operation.accountId, 'accountId')
              for (const store of IM_STORE_NAMES) deleteAccountRows(transaction.objectStore(store), operation.accountId)
            } else if (operation.type === 'put' && operation.store === 'roster') {
              // Read, merge and write in this transaction: another window's write is not lowered (@@@roster-row-merge).
              assertId(operation.value.accountId, 'row.accountId')
              const store = transaction.objectStore('roster'), value = operation.value
              const held: IDBRequest<unknown> = store.get(keyForRow('roster', value))
              held.onsuccess = () => {
                try {
                  store.put(mergedRoster(held.result as LocalImRow | undefined, value))
                } catch (error) {
                  // An uncaught callback exception aborts with a generic AbortError and loses the write failure.
                  abortEnqueue(error)
                }
              }
            } else if (operation.type === 'put') {
              assertId(operation.value.accountId, 'row.accountId')
              transaction.objectStore(operation.store).put(operation.value)
            } else {
              transaction.objectStore(operation.store).delete(operation.key)
            }
          }
        } catch (error) {
          abortEnqueue(error)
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
      await done.catch((error: unknown) => {
        const cause = enqueueError ?? error
        if (pending || touched.length !== 1 || touched[0] !== 'identity') throw cause
        // Keep cancellations, invalid keys and unclassified failures on the rejection path.
        const fault = enqueueError ?? transaction.error ?? error
        if (!(fault instanceof DOMException) || !['QuotaExceededError', 'UnknownError'].includes(fault.name)) throw cause
        throw new IdentityWriteError(String(fault), { cause: fault })
      })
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
      if (!isStoredConversation(raw.value) || raw.value.id !== raw.id) throw new Error('chat')
    } else if (store === 'roster') {
      if (!isStoredRoster(raw.value) || raw.value.chat_id !== raw.id) throw new Error('roster')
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
