import { replaceEqualDeep } from '@tanstack/react-query'
import { memoizeByReference } from './memoizeByReference'
import type { CommitArgs } from '@gugu/core/cloud/attachmentsApi'
import type { CreateTopicInput } from './topics'
import type { DiskFile } from './attachmentsEndpoint'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { askPeople, identityFromRow, oldestOpenAsk, onPeopleAskClosed, profileFromRow, type Identity, type PeopleAsk, type Profile } from './displayIdentity'
import { recordImTransaction } from './perfCounters'
import { clearMessageWindows } from './messageWindows'
import type { Conversation } from './sync/conversation'
import { mergeStoredRoster, type StoredRoster } from './sync/listAnswers'
import { rendererLogger } from './log'
import { initializeMessages, ingestMessages, retireClosedMessageAccount } from './messageIngest'
import { messageWindow } from './messageWindows'
import { captureMessagePosition } from '@gugu/core/shared/ui/messageTimeline'
import {
  AccountCacheResetError,
  IM_STORE_NAMES,
  openLocalSyncDb,
  clearLegacyChatList,
  type ImStoreName,
  type LocalImDbAdapter,
  type LocalImDbOperation,
  type LocalImRow,
} from './localSyncDb'

const repositoryLog = rendererLogger('im/repository')

export type IdentityRow = LocalImRow & { id: string; value: Identity }
export type ProfileRow = LocalImRow & { id: string; value: Profile }
/** A conversation's cell as it was last written (sync/conversation.ts): what the first frame's list is drawn from. */
export type ChatRow = LocalImRow & { id: string; value: Conversation; /** My own name for it, or for its other side. */ alias: string | null }
export type StoredCell = Pick<ChatRow, 'value' | 'alias'>
export type RosterRow = LocalImRow & { id: string; value: StoredRoster }
export type OutboxRow = LocalImRow & { id: string; value: OutboxRecord }

export type ForwardedCopy = { itemId: string; messageId: string }
export type OutboxOperation =
  | { kind: 'message' }
  | { kind: 'upload' }
  /**
   * `file`: where a kept file is on disk, so a restart can publish it again; absent for a pasted file (bytes only).
   * `committedAt` (both file kinds): when it was sent. Its row keeps when it was staged; what was queued meanwhile and the
   * messages that carry the rest of its comments (gugu#5530) come after this.
   */
  | { kind: 'nativeAttachment'; commit: Omit<CommitArgs, 'staging_key'>; file?: DiskFile; committedAt?: string }
  /** `copies`: a task card's files, each sent ahead of it as its own forward (the file, and that send's message). */
  /** `caption`: the forwarder's, in place of the source's (a file only); absent, the copy keeps the source's. */
  | { kind: 'forward'; source: { kind: 'message'; id: string; copies?: ForwardedCopy[] } | { kind: 'file'; id: string }; caption?: string }
  | { kind: 'attachment'; commit: CommitArgs; committedAt?: string }
  | { kind: 'topic'; input: CreateTopicInput & { topicId: string } }

export interface OutboxRecord {
  /** Missing on older durable text records. */
  operation?: OutboxOperation
  preview?: Pick<MessageItem, 'file_item_id' | 'file_blob_id' | 'file_metadata' | 'image_dimensions' | 'is_sticker' | 'send_group_id' | 'send_group_size' | 'local_send_index' | 'annotations' | 'local_timeline'>
  clientMessageId: string
  chatId: string
  senderUserId: string
  payload: {
    content: string
    contentType: string
    toUserIds: string[] | null
    replyToMessageId: string | null
    isWhisper: boolean
    /** 私聊发送时对端尚未就绪:投递前由 outbox 的 prepare 解析对端并写回 toUserIds(#1554,C2)。 */
    resolveDmPeer?: boolean
  }
  /** Local source dependency, preserved across restarts. */
  dependsOn?: string
  dependencyDiscarded?: boolean
  /** A folder rule of the chat refused the file: sending it again gets the same answer, so the row offers no resend. */
  refusedByRule?: boolean
  state: 'pending' | 'sending' | 'failed' | 'uploading'
  attempts: number
  lastError: string | null
  enqueuedAt: string
  updatedAt: string
}

