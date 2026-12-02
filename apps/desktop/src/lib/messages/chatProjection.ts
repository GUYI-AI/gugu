// @@@chat-projection — 投影的取数与账本(合同的 IO 那一半)。
//
// 代数在 chatProjectionAlgebra.ts(纯函数,性质测试直接驱动它)。本文件是那份代数的
// **唯一属主**:它独占缓存 C、游标、单飞表、脏位与 assemble,并且是实体族读函数的唯一调用点
// (spec I7)。其它组件只读 `subscribe` 出来的 ChatItem[]。
//
// 快照与增量走**同一条**取数路径,区别只在这一轮的键从哪来(spec「输入」):
// - **快照**(`hydrate`)= 一次「哪些会话属于我」的读拿到键集合(那不是某个实体的值,是键集合本身),
//   然后走同一套族读与 assemble ⇒ 2 波。
// - **增量**(`advance`)= journal 命名哪个实体就只读那个实体 ⇒ ≤2 波实体读(I5)。
//   预览里有块引用时,另读一次引用说明(有上界,走看的人自己的 RLS),发数与波数照记进同一本账。
// 会话列表的云端取数只有这一条路(I7):从前冷启另走 `chatListLoader` 的 8 波串行链,
// 那就是第二个属主在原地 —— #3271 的病只治了增量那一半。