export interface ImRepositorySnapshot {
  identity: readonly IdentityRow[]
  profile: readonly ProfileRow[]
  chat: readonly ChatRow[]
  roster: readonly RosterRow[]
  outbox: readonly OutboxRow[]
}

type MutableSnapshot = { [Store in ImStoreName]: LocalImRow[] }
type Selector<T> = (snapshot: ImRepositorySnapshot) => T
type Listener<T> = (value: T, snapshot: ImRepositorySnapshot) => void

export interface ImRepositoryTransaction {
  clear(): void
  putIdentity(value: unknown, sent?: PeopleAsk): void
  /** A person an event carries, as of `at`: stored only when not held; held and other, or later contradicted, is read again. */
  putSaid(value: unknown, at: PeopleAsk): void
  putChat(value: Conversation, alias: string | null): void
  putRoster(value: StoredRoster): void
  delete(store: ImStoreName, key: IDBValidKey): void
}

export interface AccountImRepository {
  readonly accountId: string
  snapshot(): ImRepositorySnapshot
  transaction<T>(mutate: (transaction: ImRepositoryTransaction) => T | Promise<T>): Promise<T>
  /** `sent`: askPeople's, from when these rows were asked for; without it they are as of now (what I just saved). */
  putIdentities(rows: readonly unknown[], sent?: PeopleAsk): Promise<void>
  /** People an event carries (a roster seat, a row of my list); `at` is taken at the call, before the write queue. */
  putSaid(rows: readonly unknown[], at?: PeopleAsk): Promise<void>
  /** Hears the people to read again by id, each with when the event came: an event and a read disagree, and neither is known
   * to be the later. A read asked after that settles it. */
  onContradicted(listener: (said: ReadonlyMap<string, number>) => void): () => void
  subscribe<T>(selector: Selector<T>, listener: Listener<T>): () => void
  reset(): Promise<void>
  close(): void
}

/**
 * @@@table-selector — 只读一张表的选择器:那张表还是上一次那个对象(这次事务没碰它,见 applyOperations),就交回上一次的结果。
 * 每次事务都会把每个订阅的选择器跑一遍;从前这里每次都新建一份身份表 / 会话列表,任何一次写(同步游标、一条消息)都让
 * 订阅身份或会话列表的每个组件整页重渲染 —— 藏着的通讯录随之每秒重画几百行(Chole 10-20 实测,渲染进程内存一路涨)。
 */
function fromTable<S extends ImStoreName, T>(store: S, derive: (rows: ImRepositorySnapshot[S]) => T): Selector<T> {
  const project = memoizeByReference(derive)
  return snapshot => project(snapshot[store], undefined)
}

export const imSelectors = {
  /** Who a person is wherever drawn: the identity cell (@@@identity-cell). */
  identitiesById: fromTable('identity', (rows) => Object.freeze(Object.fromEntries(rows.map((row) => [row.id, row.value]))) as Readonly<Record<string, Identity>>),
  /** What a profile view shows: the profile cell, held for people whose full row was read (@@@profile-cell). */
  profilesById: fromTable('profile', (rows) => Object.freeze(Object.fromEntries(rows.map((row) => [row.id, row.value]))) as Readonly<Record<string, Profile>>),
  outbox: (snapshot: ImRepositorySnapshot) => snapshot.outbox
    .map((row) => row.value)
    .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt)),
}

// @@@one-opener - readers outside the chat provider (read models) reach the account's repository through the provider's own
// opener: it shares an open on its way and, after a failed open, opens again on the next call. Keyed by account: a reader
// only ever gets its own account's repository, and waits while no provider has offered that account yet.
type ImRepositoryOpener = { open: () => Promise<AccountImRepository>; now: () => AccountImRepository | null }
const openers = new Map<string, ImRepositoryOpener>()
const waitingForOpener = new Map<string, Set<() => void>>()
const closedAccounts = new Set<string>()
const openingAccounts = new Map<string, Set<Promise<void>>>()
const accountDrains = new Map<string, Set<() => Promise<void>>>()

/** Native V2 has already confirmed deletion. Fence future opens/writes, drain
 * existing original-owner commits, then clear only its IndexedDB key ranges.
 */
export async function eraseClosedImAccount(accountId: string, suppliedAdapter?: LocalImDbAdapter): Promise<void> {
  assertId(accountId, 'accountId'); closedAccounts.add(accountId)
  await Promise.all([...(openingAccounts.get(accountId) ?? [])])
  await Promise.all([...(accountDrains.get(accountId) ?? [])].map(drain => drain()))
  const adapter = suppliedAdapter ?? await openLocalSyncDb()
  try {
    if (!adapter.retireAccount) throw new Error('Local account retirement is unavailable')
    await retireClosedMessageAccount(accountId)
    await adapter.retireAccount(accountId)
    if (typeof window !== 'undefined') clearLegacyChatList(accountId)
    clearMessageWindows(accountId)
  }
  finally { if (!suppliedAdapter) adapter.close() }
}

/** The chat provider offers its opener for its account; the returned function withdraws it. */
export function provideImRepositoryOpener(accountId: string, opener: ImRepositoryOpener): () => void {
  openers.set(accountId, opener)
  const waiting = waitingForOpener.get(accountId)
  waitingForOpener.delete(accountId)
  waiting?.forEach((wake) => wake())
  return () => { if (openers.get(accountId) === opener) openers.delete(accountId) }
}

/** The account's repository if it is open now (for a first frame), else null: `openedImRepository` waits for it. */
export function openImRepositoryNow(accountId: string): AccountImRepository | null {
  return openers.get(accountId)?.now() ?? null
}

/** The account's open repository, through the provider's opener: a failed open fails this call, and the next call opens again. */
export async function openedImRepository(accountId: string): Promise<AccountImRepository> {
  for (;;) {
    const opener = openers.get(accountId)
    if (opener) return opener.open()
    await new Promise<void>((resolve) => {
      const waiting = waitingForOpener.get(accountId) ?? new Set<() => void>()
      waiting.add(resolve)
      waitingForOpener.set(accountId, waiting)
    })
  }
}

export async function openImRepository(
  accountId: string,
  options: { adapter?: LocalImDbAdapter } = {},
): Promise<AccountImRepository> {
  assertId(accountId, 'accountId')
  if (closedAccounts.has(accountId)) throw new Error('Closed account repository cannot be opened')
  let finishOpening!: () => void
  const opening = new Promise<void>(resolve => { finishOpening = resolve })
  const openings = openingAccounts.get(accountId) ?? new Set<Promise<void>>()
  openings.add(opening); openingAccounts.set(accountId, openings)
  const startedAt = performance.now()
  let adapter: LocalImDbAdapter | undefined
  try {
    adapter = options.adapter ?? await openLocalSyncDb()
    if (closedAccounts.has(accountId)) throw new Error('Closed account repository cannot be opened')
    const openedAt = performance.now()
    initializeMessages(accountId)
    if (typeof window !== 'undefined') clearLegacyChatList(accountId)
    const preparedAt = performance.now()
    const rows = await adapter.loadAccount(accountId)
    if (closedAccounts.has(accountId)) throw new Error('Closed account repository cannot be opened')
    // What a start spends on the local store before the first frame can draw: stage times and row counts, nothing else.
    repositoryLog.info({
      openMs: Math.round(openedAt - startedAt), prepareMs: Math.round(preparedAt - openedAt), loadMs: Math.round(performance.now() - preparedAt),
      chats: rows.chat.length, identities: rows.identity.length, rosters: rows.roster.length,
    }, 'local account rows read')
    const repository = createAccountRepository(accountId, adapter, rows, options.adapter === undefined)
    finishOpening()
    return repository
  } catch (error) {
    if (options.adapter === undefined) adapter?.close()
    throw error
  } finally { finishOpening(); openings.delete(opening); if (!openings.size) openingAccounts.delete(accountId) }
}