import { readListRows } from '../personalListBackend'
import { readCallPreview } from '../listCallPreview'
import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import type { ChatItem, ChatMessagePosition, GroupMemberRole, NotificationLevel } from '@gugu/core/shared/types/chat'
import { mergeConversationVisibility } from '@gugu/core/shared/ui/chatModels'
import { isPendingDelivery, parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import {
  assemble,
  batchFamilyKeys,
  compareListRows,
  reassemble,
  sortMembers,
  touchedChats,
  type AssembleSource,
  type EntityValue,
  type MembershipValue,
  assertRevision,
  compareStamp,
  entityKey,
  foldBatch,
  EMPTY_PLANNER,
  membershipId,
  joinCell,
  missingDependencies,
  observe,
  observeKeys,
  planWave,
  releaseWave,
  settleWave,
  shareRows,
  shareObject,
  splitKey,
  splitMembershipId,
  type Cell,
  type EntityFamily,
  type EntityKey,
  type PlannerState,
  type ProjectionBatch,
  type ProjectionOperation,
  type LineValue,
  type PreviewValue,
} from '../chatProjectionAlgebra'
import { ACCOUNT_REVISION_CURSOR_KEY, type AccountRevisionOperation } from '../accountRevisionRuntime'
import {
  readMemberRosterRevision,
  readRevisionResourceKey,
  type AccountRevisionEvent,
  type AccountRevisionListener,
} from '../accountRevisionCoordinator'
import { imSelectors, type AccountImRepository } from '../imRepository'
import { readDisplayIdentities } from '../identityReadAdapter'
import type { DisplayIdentity } from '../displayIdentity'
import { rendererLogger } from '../log'
import { chatDb, identityDb } from '../supabase'
import { composerCardLine } from '../composerCardCopy'
import { ingestMessages } from '../messageIngest'
import { messageAccessWrites } from '../messageRevisionWrites'
import { forgetArchivedGroups, noteGroupArchived } from '../archivedGroupsRead'
import { messagePreviewLines } from '../messagePreviews'
import { sendGroupPreview } from '../sendGroupPreview'
import { applyAttention } from '../listRowAttention'
import { attachListChannels, type LineEvent, type TopicPort } from '../listChannels'
import { announceMessageArrivals } from '../messageArrivals'
import { announceTopicLineChange } from '../topicLineChanges'
import { announceMessageGone } from '../messageGone'
import { attachMyCopies } from '../conversationChannel'

const log = rendererLogger('chat/projection')
/** A stored value adopted at warm start: known, freshness unknown — older than any revision, so an operation naming it reads it. */
const STORED_VALUE_STAMP = '0'

/**
 * 一族一批的读函数:`ids` 已经是 `planWave` 切好的**有界批**(`FAMILY_BATCH_KEYS`),
 * 所以这里 ❌ 不再自己分批 —— 请求形状的上界只有一个属主,读函数只管把一批发出去。
 * 批间与族间都并行 ⇒ 波数仍是串行深度,发数是 `Σ ⌈键/K⌉`。
 */
/** `alongside`: a value of another family the same response carried (list_rows' conversation and my seat); it settles
 * in this wave as if read, so the same row is not read twice. */
type FamilyReader = (ids: readonly string[], signal: AbortSignal, onReferenceRead: () => void,
  alongside: (family: EntityFamily, id: string, value: unknown) => void) => Promise<Map<string, unknown>>

export type ChatProjectionLedgerEntry = {
  trigger: string[]
  revisions: [string, string]
  keysDirty: number
  requestsByFamily: Record<string, number>
  requests: number
  waves: number
  ms: number
  /** 这一次推进有没有走完。失败也写一行 —— 沉默的失败会让空列表看起来像「本来就没有会话」。 */
  ok: boolean
  error?: string
  /**
   * 这一行不是「读失败」,是**生命周期取消**(登出/换账号把 signal abort 了)。
   * 两者都写行(沉默不是读数),但**必须能分开**:取消当成失败会让读数里凭空多出缺陷
   * (#2187 已经为此在 store 侧分过一次),失败当成取消则会把真缺陷藏掉。
   */
  aborted?: boolean
}

export type ChatProjection = {
  /** Versioned list maintenance; a newer cleared membership supersedes a delayed hide receipt. */
  confirmPersonalHiding: (receipt: import('../hideListedConversation').PersonalConversationStateReceipt, signal?: AbortSignal) => Promise<ChatItem[]>
  /** RPC receipt has no revision stamp; retain this monotonic list fact until account reset. */
  confirmPersonalDeletion: (receipt: import('../deleteListedConversation').PersonalConversationDeletion) => void
  /**
   * 快照:先采用本地已存的列表(@@@durable-snapshot,零发);本地没有完整列表时才一次「哪些会话属于我」的读
   * → 键集合 → **与增量同一套**族读与 assemble ⇒ 2 波。快照成立之后再调只返回当前行,追新是 journal 的事。
   * 没有第二条拉取路(I7),也没有第二份装配逻辑。
   */
  hydrate: (cursor: string, signal: AbortSignal) => Promise<ChatItem[]>
  /** 把一批 operation 折进**当前这一批推进**,返回那次推进的结果(未产生变化时 null)。 */
  advance: (operations: readonly ProjectionOperation[], cursor: string, signal: AbortSignal) => Promise<ChatItem[] | null>
  /**
   * Channel events for list lines (listChannels): each is applied to the line it names in place, or names that line
   * for a list_rows re-read (no line read yet, a read that does not reach the tail, a head_seq gap, `row`). Runs in
   * the same scheduler as `advance`; returns that run's rows (null when nothing changed).
   */
  applyChannel: (events: readonly LineEvent[], cursor: string, signal: AbortSignal) => Promise<ChatItem[] | null>
  /** 接到 revision 派发上:认领哪些 event、payload 怎么变成键、批怎么合成,全在本域(I7)。 */
  attach: (attachment: ChatProjectionAttachment) => () => void
  /** Once per owner lifetime: authoritative facts for ids named by the restored layout; failures are not retried. */
  readRestoredLayoutMemberships: (chatIds: readonly string[], cursor: string, signal: AbortSignal) => Promise<ChatItem[] | null>
  current: () => ChatItem[]
  /** 已投影出的身份 —— 交给 applyFetchedChatList,与行**一起**登记(#4314)。 */
  identities: () => DisplayIdentity[]
  /**
   * 「我在这条会话里的成员行**权威地不存在**」。
   * 这是撤销当前选中的判据(#4314):一个具体实体的权威读数,而不是从整表缺席反推 ——
   * 缺席在乐观行与投影滞后时会误伤,tombstone 不会。**从没读过**这个键时返回 false:
   * 沉默是仪器还没读到,不是阴性读数。
   */
  isMembershipRevoked: (chatId: string) => boolean
  /** Every other member's read position this projection already holds; undefined until it has read the conversation. */
  memberReadSeqs: (chatId: string) => Record<string, number> | undefined
  /** Personal list deletion is authoritative without revoking the retained membership. */
  isConversationDeleted: (chatId: string) => boolean
  /** The conversation itself read as archived (a closed topic, a dissolved group), by anyone: it is gone for everyone. */
  isConversationArchived: (chatId: string) => boolean
  ledger: () => readonly ChatProjectionLedgerEntry[]
  reset: () => void
}

/** store 交给投影的四件事:怎么认领、游标从哪读、用哪个 signal、行怎么发布。 */
export type ChatProjectionAttachment = {
  subscribe: (events: readonly AccountRevisionEvent[], listener: AccountRevisionListener) => () => void
  cursor: () => string
  signal: () => AbortSignal
  publish: (rows: ChatItem[]) => Promise<void>
  /** The private realtime topics the list channels ride on (realtimeChannel subscribePrivateTopic). */
  topics: TopicPort<unknown>
}

/** 会话域的 event —— 它们的 payload 带 chat_id;其余只带实体 id。 */
// A list row's preview, order and unread come from the chat channels (listChannels, delivery contract §3), not from
// the account stream: messages, reactions and read positions are not claimed here.
const CHAT_SCOPED_EVENTS = [
  'chat_meta_changed', 'chat_members_changed',
] as const satisfies readonly AccountRevisionEvent[]

/**
 * 投影认领的 event。⚠️ presence 不在其中:在线状态的属主是 agentPresenceStore,
 * `ChatItem` 里也没有在线字段 —— 投影再拉一遍就是第二个属主(spec I7 反过来也成立)。
 */
export const PROJECTED_REVISION_EVENTS = [
  ...CHAT_SCOPED_EVENTS, 'agent_changed', 'friendship_changed',
] as const satisfies readonly AccountRevisionEvent[]

const CHAT_SCOPED: ReadonlySet<string> = new Set(CHAT_SCOPED_EVENTS)
const ENTITY_ID_FIELDS = ['entity_id', 'user_id', 'agent_user_id', 'contact_user_id', 'user_b_id'] as const

/** operation 的 `resource_key` → 它命名的键所需的 (chatId, entityId)。畸形响亮失败,❌ 不静默当 null。 */
export function toProjectionOperations(operations: readonly AccountRevisionOperation[]): ProjectionOperation[] {
  return operations.map(({ revision, event, payload }) => {
    if (CHAT_SCOPED.has(event)) {
      const own = event === 'chat_members_changed' && readMemberRosterRevision(payload).own
      return { revision, event, ...readRevisionResourceKey(payload, event as AccountRevisionEvent), ...(own ? { own } : {}) }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(`${event} revision payload is malformed`)
    const raw = payload as Record<string, unknown>
    const field = ENTITY_ID_FIELDS.find((name) => typeof raw[name] === 'string' && raw[name])
    return { revision, event, chatId: null, entityId: field ? String(raw[field]) : null }
  })
}

/** 已提交的 journal 游标 —— 取数结果的戳(spec I1)。还没同步过时是 0。 */
export function readProjectionCursor(repository: AccountImRepository | null): string {
  const value = repository && imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)(repository.snapshot())
  const revision = (value as { revision?: unknown } | null | undefined)?.revision
  return typeof revision === 'string' && /^(0|[1-9]\d*)$/.test(revision) ? revision : '0'
}

/**
 * What memory already holds: the chat list's rows and the repository's identities (see @@@one-row-object).
 * `durable`: the list and its people as the repository stored them at the committed cursor, or null when they are not a
 * complete list (nothing stored, or a row whose people are missing locally).
 */
type HeldObjects = {
  rows: () => readonly ChatItem[]
  identity: (id: string) => DisplayIdentity | undefined
  durable?: () => { rows: readonly ChatItem[]; identities: readonly DisplayIdentity[] } | null
}

/**
 * `held`: an assembled row or a read identity equal to a held one IS that held object — the projection's snapshot
 * and cache never become a second set of equal rows or identities.
 */
export function createChatProjection(viewerId: string, held?: HeldObjects): ChatProjection {
  if (!viewerId) throw new Error('chat projection requires the viewer id')

  let cache = new Map<EntityKey, Cell>()
  let planner: PlannerState = EMPTY_PLANNER
  let rows: ChatItem[] = []
  // @@@list-heads — the groups' head channels follow the rows the projection holds, whichever path changes them (the
  // stored list or snapshot hydrate adopts, a batch, a channel event, a removal): every write of rows goes through here.
  let followRows: ((next: readonly ChatItem[]) => void) | null = null
  const setRows = (next: ChatItem[]) => { rows = next; followRows?.(rows) }
  // @@@incremental-list: members by conversation and conversations by person, kept current as cells merge — the
  // incremental republish reads these instead of scanning the cache.
  const membersByChat = new Map<string, Map<string, MembershipValue>>()
  const chatsByUser = new Map<string, Set<string>>()
  const unpublished = new Set<EntityKey>()
  const identitiesById = new Map<string, DisplayIdentity>()
  // A projection read may replace only the identity it started from. Other readers
  // (contacts, lifecycle) publish to the same repository while this owner keeps its cells.
  const identityReads = new Map<string, { before: DisplayIdentity | undefined; value: DisplayIdentity }>()
  let identities: DisplayIdentity[] | undefined
  const merge = (cells: Iterable<readonly [EntityKey, Cell]>): void => {
    const merged = [...cells]
    // The cache belongs only to this owner. Validate before mutating, then join the settled keys in place;
    // immutable copies are needed for published rows, not for this private cache.
    for (const [key, cell] of merged) { splitKey(key); assertRevision(cell.stamp, `cell stamp for ${key}`) }
    const readLines: string[] = []
    for (const [key, incoming] of merged) {
      const previous = cache.get(key)
      const cell = joinCell(previous, incoming)
      if (cell === previous) continue
      cache.set(key, cell)
      unpublished.add(key)
      const { family, id } = splitKey(key)
      if (family === 'identity') {
        if (cell.value) identitiesById.set(id, cell.value as unknown as DisplayIdentity)
        else { identitiesById.delete(id); identityReads.delete(id) }
        identities = undefined
      }
      if (family === 'line') readLines.push(id)
      if (family !== 'membership') continue
      const { chatId, userId } = splitMembershipId(id)
      const value = cell.value as MembershipValue | null
      let members = membersByChat.get(chatId)
      let chats = chatsByUser.get(userId)
      if (value) {
        if (!members) membersByChat.set(chatId, members = new Map())
        if (!chats) chatsByUser.set(userId, chats = new Set())
        members.set(userId, value)
        chats.add(chatId)
      } else {
        members?.delete(userId)
        chats?.delete(chatId)
      }
    }
    // A read line of a group or topic is as of the group's head channel number (@@@head-gap).
    for (const id of readLines) {
      const value = cache.get(entityKey('line', id))?.value as LineValue | null | undefined
      const chat = cache.get(entityKey('chat', id))?.value as { kind?: unknown; source_chat_id?: unknown } | null | undefined
      if (!value || value.origin !== 'read' || !chat) continue
      const group = chat.kind === 'group' ? id : chat.kind === 'topic' && typeof chat.source_chat_id === 'string' ? chat.source_chat_id : null
      if (group) noteHead(group, value.order)
    }
  }
  const source: AssembleSource = {
    value: <T extends EntityValue>(family: EntityFamily, id: string) => (cache.get(entityKey(family, id))?.value ?? undefined) as T | undefined,
    members: chatId => sortMembers([...(membersByChat.get(chatId)?.values() ?? [])]),
    stamp: (family, id) => cache.get(entityKey(family, id))?.stamp,
  }
  const confirmedDeletions = new Map<string, string>()
  /**
   * @@@head-gap — each group's head channel number this owner is as of: the highest head_seq any read of the group or
   * one of its topics returned, or the head channel delivered. One number per group, kept by both.
   */
  const heads = new Map<string, number>()
  /** Groups whose head channel had a gap or was subscribed again since the last announcement: their topic lists read whole. */
  const topicListsBehind = new Set<string>()
  const noteHead = (groupId: string, headSeq: number): void => { if (headSeq > (heads.get(groupId) ?? -1)) heads.set(groupId, headSeq) }
  const restoredMembershipReads = new Set<string>()
  const ledger: ChatProjectionLedgerEntry[] = []
  // 调度:`open` = 已折进、还没开跑的那一批(开跑即关批);`inflight` = 在跑/已排队那次的结果;
  // `tail` 把推进串行化(并发推进会让同一个键被两发,违 I2)且永不 reject —— 它只承载次序。
  let open: { batch: ProjectionBatch; snapshot: boolean; signal: AbortSignal; settled: Promise<ChatItem[] | null> } | null = null
  let inflight: Promise<ChatItem[] | null> | null = null
  let tail: Promise<unknown> = Promise.resolve()
  /**
   * 已建立**完整快照**的游标(null = 一次都没成功过)。它是快照那一路的新鲜度戳:
   * 同一游标上再 hydrate 一次是重放 ⇒ 一发都不打;而 null 意味着「键集合本身都还没读到」,
   * 那时任何一次 wake 都要顺带把快照重建起来 —— 增量只认识 journal 命名的键,建不出整张列表。
   */
  let snapshotAt: string | null = null

  /**
   * @@@durable-snapshot — the stored list IS a snapshot at the committed cursor: every operation up to it was either
   * published into those rows before the inbox acknowledged it, or still waits in the inbox and is replayed into
   * `advance`. So the warm start adopts it and only drains `sync_since`; the keyset read is for a list that was never
   * stored. Its rows are published rows, not cells: a conversation the journal touches is read whole before it is
   * re-assembled (`incompleteTouched`). Stored people enter as cells stamped STORED_VALUE_STAMP — a known value whose
   * freshness is unknown, so any operation naming one still reads it.
   */
  const adoptDurable = (cursor: string): void => {
    if (snapshotAt !== null || cursor === '0') return
    const durable = held?.durable?.()
    if (!durable) return
    const people = durable.identities.map(identity => [entityKey('identity', identity.id), { value: identity as unknown as EntityValue, stamp: STORED_VALUE_STAMP }] as const)
    merge(people)
    for (const [key] of people) unpublished.delete(key)
    for (const row of durable.rows) {
      for (const userId of [row.peer_user_id, ...(row.member_user_ids ?? [])]) {
        if (!userId) continue
        let chats = chatsByUser.get(userId)
        if (!chats) chatsByUser.set(userId, chats = new Set())
        chats.add(row.id)
      }
    }
    setRows(shareRows(held?.rows() ?? [], [...durable.rows].sort(compareListRows)))
    snapshotAt = cursor
    log.info({ head: cursor, chats: rows.length }, 'chat projection adopted the stored list')
  }

  /** Conversations a settled key re-assembles whose own cells were never read: read whichever of their chat, my seat,
   * preview and unread is missing — each on its own, so an operation that read the chat and my seat does not leave the
   * row without its preview. */
  const incompleteTouched = (settled: readonly EntityKey[]): EntityKey[] => {
    const missing: EntityKey[] = []
    for (const chatId of touchedChats(settled, userId => chatsByUser.get(userId) ?? [])) {
      for (const key of [entityKey('chat', chatId), entityKey('membership', membershipId(chatId, viewerId)), entityKey('line', chatId)]) {
        if (!cache.has(key)) missing.push(key)
      }
    }
    return missing
  }

  const readers: Record<EntityFamily, FamilyReader> = {
    chat: async (ids, signal) => {
      const { data, error } = await chatDb.from('chats')
        .select('id, public_id, kind, status, name, avatar_url, created_at, next_message_seq, pinned_message_id, source_chat_id, source_message_id')
        .in('id', [...ids]).abortSignal(signal)
      if (error) throw new Error(error.message)
      const found = (data ?? []) as Array<Record<string, unknown> & { id: string }>
      return indexBy(ids, found, (row) => row.id)
    },
    membership: async (ids, signal) => {
      // membership 的键是 <chatId>/<userId>。按 chat 分组成一次 in(),再按键落位。
      const parsed = ids.map((id) => ({ id, ...splitMembershipId(id) }))
      const chatIds = [...new Set(parsed.map((entry) => entry.chatId))]
      const { data, error }: PostgrestSingleResponse<unknown> = await chatDb.rpc('list_conversation_memberships', { p_chat_ids: chatIds }).abortSignal(signal)
      if (error) throw new Error(error.message)
      const found = (data ?? []) as Array<Record<string, unknown> & { chat_id: string; user_id: string }>
      const byKey = new Map<string, unknown>()
      for (const row of found) byKey.set(membershipId(row.chat_id, row.user_id), membershipValue(row))
      // 这一发是按 chat 取的 ⇒ 它已经把这些会话的**全部**成员行拿回来了。把它们一起落位:
      // 丢掉再去问一遍就是白花一发(快照那一路的同伴成员行正是这么来的)。
      // 请求过但没回来的键仍然落 `null` —— 那是它的 tombstone(spec I3)。
      return new Map([...byKey, ...indexExact(ids, byKey)])
    },
    identity: async (ids, signal) => {
      // 身份格里存**完整** DisplayIdentity —— applyFetchedChatList 与各处 identity selector
      // 消费的是那整行;只存 {id,name} 会让「有身份」与「能显示」错开(#4314 的 name='' 陷阱)。
      const before = new Map(ids.map(id => [id, held?.identity(id)]))
      const found = await readDisplayIdentities([...ids], signal)
      const byId = new Map<string, unknown>()
      for (const identity of found) {
        const value = shareObject(held?.identity(identity.id), identity)
        identityReads.set(identity.id, { before: before.get(identity.id), value })
        byId.set(identity.id, value)
      }
      return indexExact(ids, byId)
    },
    presence: async (ids, signal) => {
      const { data, error }: PostgrestSingleResponse<unknown> = await identityDb.rpc('get_agent_presence_batch', { p_agent_user_ids: [...ids] }).abortSignal(signal)
      if (error) throw new Error(error.message)
      const byId = new Map<string, unknown>()
      for (const row of (data ?? []) as Array<Record<string, unknown>>) {
        const id = String(row.agent_user_id ?? row.user_id ?? '')
        if (id) byId.set(id, { id, online: row.is_online === true || row.online === true })
      }
      // presence 缺行 = 不在线,不是「读不到」⇒ 显式投影成 offline,❌ 留 undefined 让 UI 猜。
      return new Map([...ids].map((id) => [id, byId.get(id) ?? { id, online: false }]))
    },
    line: async (ids, signal, onReferenceRead, alongside) => {
      // @@@list-line — list_rows reads exactly these conversations' rows (delivery contract §4): preview, latest seq,
      // my unread, and the channel number they are as of. A conversation I am no longer in returns no row ⇒ tombstone.
      // Its preview row is the same as list_chat_previews' (security invoker: the messages RLS decides what I see).
      const { data, error }: PostgrestSingleResponse<unknown> = await readListRows(ids, signal)
      if (error) throw new Error(error.message)
      const found = (data ?? []) as Array<Record<string, unknown> & { chat?: { id?: unknown }; preview?: Record<string, unknown> | null }>
      const previews = await previewValues(found.map(row => row.preview ?? null), signal, onReferenceRead)
      const byChat = new Map<string, unknown>()
      for (const [index, row] of found.entries()) {
        const value = lineValue({ ...row, chat_id: row.chat?.id }, previews[index]!)
        byChat.set(value.chat_id, value)
        // The same row's conversation and my seat in it: one read for the whole row.
        alongside('chat', value.chat_id, row.chat)
        if (row.membership) alongside('membership', membershipId(value.chat_id, viewerId), membershipValue(row.membership as Record<string, unknown>))
      }
      return indexExact(ids, byChat)
    },
    override: async (ids, signal) => {
      const { data, error } = await identityDb.from('contact_overrides')
        .select('target_kind, target_id, alias').eq('owner_user_id', viewerId).abortSignal(signal)
      if (error) throw new Error(error.message)
      const byId = new Map<string, unknown>()
      for (const row of (data ?? []) as Array<{ target_kind: string; target_id: string; alias: string | null }>) {
        byId.set(row.target_kind === 'group' ? `group/${row.target_id}` : row.target_id, { alias: row.alias })
      }
      return indexExact(ids, byId)
    },
  }

  const identitySnapshot = (): DisplayIdentity[] => {
    const next = [...identitiesById.values()].map(cached => {
      const current = held?.identity(cached.id)
      const read = identityReads.get(cached.id)
      // Stored/unchanged cells have no publication authority over the shared owner.
      // A fresh read loses that authority if another identity arrived during its GET
      // or while its list publication waited for the repository transaction.
      return current && (!read || read.value !== cached || (current !== read.before && current !== read.value))
        ? current : cached
    })
    if (identities && identities.length === next.length && next.every((value, index) => value === identities![index])) return identities
    return identities = Object.freeze(next) as DisplayIdentity[]
  }

  const record = (entry: ChatProjectionLedgerEntry): void => {
    ledger.push(entry)
    if (ledger.length > 200) ledger.shift()
    // 账本 = 这一层的读数出口(#5414 的量法直接读它),不是产品内测试探针。
    if (entry.ok) log.info(entry, 'chat projection advanced')
    else if (entry.aborted) log.warn(entry, 'chat projection cancelled')
    else log.error(entry, 'chat projection failed')
  }

  /**
   * 实体波循环:一波 = 这一轮的**全部批**并行取数(族间并行、同族的批之间也并行)。
   * 闭包深度 ≤ 1 ⇒ 最多两波实体读;超出预算即响亮失败,❌ 不循环补拉(那正是 #5394 的病)。
   * 返回这次花掉的发数 —— 数的是**真发出去的请求**(批数),不是族数:
   * N=200 时 `chat` 一族是 2 发,账本写 1 就是把自己的代价瞒掉了(判据要能看见它)。
   * 引用说明那一发也记进 requests/reference 和 waves;没有引用的会话不多发、不多一波。
   *
   * 失败:把这一波在途的键退回脏位(`releaseWave`)、写一行失败账本、原样抛出。
   * ❌ 不吞、❌ 不重试 —— 重读由下一次 wake 的 `planWave` 自己做到(spec I1/I4 的失败支)。
   */
  const runWaves = async (
    cursor: string,
    signal: AbortSignal,
    context: { trigger: string[]; from: string; requests?: number },
  ): Promise<{ requests: number; keys: EntityKey[] }> => {
    const startedAt = Date.now()
    const requestsByFamily: Record<string, number> = { ...(context.requests ? { keyset: context.requests } : {}) }
    let requests = context.requests ?? 0
    let waves = 0
    const dirtyAtEntry = planner.dirty.size
    let guard = 0
    const failWith = (err: unknown): never => {
      // 判据是 signal 自己的状态,❌ 不是错误文字里有没有 'abort':后者会把服务端某天改了措辞
      // 的真失败误判成取消。
      const aborted = signal.aborted
      record({
        trigger: context.trigger,
        revisions: [context.from, cursor],
        keysDirty: dirtyAtEntry,
        requestsByFamily,
        requests,
        waves,
        ms: Date.now() - startedAt,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        ...(aborted ? { aborted: true } : {}),
      })
      throw err
    }
    for (;;) {
      if (guard++ > 3) failWith(new Error('chat projection did not settle within the bounded wave budget'))
      const planned = planWave(planner, cursor)
      if (planned.groups.size === 0) break
      waves += 1
      // 这一波的在途键 —— 失败时要原样退回脏位,否则单飞表会把它们永久扣住。
      const claimed: EntityKey[] = []
      for (const [family, batches] of planned.groups) {
        for (const batch of batches) for (const id of batch) claimed.push(entityKey(family, id))
      }
      const issued = [...planned.groups.entries()].flatMap(([family, batches]) =>
        batches.map((batch) => [family, batch] as const))
      let referenceReadWave = false
      const carried: CarriedRead[] = []
      planner = planned.next
      let results: ReadonlyArray<readonly [EntityFamily, Map<string, unknown>]>
      try {
        results = await Promise.all(issued.map(async ([family, batch]) => {
          requests += 1
          requestsByFamily[family] = (requestsByFamily[family] ?? 0) + 1
          return [family, await readers[family](batch, signal, () => {
            requests += 1
            requestsByFamily.reference = (requestsByFamily.reference ?? 0) + 1
            if (!referenceReadWave) { referenceReadWave = true; waves += 1 }
          }, (other, id, value) => carried.push([other, id, value]))] as const
        }))
        signal.throwIfAborted()
      } catch (err) {
        planner = releaseWave(planner, claimed)
        return failWith(err)
      }
      const { cells, settled } = projectionWaveCells(results, carried, cursor)
      merge(cells)
      // 请求过但一个批都没提到的键(理论上不该有)也要出在途表,否则它会被永久扣住。
      planner = settleWave(planner, [...settled, ...claimed])
      planner = settleCarriedReads(planner, carried, cursor)

      const missing = [...missingDependencies(cache, viewerId, settled, source.members), ...incompleteTouched(settled)]
      if (missing.length === 0) continue
      const dirty = new Map(planner.dirty)
      for (const key of missing) dirty.set(key, cursor)
      planner = { dirty, inflight: planner.inflight }
    }
    record({
      trigger: context.trigger,
      revisions: [context.from, cursor],
      keysDirty: dirtyAtEntry,
      requestsByFamily,
      requests,
      waves,
      ms: Date.now() - startedAt,
      ok: true,
    })
    return { requests, keys: [...unpublished] }
  }

  /** Settled cells remain pending across superseded/failed batches until a successful publication. */
  const republish = (snapshot = false): ChatItem[] => {
    const next = snapshot
      ? assemble(cache, viewerId).filter(row => !confirmedDeletions.has(row.id))
      : reassemble(rows, touchedChats(unpublished, userId => chatsByUser.get(userId) ?? []), source, viewerId, chatId => !confirmedDeletions.has(chatId))
    setRows(snapshot ? shareRows(held?.rows() ?? rows, next) : next)
    unpublished.clear()
    return rows
  }

  /**
   * 快照的键集合:一次「我的、已发布进收件箱的成员行」的读 —— 那不是某个实体的值,是键集合本身。
   * `inbox_published_at is not null` 是 conversation-data 的既有不变量:没发布的会话不进列表。
   * 键走 `observeKeys` 入脏,与增量共用同一个新鲜度闸(已新鲜的键不入脏 ⇒ 同一游标上重放免费)。
   */
  const observeSnapshotKeys = async (cursor: string, signal: AbortSignal): Promise<void> => {
    const { data, error } = await chatDb.from('active_members')
      .select('chat_id').eq('user_id', viewerId).not('inbox_published_at', 'is', null).abortSignal(signal)
    if (error) throw new Error(error.message)
    const chatIds = [...new Set((data ?? []).map((row) => String((row as { chat_id: unknown }).chat_id)))]
    const keys: EntityKey[] = []
    for (const chatId of chatIds) {
      // 我的成员行 + 那条会话本身 + 它的预览与未读。同伴成员行由 membership 那一发顺带带回,
      // 缺失的身份由闭包补 ⇒ 一共 2 波(spec「输入 1」)。
      keys.push(entityKey('membership', membershipId(chatId, viewerId)))
      for (const family of ['chat', 'line'] as const) keys.push(entityKey(family, chatId))
    }
    // ❌ 不在这里点名 identity(viewerId):闭包本来就会补它,那时它与对端身份**合成同一发**。
    // 提前点名只会让 identity 族被读两次(两波各一次)—— 波数没变,发数白多一个。
    planner = observeKeys(planner, cache, keys, cursor)
  }

  const startBatch = async (): Promise<ChatItem[] | null> => {
    const { batch, snapshot: wantsSnapshot, signal: batchSignal } = open!
    open = null // 开跑即关批
    // 排队期间前一批已经建好了快照 ⇒ 这一批只剩它折进来的增量,连键集合那一读都不必发。
    const isSnapshot = wantsSnapshot && snapshotAt === null
    const trigger = isSnapshot ? [...new Set(['hydrate', ...batch.trigger])] : [...batch.trigger]
    let keysetRequests = 0
    if (isSnapshot) {
      await observeSnapshotKeys(batch.head, batchSignal)
      keysetRequests = 1
    } else if (planner.dirty.size === 0 && unpublished.size === 0) {
      // 排队期间上一批把这些键一起排掉了(共享脏位)⇒ 这一批无事可做。
      log.info({ trigger, head: batch.head }, 'chat projection wake covered')
      return null
    }
    const { keys } = await runWaves(batch.head, batchSignal, { trigger, from: batch.from, requests: keysetRequests })
    // #2548 a group read as archived leaves the list below; say so first, for whoever lists it from another source.
    for (const key of keys) {
      if (!key.startsWith('chat:')) continue
      const chat = cache.get(key)?.value as { kind?: unknown; status?: unknown } | null | undefined
      if (chat?.kind === 'group') noteGroupArchived(key.slice('chat:'.length), chat.status === 'archived')
    }
    await ingestMessages(viewerId, { writes: messageAccessWrites(cache, viewerId, keys), revisions: [] })
    // A newer queued batch owns these unread keys. Publishing this older snapshot
    // would mistake an unobserved conversation for a removed one.
    if ([...planner.dirty.values()].some((stamp) => compareStamp(stamp, batch.head) > 0)) return null
    // 快照成功 ⇒ 这个游标上有了完整快照;失败时 runWaves 已经抛出,这行不会执行(戳不前进)。
    if (isSnapshot) snapshotAt = batch.head
    return isSnapshot ? republish(true) : keys.length > 0 ? republish() : null
  }

  /**
   * 一次推进 = 一批。快照与增量走的是**同一个调度器**:同一时刻至多一次推进在跑
   * (并发推进会让同一个键被两发,违 I2),还没开跑的批把后来的到达折进来(批单飞)。
   * 快照从前自己一条路、不进这个调度器 ⇒ 同一游标被整轮读两遍(实测两行 `trigger:['hydrate']`)。
   */
  const schedule = (arrival: ProjectionBatch, snapshot: boolean, signal: AbortSignal): Promise<ChatItem[] | null> => {
    // 这一批还没开跑 ⇒ 折进它。同一 wake 的 k 类 event、以及同时落进来的 hydrate 走的都是这一支。
    if (open) {
      open.batch = foldBatch(open.batch, arrival)
      open.snapshot = open.snapshot || snapshot
      return open.settled
    }
    // 脏位空 ⇒ 这批命名的键都已被一次更新的读覆盖:一发都不打(head 去重)。在途时交回在途那发 ——
    // 它成功之前这一批不该被确认。「0 发」写自己那一行,不混进推进行的计数里(沉默不是读数)。
    // ⚠️ 快照不能走这个判据:它的键还没读到,脏位空只说明「还不知道要读什么」。
    if (!snapshot && planner.dirty.size === 0 && unpublished.size === 0) {
      if (inflight) return inflight
      log.info({ trigger: arrival.trigger, head: arrival.head }, 'chat projection wake covered')
      return Promise.resolve(null)
    }
    const settled = tail.then(startBatch, startBatch)
    open = { batch: arrival, snapshot, signal, settled }
    inflight = settled
    // tail 消费掉失败(不留 unhandled rejection),但失败照样原样交给每个折进这一批的调用方。
    const clear = () => { if (inflight === settled) inflight = null }
    tail = settled.then(clear, clear)
    return settled
  }

  const owner: ChatProjection = {
    async confirmPersonalHiding(receipt, signal = new AbortController().signal) {
      signal.throwIfAborted()
      assertRevision(receipt.account_revision, 'hide receipt')
      const key = entityKey('membership', membershipId(receipt.chat_id, viewerId))
      const current = cache.get(key)
      if (!receipt.cleared_at) {
        const index = rows.findIndex(row => row.id === receipt.chat_id)
        if (index !== -1) {
          const row = rows[index]!
          // The committed receipt covers personal visibility. The journal still owns the rest of the membership row.
          const newer = current?.value && compareStamp(current.stamp, receipt.account_revision) >= 0
          const confirmed = mergeConversationVisibility(row, {
            conversation_hidden_at: newer ? (current.value as MembershipValue).conversation_hidden_at ?? null : receipt.hidden_at,
            conversation_visibility_revision: newer ? current.stamp : receipt.account_revision,
          })
          if (confirmed !== row) setRows(rows.map(item => item === row ? confirmed : item))
          return rows
        }
      }
      // A clear receipt revokes retained bytes before any further IO.
      if (current?.value && receipt.cleared_at) {
        merge([[key, { stamp: receipt.account_revision,
          value: { ...current.value, conversation_hidden_at: receipt.hidden_at, ...(receipt.cleared_at ? { conversation_cleared_at: receipt.cleared_at } : {}) } }]])
        if (receipt.cleared_at) await ingestMessages(viewerId, { writes: messageAccessWrites(cache, viewerId, [key]), revisions: [] })
        return republish()
      }
      // A conversation not in the list: my seat's hidden time reaches the list on user: (self hidden), which reads the
      // row if this list does not hold my seat.
      return rows
    },
    confirmPersonalDeletion({ chat_id, deleted_at }) {
      confirmedDeletions.set(chat_id, deleted_at)
      setRows(rows.filter(row => row.id !== chat_id))
    },
    async hydrate(cursor, signal) {
      assertRevision(cursor, 'projection cursor')
      adoptDurable(cursor)
      // A snapshot exists ⇒ the journal keeps it current (`advance`); a refresh reads nothing, at any cursor.
      // 从前游标一动,每次 `loadChats()` 都整轮重读一遍(O(会话+成员)),而那一段正是 journal 已经在追的。
      if (snapshotAt !== null) {
        log.info({ trigger: ['hydrate'], head: cursor, snapshotAt }, 'chat projection snapshot covered')
        return rows
      }
      let next = await schedule({ head: cursor, from: cursor, trigger: ['hydrate'] }, true, signal)
      // Reuse the queued revision work; do not return a partial cold list or start a retry.
      while (next === null && inflight) next = await inflight
      return next ?? rows
    },

    async advance(operations, cursor, signal) {
      assertRevision(cursor, 'projection cursor')
      adoptDurable(cursor)
      // observe 是幂等的:已新鲜的键、以及在途那发的戳已 ≥ 本 operation 的键,都**不入脏**。
      planner = observe(planner, cache, operations)
      const arrival: ProjectionBatch = {
        head: cursor,
        from: operations.length > 0 ? operations[0]!.revision : cursor,
        trigger: [...new Set(operations.map((operation) => operation.event))],
      }
      // 一次完整快照都还没成立(冷启那一发失败过)⇒ 这次 wake 顺带把它重建起来。
      // 增量只认识 journal 命名的那几个键,建不出整张列表;❌ 不是重试循环,是「缺快照」这个状态本身。
      return schedule(arrival, snapshotAt === null, signal)
    },

    async applyChannel(events, cursor, signal) {
      assertRevision(cursor, 'projection cursor')
      adoptDurable(cursor)
      // The preview the server computed for each event that carries one; the reference lines it names are read here.
      const previews = await previewValues(events.map(event => event.kind === 'news' || event.kind === 'call' || event.kind === 'sent' ? event.preview : null), signal)
      signal.throwIfAborted()
      const reread = new Set<string>()
      const line = (chatId: string): LineValue | null => (cache.get(entityKey('line', chatId))?.value as LineValue | null | undefined) ?? null
      const kindOf = (chatId: string) => (cache.get(entityKey('chat', chatId))?.value as { kind?: unknown } | null | undefined)?.kind
      // @@@head-gap — every line under one group (the group's and its topics') is as of that group's head channel.
      const groupLines = (groupId: string): string[] => [groupId, ...[...cache].flatMap(([key, cell]) => {
        const { family, id } = splitKey(key)
        return family === 'chat' && (cell.value as { source_chat_id?: unknown } | null)?.source_chat_id === groupId ? [id] : []
      })]
      const write = (chatId: string, value: LineValue): void => {
        const key = entityKey('line', chatId)
        const current = cache.get(key)!
        if (current.value === value) return
        // Derived from the current value, so it replaces it; the order join is for a read arriving later (@@@list-order).
        cache.set(key, { value: value as unknown as Cell['value'], stamp: current.stamp })
        unpublished.add(key)
      }
      for (const [index, event] of events.entries()) {
        if (event.kind === 'reread') {
          // A message deleted or recalled at `seq`: a row that read past it, and does not show it, stays as it is.
          if (event.seq !== undefined && event.chat_ids.length === 1 && !reread.has(event.chat_ids[0]!)) {
            const id = event.chat_ids[0]!
            const seat = cache.get(entityKey('membership', membershipId(id, viewerId)))?.value as MembershipValue | null | undefined
            const shown = line(id)?.preview
            if (seat && shown && event.seq <= seat.last_read_seq && shown.seq != null && shown.seq !== event.seq) continue
          }
          for (const id of event.chat_ids) reread.add(id)
          continue
        }
        if (event.kind === 'reread_group') { for (const id of groupLines(event.group_id)) reread.add(id); topicListsBehind.add(event.group_id); continue }
        if (event.kind === 'seat') {
          // My seat as of the event's version: written in place, no read.
          const key = entityKey('membership', membershipId(event.chat_id, viewerId))
          const current = cache.get(key)
          const seat = current?.value as MembershipValue | null | undefined
          if (!current || !seat) { reread.add(event.chat_id); continue }
          if (event.version !== null && event.version < seat.version) continue
          // My activity has its own revision; an older one than the seat holds changes nothing.
          const activity = event.activity && (seat.native_personal_activity_revision === undefined
            || BigInt(event.activity.revision) > BigInt(seat.native_personal_activity_revision)) ? event.activity : null
          const next: MembershipValue = { ...seat, ...(event.version === null ? {} : { version: event.version }),
            ...(event.is_pinned === undefined ? {} : { is_pinned: event.is_pinned }),
            ...(event.notification_level === undefined ? {} : { notification_level: event.notification_level as MembershipValue['notification_level'] }),
            ...(event.conversation_hidden_at === undefined ? {} : { conversation_hidden_at: event.conversation_hidden_at }),
            ...(activity ? { native_personal_activity_at: activity.at, native_personal_activity_revision: activity.revision } : {}) }
          cache.set(key, { value: next as unknown as Cell['value'], stamp: current.stamp })
          membersByChat.get(event.chat_id)?.set(viewerId, next)
          unpublished.add(key)
          continue
        }
        if (event.kind === 'head_gap') {
          const known = heads.get(event.group_id)
          if (known === undefined || event.head_seq > known + 1) {
            for (const id of groupLines(event.group_id)) reread.add(id)
            topicListsBehind.add(event.group_id)
          }
          noteHead(event.group_id, event.head_seq)
          continue
        }
        if (event.kind === 'read') {
          // My read is my seat's cursor too, at the seat's version: the row's read tuple comes from the seat, and a
          // local read the seat has not reached is kept over the row (mergeFetchedChatsPreservingActiveLocal).
          const key = entityKey('membership', membershipId(event.chat_id, viewerId))
          const current = cache.get(key)
          const seat = current?.value as MembershipValue | null | undefined
          if (current && seat && event.version > seat.version) {
            const next: MembershipValue = { ...seat, version: event.version, last_read_seq: Math.max(seat.last_read_seq, event.last_read_seq) }
            cache.set(key, { value: next as unknown as Cell['value'], stamp: current.stamp })
            membersByChat.get(event.chat_id)?.set(viewerId, next)
            unpublished.add(key)
          }
        }
        const state = line(event.chat_id)
        // A topic of my group I hold no seat in has no line of mine (read, and absent): its messages are the group's topic
        // list's alone (@@@topic-lines); a seat of mine there comes as that topic's row.
        if (!state && event.kind === 'news' && event.topic_of && cache.get(entityKey('line', event.chat_id))?.value === null) continue
        if (!state || reread.has(event.chat_id)) { reread.add(event.chat_id); continue }
        if (event.kind === 'read') {
          // Read to the newest message I can see ⇒ nothing is unread; short of it the read decides what is left (one
          // list_rows). latest_seq is only an upper bound (it counts whispers I cannot see), so the newest I can see is
          // what the row shows (its preview is the newest visible message) or the last event it counted.
          const seen = Math.max(state.preview?.seq ?? (state.origin === 'event' ? 0 : state.latest_seq), state.origin === 'event' ? state.seen_seq : 0)
          if (event.last_read_seq < seen) { reread.add(event.chat_id); continue }
          if (!state.first_unread && state.calls === 0 && event.last_read_seq <= state.seen_seq) continue
          write(event.chat_id, { ...state, first_unread: null, calls: 0, first_call: null, latest_call: null,
            seen_seq: Math.max(state.seen_seq, event.last_read_seq) })
          continue
        }
        const direct = kindOf(event.chat_id) === 'dm'
        // My agent's message for me in a group or topic also comes as its head; only a direct conversation's is news here.
        if (event.kind === 'sent' && !direct) continue
        if (event.kind === 'sent' && !event.preview) throw new Error('a direct conversation\'s sent event requires its preview')
        const at = { message_id: event.message_id, seq: event.seq }
        // A direct conversation is ordered by its latest seq; a call in a group does not move the group's channel.
        const order = event.kind === 'news' ? event.order : direct ? event.seq : state.order
        if (event.kind !== 'sent' && event.preview.send_group_id && event.seq > state.seen_seq &&
          (event.kind === 'call' || event.calls_me)) {
          // Separate files in one send share a badge unit, even across a partial read.
          reread.add(event.chat_id)
          continue
        }
        let next = applyAttention(state, event.kind === 'call' ? { order, ...at, mine: false, call: event.explicit ? 'explicit' : 'peer' }
          : event.kind === 'sent' ? { order, ...at, mine: true, call: null }
            : { order, ...at, mine: event.mine, call: event.calls_me ? 'explicit' : null })
        // Group and topic previews come only from their head channel; a direct conversation's also from its calls.
        const explicit = event.kind === 'call' ? event.explicit : event.kind === 'news' && event.calls_me && !event.mine
        if (explicit && event.seq > state.seen_seq && event.preview) {
          next = { ...next, latest_call: readCallPreview({ ...event.preview, message_id: event.message_id }, event.chat_id) }
        }
        const preview = event.kind === 'news' || direct ? previews[index] : null
        if (preview && event.seq > next.latest_seq) next = { ...next, preview, latest_seq: event.seq }
        write(event.chat_id, next)
      }
      if (reread.size > 0) {
        // The row whole in one read: list_rows carries the line, the conversation (a rename, an archive, a pinned message)
        // and my seat. A conversation with no seat known yet (joined on my channel) also reads its seats in the same wave:
        // the peer's seat is what makes it a direct conversation's row. Read a wave later, the peer and the alias fell in
        // waves three and four, past the budget.
        const dirty = new Map(planner.dirty)
        for (const id of reread) {
          dirty.set(entityKey('line', id), cursor)
          if (!membersByChat.get(id)?.size) dirty.set(entityKey('membership', membershipId(id, viewerId)), cursor)
        }
        planner = { dirty, inflight: planner.inflight }
      }
      // Already trusted rows can publish independently of another conversation's repair.
      if (reread.size === 0 && snapshotAt !== null && (planner.dirty.size || planner.inflight.size)
        && events.every(event => event.kind === 'head_gap' || event.kind === 'news' || event.kind === 'call')) {
        const changed = new Set(events.flatMap(event => event.kind === 'news' || event.kind === 'call' ? [event.chat_id] : []))
        const pending = touchedChats([...planner.dirty.keys(), ...planner.inflight.keys()], user => chatsByUser.get(user) ?? [])
        if (changed.size && [...changed].every(id => !pending.has(id) && rows.some(row => row.id === id))) {
          setRows(reassemble(rows, changed, source, viewerId, id => !confirmedDeletions.has(id)))
          for (const id of changed) unpublished.delete(entityKey('line', id))
          return rows
        }
      }
      return schedule({ head: cursor, from: cursor, trigger: ['channel'] }, snapshotAt === null, signal)
    },

    readRestoredLayoutMemberships(chatIds, cursor, signal) {
      assertRevision(cursor, 'restored layout cursor')
      const candidates = [...new Set(chatIds)].filter(id => !restoredMembershipReads.has(id))
      for (const id of candidates) restoredMembershipReads.add(id)
      if (candidates.length === 0) return Promise.resolve(null)
      // Share the owner's serialization and family reader, but not the journal's dirty/retry queue.
      const read = async (): Promise<ChatItem[] | null> => {
        signal.throwIfAborted()
        const ids = candidates.map(id => membershipId(id, viewerId)).filter(id => !cache.has(entityKey('membership', id)))
        // The conversation row too: one archived while this app was closed (a closed topic) is gone for everyone.
        const chatIds = candidates.filter(id => !cache.has(entityKey('chat', id)))
        if (ids.length === 0 && chatIds.length === 0) return null
        const batches = batchFamilyKeys('membership', ids), chatBatches = batchFamilyKeys('chat', chatIds), startedAt = Date.now()
        const facts = { trigger: ['restored-layout'], revisions: [cursor, cursor] as [string, string], keysDirty: ids.length + chatIds.length,
          requestsByFamily: { membership: batches.length, chat: chatBatches.length }, requests: batches.length + chatBatches.length, waves: 1 }
        try {
          const [reads, chatReads] = await Promise.all([
            Promise.all(batches.map(batch => readers.membership(batch, signal, () => {}, () => {}))),
            Promise.all(chatBatches.map(batch => readers.chat(batch, signal, () => {}, () => {}))),
          ])
          signal.throwIfAborted()
          const cells = [...batches.flatMap((batch, index) => batch.map(id => {
            const value = (reads[index]!.get(id) ?? null) as Cell['value']
            const observed = (value as MembershipValue | null)?.personal_state_observed_revision
            if (observed) assertRevision(observed, 'restored membership observation')
            return [entityKey('membership', id), { value, stamp: observed && compareStamp(observed, cursor) > 0 ? observed : cursor }] as const
          })), ...chatBatches.flatMap((batch, index) => batch.map(id =>
            [entityKey('chat', id), { value: (chatReads[index]!.get(id) ?? null) as Cell['value'], stamp: cursor }] as const))]
          merge(cells)
          // These reads only settle removal authority; a live row's other cells may still be unread.
          for (const [key] of cells) unpublished.delete(key)
          setRows(rows.filter(row => !owner.isConversationDeleted(row.id) && !owner.isMembershipRevoked(row.id) && !owner.isConversationArchived(row.id)))
          record({ ...facts, ms: Date.now() - startedAt, ok: true })
          return rows
        } catch (error) {
          record({ ...facts, ms: Date.now() - startedAt, ok: false, error: String(error), ...(signal.aborted ? { aborted: true } : {}) })
          throw error
        }
      }
      const pending = tail.then(read, read)
      tail = pending.then(() => {}, () => {})
      return pending
    },

    current: () => rows,
    identities: identitySnapshot,
    isMembershipRevoked(chatId) {
      const cell = cache.get(entityKey('membership', membershipId(chatId, viewerId)))
      // 从没读过这个键 ⇒ false。沉默是仪器还没读到,不是阴性读数(铁律 2)。
      return !!cell && cell.value === null
    },
    memberReadSeqs(chatId) {
      const members = membersByChat.get(chatId)
      if (!members) return undefined
      return Object.fromEntries([...members].filter(([userId]) => userId !== viewerId).map(([userId, member]) => [userId, member.last_read_seq]))
    },
    isConversationArchived(chatId) {
      return (cache.get(entityKey('chat', chatId))?.value as { status?: unknown } | null | undefined)?.status === 'archived'
    },
    isConversationDeleted(chatId) {
      if (confirmedDeletions.has(chatId)) return true
      const cell = cache.get(entityKey('membership', membershipId(chatId, viewerId)))
      return !!cell?.value && typeof (cell.value as { conversation_deleted_at?: unknown }).conversation_deleted_at === 'string'
    },
    ledger: () => ledger,
    attach({ subscribe, cursor, signal, publish, topics }) {
      const groups = (list: readonly ChatItem[]) => list.flatMap(row => row.kind === 'group' ? [row.id] : [])
      const published = async (next: ChatItem[] | null) => {
        if (next === null) return // 键已新鲜 ⇒ 零发、零重绘(spec I3/I6)
        await publish(next)
      }
      // @@@topic-lines — after the rows are published, what the same events mean for the groups' topic lists (and, a
      // message gone, for whatever shows it elsewhere: @@@message-gone).
      const announceTopicLines = (events: readonly LineEvent[]) => {
        for (const event of events) {
          if (event.kind === 'news' && event.topic_of) announceTopicLineChange(viewerId, event.topic_of, { kind: 'message', topicId: event.chat_id,
            messageId: event.message_id, createdAt: String(event.preview.created_at ?? '') })
          else if (event.kind === 'reread' && event.topic_of) for (const id of event.chat_ids) announceTopicLineChange(viewerId, event.topic_of, { kind: 'row', topicId: id })
          if (event.kind === 'reread') for (const id of event.chat_ids) announceMessageGone(id, event.seq)
        }
        for (const groupId of topicListsBehind) announceTopicLineChange(viewerId, groupId, { kind: 'all' })
        topicListsBehind.clear()
      }
      const channels = attachListChannels(viewerId, topics, (events, arrivals) => {
        // @@@message-arrivals — announced once the rows they change are published.
        owner.applyChannel(events, cursor(), signal()).then(published).then(() => {
          announceMessageArrivals(viewerId, arrivals)
          announceTopicLines(events)
        }).catch((error: unknown) => {
          if (signal().aborted) return
          log.error({ events: events.map(event => event.kind), error: String(error) }, 'list channel events failed')
        })
      }, () => rows.flatMap(row => row.kind === 'dm' ? [row.id] : []), () => rows.map(row => row.id))
      followRows = next => channels.groups(groups(next))
      followRows(rows)
      // The same user: channel carries what only I see of a message's content (@@@my-copies): into the store.
      const copies = attachMyCopies(viewerId, topics, writes => ingestMessages(viewerId, { writes, revisions: [] }))
      const stop = subscribe(PROJECTED_REVISION_EVENTS, async (operations) => {
        await published(await owner.advance(toProjectionOperations(operations), cursor(), signal()))
      })
      return () => { followRows = null; stop(); channels.stop(); copies() }
    },
    reset() {
      forgetArchivedGroups()
      confirmedDeletions.clear()
      heads.clear()
      topicListsBehind.clear()
      restoredMembershipReads.clear()
      cache = new Map()
      membersByChat.clear()
      chatsByUser.clear()
      unpublished.clear()
      identitiesById.clear()
      identityReads.clear()
      identities = undefined
      planner = EMPTY_PLANNER
      setRows([])
      ledger.length = 0
      open = null
      inflight = null
      tail = Promise.resolve()
      snapshotAt = null
    },
  }
  return owner
}

type CarriedRead = readonly [EntityFamily, string, unknown]

function projectionWaveCells(
  results: ReadonlyArray<readonly [EntityFamily, Map<string, unknown>]>,
  carried: readonly CarriedRead[],
  cursor: string,
) {
  const cells: Array<readonly [EntityKey, Cell]> = []
  const settled: EntityKey[] = []
  for (const [family, byId] of [...results, ...carried.map(([family, id, value]) => [family, new Map([[id, value]])] as const)]) {
    for (const [id, value] of byId) {
      const key = entityKey(family, id)
      // A read can observe a personal action newer than the wake requesting
      // it. Preserve that authority against a delayed older receipt.
      const observed = family === 'membership' ? (value as MembershipValue | null)?.personal_state_observed_revision : undefined
      if (observed) assertRevision(observed, 'personal membership observation')
      const stamp = observed && compareStamp(observed, cursor) > 0 ? observed : cursor
      cells.push([key, { value: (value ?? null) as Cell['value'], stamp }])
      settled.push(key)
    }
  }
  return { cells, settled }
}

function settleCarriedReads(planner: PlannerState, carried: readonly CarriedRead[], cursor: string): PlannerState {
  if (carried.length === 0) return planner
  // A carried value read at this cursor covers its key's dirty mark as a read of its own would.
  const dirty = new Map(planner.dirty)
  for (const [family, id] of carried) {
    const key = entityKey(family, id), needed = dirty.get(key)
    if (needed && compareStamp(needed, cursor) <= 0) dirty.delete(key)
  }
  return { dirty, inflight: planner.inflight }
}

export function membershipValue(row: Record<string, unknown>): Record<string, unknown> {
  return {
    chat_id: String(row.chat_id),
    user_id: String(row.user_id),
    last_read_seq: Number(row.last_read_seq ?? 0),
    version: Number(row.version ?? 0),
    notification_level: (row.notification_level ?? 'all') as NotificationLevel,
    is_pinned: row.is_pinned === true,
    updated_at: String(row.updated_at ?? ''),
    joined_at: String(row.joined_at ?? row.updated_at ?? ''),
    inbox_published: row.inbox_published_at != null,
    conversation_deleted_at: typeof row.conversation_deleted_at === 'string' ? row.conversation_deleted_at : null,
    conversation_hidden_at: typeof row.conversation_hidden_at === 'string' ? row.conversation_hidden_at : null,
    conversation_cleared_at: typeof row.conversation_cleared_at === 'string' ? row.conversation_cleared_at : null,
    native_personal_activity_at: typeof row.native_personal_activity_at === 'string' ? row.native_personal_activity_at : null,
    native_personal_activity_revision: typeof row.native_personal_activity_revision === 'string' ? row.native_personal_activity_revision : undefined,
    personal_state_observed_revision: typeof row.personal_state_observed_revision === 'string' ? row.personal_state_observed_revision : undefined,
    historical_only: row.historical_only === true,
    role: typeof row.role === 'string' ? (row.role as GroupMemberRole) : null,
  }
}

/** One conversation's list line, as list_rows (nested positions) and sync_snapshot's attention (flat columns) give it. */
export function lineValue(row: Record<string, unknown>, preview: PreviewValue | null): LineValue {
  const chatId = row.chat_id
  if (typeof chatId !== 'string' || !chatId) throw new Error('unread row has no chat_id')
  // list_rows and sync_snapshot attention give a position the same way: {message_id, seq} or null.
  const position = (value: unknown, field: string): ChatMessagePosition | null => {
    if (value === null) return null
    const at = value && typeof value === 'object' ? value as { message_id?: unknown; seq?: unknown } : {}
    if (typeof at.message_id !== 'string' || typeof at.seq !== 'number' || !Number.isInteger(at.seq) || at.seq < 1) {
      throw new Error(`unread row for ${chatId} has a malformed ${field}`)
    }
    return { message_id: at.message_id, seq: at.seq }
  }
  const count = (value: unknown, field: string, nullable = false): number | null => {
    const number = typeof value === 'string' ? Number(value) : value
    if (nullable && number == null) return null
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 0) throw new Error(`unread row for ${chatId} has no ${field}`)
    return number
  }
  const calls = count(row.calls, 'calls')!
  const latest = count(row.latest_seq, 'latest_seq')!
  const head = count(row.head_seq, 'head_seq', true)
  return {
    chat_id: chatId,
    first_unread: position(row.first_unread, 'first_unread'),
    calls,
    first_call: position(row.first_call, 'first_call'),
    ...(row.latest_call === undefined ? {} : { latest_call: readCallPreview(row.latest_call, chatId) }),
    preview, latest_seq: latest, order: head ?? latest, seen_seq: latest, origin: 'read',
  }
}