function createAccountRepository(
  accountId: string,
  adapter: LocalImDbAdapter,
  initial: Record<ImStoreName, LocalImRow[]>,
  ownsAdapter: boolean,
): AccountImRepository {
  const snapshotOf = (rows: MutableSnapshot) => {
    for (const store of IM_STORE_NAMES) {
      if (rows[store].some(row => row.accountId !== accountId)) throw new Error(`snapshot ${store} crossed account boundary`)
    }
    return freezeSnapshot(rows)
  }
  let current = snapshotOf(initial)
  let closed = false
  let writeChain = Promise.resolve()
  let generation = 0
  let needsReload = false
  /** When what each identity and profile cell holds was asked for. */
  const asOf = { identity: new Map<string, number>(), profile: new Map<string, number>() }
  /**
   * @@@people-said - what an event (a roster seat, a row of my list) last said of each person, and when it came. The server read
   * it at a time that has no place among the people reads. One I do not hold is stored as of its arrival; one I hold who looks
   * other is not written but read again by id; an answer asked before it that says other is read again too. Kept only while
   * such an answer can still come: while a read asked before it is under way (`askingPeople`), and the cache it was said
   * against is not cleared.
   */
  const said = new Map<string, Said>()
  const retireSaid = () => { const oldest = oldestOpenAsk(); for (const [id, heard] of said) if (heard.at < oldest) said.delete(id) }
  const stopRetiring = onPeopleAskClosed(retireSaid)
  const contradictedListeners = new Set<(said: ReadonlyMap<string, number>) => void>()
  type Subscription = { selector: Selector<unknown>; listener: Listener<unknown>; selected?: { value: unknown } }
  const subscriptions = new Set<Subscription>()

  const ensureOpen = () => {
    if (closed || closedAccounts.has(accountId)) throw new Error(`IM repository scope ${accountId} is closed`)
  }
  // @@@selected-change — a subscriber hears about a commit only when what it selected changed (Object.is), not on every write
  // to any table: a React setter fed the same identities map on every message write parks each call on the hook's queue
  // until the provider renders again, and every call republished the identity directory.
  const notify = (subscription: Subscription) => {
    try {
      const value = subscription.selector(current)
      if (subscription.selected && Object.is(subscription.selected.value, value)) return
      subscription.selected = { value }
      subscription.listener(value, current)
    } catch (error) {
      repositoryLog.error({ error }, 'subscriber failed')
    }
  }
  const publish = () => { for (const subscription of subscriptions) notify(subscription) }

  const reload = async () => {
    ensureOpen()
    const rows = await adapter.loadAccount(accountId)
    ensureOpen()
    current = snapshotOf(rows)
    needsReload = false
    publish()
  }

  const commit = async (operations: LocalImDbOperation[], next: ImRepositorySnapshot, clearSaid = false) => {
    try { await adapter.commit(operations) } catch (error) {
      if (error instanceof AccountCacheResetError) {
        // Invalidate before notifying anyone: callbacks already submitted against this snapshot must not run on the new one.
        generation++
        needsReload = true
        asOf.identity.clear()
        asOf.profile.clear()
        said.clear()
        current = emptySnapshot()
        publish()
        if (!closed) await reload().catch(reason => repositoryLog.error({ error: reason }, 'account cache reload deferred'))
      }
      // The failed write did not commit. Recovery is for later writes, not a replay of this mutation.
      throw error
    }
    current = next
    if (clearSaid) said.clear()
    publish()
  }

  const write = <T>(work: () => Promise<T>): Promise<T> => {
    ensureOpen()
    const submitted = generation
    const run = writeChain.then(async () => {
      if (submitted !== generation) throw new AccountCacheResetError()
      if (needsReload) await reload()
      return work()
    })
    writeChain = run.then(() => undefined, () => undefined)
    return run
  }

  const repository: AccountImRepository = {
    accountId,
    snapshot() {
      ensureOpen()
      return current
    },
    transaction: mutate => write(async () => {
      recordImTransaction()
      const operations: LocalImDbOperation[] = []
      const contradicted = new Map<string, number>()
      const transaction = createTransaction(accountId, operations, current, asOf, { said, contradicted })
      const result = await mutate(transaction)
      validateOperations(accountId, operations)
      const applied = applyOperations(current, operations)
      await commit(applied.operations, applied.snapshot)
      if (contradicted.size) for (const listener of contradictedListeners) listener(contradicted)
      return result
    }),
    putIdentities(rows, sent) {
      return this.transaction((transaction) => { for (const row of rows) transaction.putIdentity(row, sent) })
    },
    putSaid(rows, at = askPeople()) {
      return this.transaction((transaction) => { for (const row of rows) transaction.putSaid(row, at) })
    },
    onContradicted(listener) {
      contradictedListeners.add(listener)
      return () => { contradictedListeners.delete(listener) }
    },
    subscribe<T>(selector: Selector<T>, listener: Listener<T>) {
      ensureOpen()
      const subscription: Subscription = { selector: selector as Selector<unknown>, listener: listener as Listener<unknown> }
      subscriptions.add(subscription)
      notify(subscription)
      return () => { subscriptions.delete(subscription) }
    },
    reset: () => write(() => commit([{ type: 'clearAccount', accountId }], emptySnapshot(), true)),
    close() {
      if (closed) return
      closed = true
      subscriptions.clear()
      contradictedListeners.clear()
      said.clear()
      stopRetiring()
      void writeChain.finally(() => {
        const drains = accountDrains.get(accountId); drains?.delete(closeAndDrain)
        if (!drains?.size) accountDrains.delete(accountId)
        if (ownsAdapter) adapter.close()
      })
    },
  }
  const closeAndDrain = () => { repository.close(); return writeChain }
  const drains = accountDrains.get(accountId) ?? new Set<() => Promise<void>>()
  drains.add(closeAndDrain); accountDrains.set(accountId, drains)
  return repository
}

const identityCells = memoizeByReference((rows: readonly IdentityRow[], _: undefined) => new Map(rows.map((row) => [row.id, row.value])))
const profileCells = memoizeByReference((rows: readonly ProfileRow[], _: undefined) => new Map(rows.map((row) => [row.id, row.value])))
const PROFILE_KEYS = ['bio', 'agent_public', 'desired_status', 'device_id', 'category', 'is_official', 'local_path', 'updated_at'] as const
/** The profile cell a value carries: a full read has every profile field (null or not); people[] has none. */
function profileFields(value: unknown): Profile | null {
  if (!value || typeof value !== 'object' || !PROFILE_KEYS.every((key) => key in value)) return null
  return profileFromRow(value)
}

type Said = { identity: Identity; at: number }
const saysOther = (a: Identity, b: Identity) => a.display_name !== b.display_name || a.avatar !== b.avatar

function createTransaction(accountId: string, operations: LocalImDbOperation[], stored: ImRepositorySnapshot,
  asOf: Readonly<Record<'identity' | 'profile', Map<string, number>>>,
  people: { said: Map<string, Said>; contradicted: Map<string, number> }): ImRepositoryTransaction {
  const isNewest = (cells: Map<string, number>, id: string, sent: number): boolean => {
    if ((cells.get(id) ?? 0) > sent) return false
    cells.set(id, sent)
    return true
  }
  const put = (store: ImStoreName, value: LocalImRow) => operations.push({ type: 'put', store, value })
  const removed = new Set<string>()
  let cleared = false
  /** The identity cell, and the profile cell when the value carries one (a full read; people[] carries none). A cell equal to
   * the stored one is not written: it stays the object it was. False: the person is removed and this row is not. */
  const write = (identity: Identity, value: unknown, sent: number): boolean => {
    const profile = profileFields(value)
    const previous = imSelectors.identitiesById(stored)[identity.id]
    // Removal is terminal on the server (a removed identity is immutable), so a row without
    // removed_at is an older observation and cannot bring a removed identity back.
    if (!identity.removed_at && (previous?.removed_at || removed.has(identity.id))) return false
    if (identity.removed_at) removed.add(identity.id)
    const storedIdentity = identityCells(stored.identity, undefined).get(identity.id)
    if (isNewest(asOf.identity, identity.id, sent) && (cleared || replaceEqualDeep(storedIdentity, identity) !== storedIdentity)) put('identity', { accountId, id: identity.id, value: identity })
    const storedProfile = profileCells(stored.profile, undefined).get(identity.id)
    if (profile && isNewest(asOf.profile, identity.id, sent) && (cleared || replaceEqualDeep(storedProfile, profile) !== storedProfile)) put('profile', { accountId, id: identity.id, value: profile })
    return true
  }
  return {
    clear: () => {
      cleared = true
      people.said.clear()
      operations.push({ type: 'clearAccount', accountId })
      // @@@legacy-chat-outbox — a rebuild replaces the cache; sends an older build queued here are not cache, they wait for the outbox to take them.
      for (const row of stored.outbox) put('outbox', row)
    },
    putIdentity: (value, sent = askPeople()) => {
      const identity = identityFromRow(value)
      if (!write(identity, value, sent)) return
      // @@@people-said - an answer asked before an event that says other: either may be the later, so the server is asked again.
      const heard = people.said.get(identity.id)
      if (heard && heard.at > sent && saysOther(heard.identity, identity)) people.contradicted.set(identity.id, heard.at)
      if (heard && heard.at < sent) people.said.delete(identity.id)
    },
    putSaid: (value, at) => {
      const identity = identityFromRow(value)
      if (removed.has(identity.id) || imSelectors.identitiesById(stored)[identity.id]?.removed_at) return
      // Kept only against a read asked before it and still under way: none, and no answer can come that it should check.
      if (oldestOpenAsk() < at) people.said.set(identity.id, { identity, at })
      const held = identityCells(stored.identity, undefined).get(identity.id)
      if (!held) write(identity, value, at)
      else if (saysOther(held, identity)) people.contradicted.set(identity.id, at)
    },
    putChat: (value, alias) => put('chat', { accountId, id: nonEmpty(value.id, 'chat.id'), value, alias }),
    putRoster: (value) => put('roster', { accountId, id: nonEmpty(value.chat_id, 'roster.chat_id'), value }),
    delete: (store, key) => {
      if (store === 'identity' && Array.isArray(key) && typeof key[1] === 'string') {
        operations.push({ type: 'delete', store: 'profile', key })
        people.said.delete(key[1])
      }
      operations.push({ type: 'delete', store, key })
    },
  }
}