/**
 * The preview line of each list_chat_previews-shaped row (null = nothing visible): what list_rows, sync_snapshot and the
 * head event carry. A message still waiting for an agent to take it is not a preview (its bubble says so).
 */
export async function previewValues(
  rows: ReadonlyArray<Record<string, unknown> | null>, signal?: AbortSignal, onReferenceRead?: () => void,
): Promise<Array<PreviewValue | null>> {
  // No time = no visible message: no preview (❌ String(null) as a date — the list assembler parses it).
  const shown = rows.map(row => row && row.created_at != null && !isPendingDelivery(row as Parameters<typeof isPendingDelivery>[0]) ? row : null)
  const lines = await messagePreviewLines(shown.flatMap(row => row ? [{
    preview: typeof row.preview === 'string' ? row.preview : null,
    source: typeof row.preview_source === 'string' ? row.preview_source : null,
  }] : []), signal, onReferenceRead)
  let next = 0
  return shown.map(row => {
    if (!row) return null
    const line = lines[next++]
    return {
      chat_id: String(row.chat_id),
      created_at: String(row.created_at),
      // Only a row that quotes has its source: the quote is replaced by its summary first, then cut.
      preview: sendGroupPreview(row.send_group_size as number | null | undefined) ?? (line == null ? null : composerCardLine(line)),
      // A system row as the last message: the list says it in the viewer's language (systemNotice.ts).
      notice: parseSystemNotice(row as Parameters<typeof parseSystemNotice>[0]),
      seq: typeof row.seq === 'number' ? row.seq : null,
    }
  })
}

/** 请求过的键一律落位:读到 = 值,没读到 = null(tombstone,spec I3)。 */
function indexBy<T>(ids: readonly string[], rows: readonly T[], id: (row: T) => string): Map<string, unknown> {
  const byId = new Map<string, unknown>()
  for (const row of rows) byId.set(id(row), row)
  return indexExact(ids, byId)
}

function indexExact(ids: readonly string[], byId: Map<string, unknown>): Map<string, unknown> {
  return new Map([...ids].map((id) => [id, byId.get(id) ?? null]))
}

/**
 * 广播里的 revision。⚠️ `jsonb_build_object('revision', …)` 让 BIGINT 变成 JSON **number**,
 * 而 revision 穿边界必须是十进制字符串(realtime-catchup 的既有不变量)。
 * 所以:字符串直接用;number 只在**安全整数**范围内接受,越界即视为「head 未知」,
 * 退回补拉 —— ❌ 不静默截断精度。服务端改成发字符串后这一支自然消失。
 */
export function parseWakeHead(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const revision = (payload as { revision?: unknown }).revision
  if (typeof revision === 'string' && /^(0|[1-9]\d*)$/.test(revision)) return revision
  if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0) return String(revision)
  return null
}