/** What changed of my list, as its cells: written, or dropped (null). */
export function storeConversations(repository: AccountImRepository, cells: ReadonlyMap<string, StoredCell | null>): Promise<void> {
  return repository.transaction((transaction) => {
    for (const [id, cell] of cells) if (cell) transaction.putChat(cell.value, cell.alias); else transaction.delete('chat', [repository.accountId, id])
  })
}

/** Rosters as they were read, or dropped (null): a room I have no seat in. */
export function storeRosters(repository: AccountImRepository, rooms: ReadonlyMap<string, StoredRoster | null>): Promise<void> {
  return repository.transaction((transaction) => {
    for (const [id, room] of rooms) if (room) transaction.putRoster(room); else transaction.delete('roster', [repository.accountId, id])
  })
}

/** The place a new row keeps in its conversation until it is confirmed (stored with its outbox write). */
export function outboxMessagePosition(repository: AccountImRepository, record: OutboxRecord): OutboxRecord {
  if (record.preview?.local_timeline) return record
  const rows = messageWindow(repository.accountId, record.chatId) ?? []
  return { ...record, preview: { ...record.preview, local_timeline: captureMessagePosition(rows, record.enqueuedAt) } }
}

/** A confirmed send: the authoritative message, written where messages are read. */
export async function confirmSentMessage(repository: AccountImRepository, record: OutboxRecord, message: MessageItem): Promise<MessageItem> {
  if (message.id !== record.clientMessageId) throw new Error(`outbox ack id mismatch: ${record.clientMessageId} != ${message.id}`)
  await ingestMessages(repository.accountId, { writes: [{ type: 'put', message }] })
  return message
}

/**
 * @@@legacy-chat-outbox — chat sends an older build queued in this cache: each handed to `take` (the outbox), then removed
 * here; one whose source was discarded goes with it. Delete with the `outbox` store once no build that writes it is in use.
 */
export async function takeLegacyOutboxRecords(repository: AccountImRepository, take: (record: OutboxRecord) => Promise<void>): Promise<void> {
  const rows = imSelectors.outbox(repository.snapshot()).filter((row) => row.senderUserId === repository.accountId)
  for (const row of rows) if (!row.dependencyDiscarded) await take(row)
  if (rows.length) await repository.transaction((transaction) => { for (const row of rows) transaction.delete('outbox', [repository.accountId, row.clientMessageId]) })
}

function validateOperations(accountId: string, operations: readonly LocalImDbOperation[]): void {
  for (const operation of operations) {
    if (operation.type === 'put' && operation.value.accountId !== accountId) {
      throw new Error(`repository transaction crossed account boundary: ${operation.value.accountId} != ${accountId}`)
    }
    if (operation.type === 'clearAccount' && operation.accountId !== accountId) {
      throw new Error(`repository reset crossed account boundary: ${operation.accountId} != ${accountId}`)
    }
    if (operation.type === 'delete') {
      const keyAccount = Array.isArray(operation.key) ? operation.key[0] : null
      if (keyAccount !== accountId) {
        throw new Error(`repository delete crossed account boundary: ${String(keyAccount)} != ${accountId}`)
      }
    }
  }
}

function applyOperations(
  snapshot: ImRepositorySnapshot,
  operations: readonly LocalImDbOperation[],
): { snapshot: ImRepositorySnapshot; operations: LocalImDbOperation[] } {
  // 每张碰到的表按主键建一次索引,一次事务里的写都落在它上面。真改了的表才换成新数组;没碰到、或只是把一行原样再写
  // 一遍的表(每次刷会话列表都会把全部身份再写一遍)还是原来那个对象 —— @@@table-selector 靠它认出「没变」。
  // 从前每写一行都按 JSON 比一遍整张表,身份表每刷一次就是 行数² 次序列化。
  const next = { ...snapshot } as unknown as MutableSnapshot
  const edits = new Map<ImStoreName, Map<string, LocalImRow>>()
  const changed = new Set<ImStoreName>()
  const effective: LocalImDbOperation[] = []
  const rowsOf = (store: ImStoreName) => {
    let rows = edits.get(store)
    if (!rows) {
      rows = new Map(tableIndex(store, next[store]))
      edits.set(store, rows)
    }
    return rows
  }
  for (let operation of operations) {
    if (operation.type === 'clearAccount') {
      for (const store of IM_STORE_NAMES) {
        edits.set(store, new Map())
        changed.add(store)
      }
      effective.push(operation)
      continue
    }
    const rows = rowsOf(operation.store)
    const key = JSON.stringify(operation.type === 'put' ? keyForRow(operation.value) : operation.key)
    if (operation.type === 'put') {
      const existing = rows.get(key)
      if (operation.store === 'roster') operation = { ...operation, value: { ...operation.value, value: mergeStoredRoster(existing?.value, operation.value.value as StoredRoster) } }
      if (existing && JSON.stringify(existing) === JSON.stringify(operation.value)) continue
      // @@@one-row-object: the snapshot holds the value it was handed (frozen below), not a clone of it — an identity
      // the projection read is then one object in both. Writers hand over values they no longer change.
      rows.set(key, operation.value)
      changed.add(operation.store)
      effective.push(operation)
    } else if (rows.delete(key)) {
      changed.add(operation.store)
      effective.push(operation)
    }
  }
  for (const store of changed) {
    next[store] = [...edits.get(store)!.values()]
    tableIndexes.set(next[store], edits.get(store)!)
  }
  // Prepare with the existing row comparison before persistence; publish only after this batch commits.
  return { snapshot: freezeSnapshot(next), operations: effective }
}

// A table's rows by key, built once per table array: a transaction copies it (pointers) instead of re-keying every
// row with JSON.stringify — the cost of a write no longer grows with the table.
const tableIndexes = new WeakMap<readonly LocalImRow[], Map<string, LocalImRow>>()
function tableIndex(store: ImStoreName, rows: readonly LocalImRow[]): Map<string, LocalImRow> {
  let index = tableIndexes.get(rows)
  if (!index) tableIndexes.set(rows, index = new Map(rows.map((row) => [JSON.stringify(keyForRow(row)), row])))
  return index
}

function keyForRow(row: LocalImRow): IDBValidKey {
  const value = row as Record<string, unknown>
  return [value.accountId as string, value.id as string]
}

function freezeSnapshot(rows: Record<ImStoreName, LocalImRow[]>): ImRepositorySnapshot {
  return deepFreeze(Object.fromEntries(IM_STORE_NAMES.map((store) => [store, rows[store]]))) as unknown as ImRepositorySnapshot
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  // 冻过的就是这里整棵冻过的(上一份快照留下的表与行):不再走一遍。
  if (typeof value !== 'object' || value === null || seen.has(value) || Object.isFrozen(value)) return value
  seen.add(value)
  for (const key of Reflect.ownKeys(value)) deepFreeze((value as Record<PropertyKey, unknown>)[key], seen)
  return Object.freeze(value)
}

function emptySnapshot(): ImRepositorySnapshot {
  return freezeSnapshot(Object.fromEntries(IM_STORE_NAMES.map((store) => [store, []])) as unknown as Record<ImStoreName, LocalImRow[]>)
}

function nonEmpty(value: string, label: string): string {
  if (!value) throw new Error(`${label} must be a non-empty string`)
  return value
}

function assertId(value: string, label: string): void {
  nonEmpty(value, label)
}
