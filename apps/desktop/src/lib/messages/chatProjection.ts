// @@@chat-projection — 投影的取数与账本(合同的 IO 那一半)。
//
// 代数在 chatProjectionAlgebra.ts(纯函数,性质测试直接驱动它)。本文件是那份代数的
// **唯一属主**:它独占缓存 C、游标、单飞表、脏位与 assemble,并且是实体族读函数的唯一调用点
// (spec I7)。其它组件只读 `subscribe` 出来的 ChatItem[]。
//
// 快照与增量走**同一条**取数路径,区别只在这一轮的键从哪来(spec「输入」):
// - **快照**(`hydrate`)= 一次整表读(my_list 不带 id,@@@whole-list)填满列表的格,
//   行里点名而缓存里没有的(人)再走同一套族读 ⇒ ≤2 波。
// - **增量**(`advance`)= journal 命名哪个实体就只读那个实体 ⇒ ≤2 波实体读(I5)。
//   预览里有块引用时,另读一次引用说明(有上界,走看的人自己的 RLS),发数与波数照记进同一本账。
// 渲染层会话列表的云端取数只有这一条路(I7):恢复布局点名的会话也是按 id 走 `applyChannel` 的 reread
// (@@@restored-layout)。从前冷启另走 `chatListLoader` 的 8 波串行链,那就是第二个属主在原地 —— #3271 的病只治了增量那一半。

import { readCallPreview } from '../listCallPreview'
import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import type { ChatItem, ChatMessagePosition, GroupMemberRole, NotificationLevel } from '@gugu/core/shared/types/chat'
import { isPendingDelivery, parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import {
  assemble,
  compareListRows,
  reassemble,
  touchedChats,
  type AssembleSource,
  type EntityValue,
  type ChatValue,
  type MembershipValue,
  type RosterSeat,
  type RosterValue,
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
  type ReadFamily,
  type LineValue,
  type PreviewValue,
  aliasKey,
} from '../chatProjectionAlgebra'
import { readAliasChange, readIdentityRemoval, readRevisionResourceKey } from '../accountRevisionOperations'
import { ACCOUNT_REVISION_CURSOR_KEY, type AccountRevisionOperation } from '../accountRevisionRuntime'
import {
  type AccountRevisionEvent,
  type AccountRevisionListener,
  type AccountRevisionResync,
} from '../accountRevisionCoordinator'
import { imSelectors, type AccountImRepository } from '../imRepository'
import { readDisplayIdentities } from '../identityReadAdapter'
import { cellsToWrite, identityFromRow, profileFromRow, type Identity, type Profile } from '../displayIdentity'
import { rendererLogger } from '../log'
import { chatDb } from '../supabase'
import { composerCardLine } from '../composerCardCopy'
import { ingestMessages } from '../messageIngest'
import { messageAccessWrites } from './messageAccessWrites'
import { forgetArchivedGroups, noteGroupArchived } from '../archivedGroupsRead'
import { messagePreviewLines } from '../messagePreviews'
import { applyAttention } from '../listRowAttention'
import { attachListChannels, listVersion, type LineEvent, type PushedArrival, type TopicPort } from '../listChannels'
import { announceMessageArrivals } from '../messageArrivals'
import type { MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import { announceRosterCells, announceRosterChanges, bindRosterCells, rosterChanges, type RosterChange } from '../rosterChanges'
import { subscribeRoomChanges } from '../roomChanges'
import { announceTopicLineChange } from '../topicLineChanges'
import { announceMessageGone } from '../messageGone'
import { attachMyCopies } from '../conversationChannel'
import { createReadClock } from '../connection/readClock'
import { onBack, onChannel, onWave } from '../connection/connectionOwner'
import { userChannel } from '../chatChannelNames'

const log = rendererLogger('chat/projection')
/** A stored value adopted at warm start: known, freshness unknown — older than any revision, so an operation naming it reads it. */
const STORED_VALUE_STAMP = '0'

/**
 * 一族一批的读函数:`ids` 已经是 `planWave` 切好的**有界批**(`FAMILY_BATCH_KEYS`),
 * 所以这里 ❌ 不再自己分批 —— 请求形状的上界只有一个属主,读函数只管把一批发出去。
 * 批间与族间都并行 ⇒ 波数仍是串行深度,发数是 `Σ ⌈键/K⌉`。
 */
/** `alongside`: a value of another family the same response carried (my_list' conversation and my seat); it settles
 * in this wave as if read, so the same row is not read twice. */
type FamilyReader = (ids: readonly string[], signal: AbortSignal, onExtraRead: (family?: 'reference', depth?: number) => void,
  alongside: (family: EntityFamily, id: string, value: unknown) => void) => Promise<Map<string, unknown>>

type ChatProjectionLedgerEntry = {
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
  /**
   * 快照:先采用本地已存的列表(@@@durable-snapshot,零发);本地没有完整列表时才一次整表读(@@@whole-list)
   * → 缺的人走**与增量同一套**族读与 assemble ⇒ ≤2 波。快照成立之后再调只返回当前行,追新是 journal 的事。
   * 没有第二条拉取路(I7),也没有第二份装配逻辑。
   */
  hydrate: (cursor: string, signal: AbortSignal) => Promise<ChatItem[]>
  /** 把一批 operation 折进**当前这一批推进**,返回那次推进的结果(未产生变化时 null)。 */
  advance: (operations: readonly ProjectionOperation[], cursor: string, signal: AbortSignal) => Promise<ChatItem[] | null>
  /**
   * Channel events for list lines (listChannels): each is applied to the line it names in place, or names that line
   * for a my_list re-read (no line read yet, a read that does not reach the tail, a head_seq gap, `row`). Runs in
   * the same scheduler as `advance`; returns that run's rows (null when nothing changed).
   */
  applyChannel: (events: readonly LineEvent[], cursor: string, signal: AbortSignal) => Promise<ChatItem[] | null>
  /**
   * @@@whole-answer — the account revision a whole list read (@@@whole-list) is as of: the account log's cursor moves
   * there. `again: true` is the read of this return, whoever asks for it first; `again: false` takes one already made or
   * on its way. Answers once a read succeeds (a failed one is the snapshot clock's to repeat); rejects only on abort.
   */
  readWhole: (cursor: string, signal: AbortSignal, again: boolean) => Promise<string>
  /** 接到 revision 派发上:认领哪些 event、payload 怎么变成键、批怎么合成,全在本域(I7)。 */
  attach: (attachment: ChatProjectionAttachment) => () => void
  /** The rows a restored layout names and the list holds none for, read by id through `applyChannel` (@@@restored-layout). */
  readRestoredLayoutMemberships: (chatIds: readonly string[], cursor: string, signal: AbortSignal) => Promise<ChatItem[] | null>
  current: () => ChatItem[]
  /** The rows are the whole list (read, or adopted from the stored one), not only conversations read one by one. */
  holdsWhole: () => boolean
  /** 已投影出的身份 —— 交给 applyFetchedChatList,与行**一起**登记(#4314)。 */
  identities: () => Identity[]
  /** The rooms' rosters held (@@@roster-cell): stored beside the list, where every surface reads seats. */
  rosters: () => ReadonlyMap<string, RosterValue>
  /**
   * 「我在这条会话里的成员行**权威地不存在**」。
   * 这是撤销当前选中的判据(#4314):一个具体实体的权威读数,而不是从整表缺席反推 ——
   * 缺席在乐观行与投影滞后时会误伤,tombstone 不会。**从没读过**这个键时返回 false:
   * 沉默是仪器还没读到,不是阴性读数。
   */
  isMembershipRevoked: (chatId: string) => boolean
  /** Personal list deletion is authoritative without revoking the retained membership. */
  isConversationDeleted: (chatId: string) => boolean
  /** The conversation itself read as archived (a closed topic, a dissolved group), by anyone: it is gone for everyone. */
  isConversationArchived: (chatId: string) => boolean
  ledger: () => readonly ChatProjectionLedgerEntry[]
  reset: () => void
}

/** store 交给投影的四件事:怎么认领、游标从哪读、用哪个 signal、行怎么发布。 */
export type ChatProjectionAttachment = {
  subscribe: (events: readonly AccountRevisionEvent[], listener: AccountRevisionListener, resync: AccountRevisionResync) => () => void
  cursor: () => string
  signal: () => AbortSignal
  publish: (rows: ChatItem[]) => Promise<void>
  /** The private realtime topics the list channels ride on (realtimeChannel subscribePrivateTopic). */
  topics: TopicPort<unknown>
}

/** 会话域的 event —— 它们的 payload 带 chat_id;其余只带实体 id。 */
// A list row's preview, order and unread come from the chat channels (listChannels, delivery contract §3), not from
// the account stream: messages, reactions and read positions are not claimed here.
// Who sits in a room is its roster cell, moved by the group's head `roster` and a topic's `row` (@@@roster-changes); my own
// seat comes on my channel: `chat_members_changed` is not read here.
const CHAT_SCOPED_EVENTS = [
  'chat_meta_changed',
] as const satisfies readonly AccountRevisionEvent[]

/**
 * 投影认领的 event。⚠️ presence 不在其中:在线状态的属主是 agentPresenceStore,
 * `ChatItem` 里也没有在线字段 —— 投影再拉一遍就是第二个属主(spec I7 反过来也成立)。
 */
const PROJECTED_REVISION_EVENTS = [
  ...CHAT_SCOPED_EVENTS, 'agent_changed', 'friendship_changed',
] as const satisfies readonly AccountRevisionEvent[]

const CHAT_SCOPED: ReadonlySet<string> = new Set(CHAT_SCOPED_EVENTS)
const ENTITY_ID_FIELDS = ['entity_id', 'user_id', 'agent_user_id', 'contact_user_id', 'user_b_id'] as const

/** operation 的 `resource_key` → 它命名的键所需的 (chatId, entityId)。畸形响亮失败,❌ 不静默当 null。 */
export function toProjectionOperations(operations: readonly AccountRevisionOperation[]): ProjectionOperation[] {
  return operations.map(({ revision, event, payload }) => {
    if (CHAT_SCOPED.has(event)) {
      const alias = readAliasChange(payload)
      return { revision, event, ...readRevisionResourceKey(payload, event as AccountRevisionEvent), ...(alias ? { alias } : {}) }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(`${event} revision payload is malformed`)
    const raw = payload as Record<string, unknown>
    const field = ENTITY_ID_FIELDS.find((name) => typeof raw[name] === 'string' && raw[name])
    const alias = readAliasChange(payload)
    const removedAt = event === 'agent_changed' ? readIdentityRemoval(payload) : null
    return { revision, event, chatId: null, entityId: field ? String(raw[field]) : null, ...(alias ? { alias } : {}), ...(removedAt ? { removedAt } : {}) }
  })
}

/** 已提交的 journal 游标 —— 取数结果的戳(spec I1)。还没同步过时是 0。 */
export function readProjectionCursor(repository: AccountImRepository | null): string {
  const value = repository && imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)(repository.snapshot())
  const revision = (value as { revision?: unknown } | null | undefined)?.revision
  return typeof revision === 'string' && /^(0|[1-9]\d*)$/.test(revision) ? revision : '0'
}

/**
 * What memory already holds: the chat list's rows and the repository's identities and profiles (see @@@one-row-object).
 * `durable`: the list and its people as the repository stored them at the committed cursor, or null when they are not a
 * complete list (nothing stored, or a row whose people are missing locally).
 */
type HeldObjects = {
  rows: () => readonly ChatItem[]
  identity: (id: string) => Identity | undefined
  profiles: () => Readonly<Record<string, Profile>>
  durable?: () => { rows: readonly ChatItem[]; identities: readonly Identity[] } | null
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
  // A direct conversation's row names its peer (alias); a group's row names nobody (@@@roster-cell).
  const chatsByUser = new Map<string, Set<string>>()
  const rosters = new Map<string, RosterValue>()
  // Seats that moved in rosters read again, said once the rows are published (@@@roster-changes).
  const rosterMoves: RosterChange[] = []
  // Roster cells set or emptied since the last publication (@@@roster-cell-port).
  const rosterCells = new Set<string>()
  const unpublished = new Set<EntityKey>()
  const identitiesById = new Map<string, Identity>()
  // A projection read may replace only the identity it started from. Other readers
  // (contacts, lifecycle) publish to the same repository while this owner keeps its cells.
  // Keyed by the value read: two reads of one person in a batch (by id, and in a list's people[]) each keep their own.
  let readBefore = new WeakMap<Identity, Identity | undefined>()
  // The same for a profile read: the one held when the read went out.
  let profileBefore = new WeakMap<Profile, Profile | undefined>()
  let identities: Identity[] | undefined
  const linkPeer = (chatId: string, peer: string | null | undefined): void => {
    if (!peer) return
    let chats = chatsByUser.get(peer)
    if (!chats) chatsByUser.set(peer, chats = new Set())
    chats.add(chatId)
  }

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
      if (family === 'line') readLines.push(id)
      else noteJoined(family, id, previous, cell)
    }
    noteReadHeads(readLines)
  }
  /** What a joined cell of these families changes beside the cache: the identity index, a room's seats, a peer's chats. */
  const noteJoined = (family: EntityFamily, id: string, previous: Cell | undefined, cell: Cell): void => {
    if (family === 'identity') {
      if (cell.value) identitiesById.set(id, cell.value as unknown as Identity)
      else identitiesById.delete(id)
      identities = undefined
    }
    // @@@roster-cell — a room's seats live in its roster, published beside the list (not in its row). A roster read
    // again whose seats differ from the ones held says who moved, once the rows are published (@@@roster-changes).
    if (family === 'roster') {
      const before = previous?.value as RosterValue | null | undefined
      if (before && cell.value) rosterMoves.push(...rosterChanges(id, before.seats, (cell.value as RosterValue).seats))
      if (cell.value) rosters.set(id, cell.value as RosterValue); else rosters.delete(id)
      rosterCells.add(id)
    }
    if (family === 'chat') linkPeer(id, (cell.value as ChatValue | null)?.peer_user_id)
  }
  /**
   * @@@list-v — my row of each conversation is as of my seat's `list_v` (contract v3 §4): every event about my seat on my
   * channel (`self`, `list`, `row`) and every row read carries it. `listVersions` is the last one applied, kept after the
   * row is dropped (the tombstone). An event at or below it is old; a row read below it is old as a whole (its line, its
   * conversation, my seat), so a read still in flight never takes back what a newer event did; on a tie the read wins.
   * A read that does not list a conversation carries no number: it drops the row only if no event about my seat was
   * applied since the read went out (`sent`).
   */
  const listVersions = new Map<string, string>()
  /** True, and the version noted, when `listV` is newer than what was applied for this conversation. */
  const admitEvent = (chatId: string, listV: string): boolean => {
    const applied = listVersions.get(chatId)
    if (applied !== undefined && BigInt(listV) <= BigInt(applied)) return false
    listVersions.set(chatId, listV)
    return true
  }
  /** A read's cells without the rows it may not take (@@@list-v): a row whole or not at all. */
  const admitRead = (cells: Array<readonly [EntityKey, Cell]>, sent: ReadonlyMap<string, string>): Array<readonly [EntityKey, Cell]> => {
    const refused = new Set<string>()
    const taken = new Map<string, string>()
    for (const [key, cell] of cells) {
      const { family, id } = splitKey(key)
      if (family !== 'membership') continue
      const { chatId, userId } = splitMembershipId(id)
      if (userId !== viewerId) continue
      const seat = cell.value as MembershipValue | null
      const applied = listVersions.get(chatId)
      if (seat ? applied !== undefined && BigInt(seat.list_v) < BigInt(applied) : applied !== sent.get(chatId)) refused.add(chatId)
      else if (seat) taken.set(chatId, seat.list_v)
    }
    // A line the held one outranks (@@@list-order) keeps its conversation as well: the row is taken whole or not at all.
    for (const [key, cell] of cells) {
      const { family, id } = splitKey(key)
      if (family === 'line' && cache.has(key) && joinCell(cache.get(key), cell) !== cell) refused.add(id)
    }
    for (const [chatId, listV] of taken) if (!refused.has(chatId)) listVersions.set(chatId, listV)
    if (refused.size === 0) return cells
    return cells.filter(([key]) => {
      const { family, id } = splitKey(key)
      const chatId = family === 'membership' ? splitMembershipId(id).chatId : family === 'override' && id.startsWith('group/') ? id.slice('group/'.length) : id
      return !((family === 'line' || family === 'chat' || family === 'membership' || family === 'override') && refused.has(chatId))
    })
  }
  /** A read line of a group or topic is as of the group's head channel number (@@@head-gap). */
  const noteReadHeads = (readLines: readonly string[]): void => {
    for (const id of readLines) {
      const value = cache.get(entityKey('line', id))?.value as LineValue | null | undefined
      const chat = cache.get(entityKey('chat', id))?.value as { kind?: unknown; source_chat_id?: unknown } | null | undefined
      if (!value || value.origin !== 'read' || !chat) continue
      const group = chat.kind === 'group' ? id : chat.kind === 'topic' && typeof chat.source_chat_id === 'string' ? chat.source_chat_id : null
      if (group && noteHead(group, value.order)) topicListsBehind.add(group)
    }
  }
  const source: AssembleSource = {
    value: <T extends EntityValue>(family: EntityFamily, id: string) => (cache.get(entityKey(family, id))?.value ?? undefined) as T | undefined,
    stamp: (family, id) => cache.get(entityKey(family, id))?.stamp,
  }
  /**
   * @@@head-gap — each group's head channel number this owner is as of: the highest head_seq any read of the group or
   * one of its topics returned, or the head channel delivered. One number per group, kept by both.
   */
  const heads = new Map<string, number>()
  /** Groups whose head moved past what this owner held without its channel saying so (a gap, or a whole read found it
   * further on) since the last announcement: their topic lists read whole. */
  const topicListsBehind = new Set<string>()
  /** True when `headSeq` is past a number this owner already held for the group. */
  const noteHead = (groupId: string, headSeq: number): boolean => {
    const known = heads.get(groupId)
    if (known !== undefined && headSeq <= known) return false
    heads.set(groupId, headSeq)
    return known !== undefined
  }
  const ledger: ChatProjectionLedgerEntry[] = []
  // 调度:`open` = 已折进、还没开跑的那一批(开跑即关批);`inflight` = 在跑/已排队那次的结果;
  // `tail` 把推进串行化(并发推进会让同一个键被两发,违 I2)且永不 reject —— 它只承载次序。
  let open: { batch: ProjectionBatch; snapshot: boolean; signal: AbortSignal; settled: Promise<ChatItem[] | null> } | null = null
  let inflight: Promise<ChatItem[] | null> | null = null
  let tail: Promise<unknown> = Promise.resolve()
  /**
   * 已建立**完整快照**的游标(null = 一次都没成功过)。它是快照那一路的新鲜度戳:
   * 同一游标上再 hydrate 一次是重放 ⇒ 一发都不打;而 null 意味着「整表还没读到」,
   * 那时任何一次 wake 都要顺带把快照重建起来 —— 增量只认识 journal 命名的键,建不出整张列表。
   */
  let snapshotAt: string | null = null
  // Stays true while the whole list is read again (`snapshotAt` does not): the rows held are still a whole list.
  let whole = false
  // @@@back-read — the whole list is wanted again (the app came back, a wave of joins was answered) and not read yet.
  // Kept until a whole read succeeds, so the snapshot clock's retry reads it again (no second clock).
  let wholeWanted = false
  /** Set while attached: the whole read of a return (@@@back-read). A start with a stored list reads it at once too. */
  let readBack: ((trigger: string) => PromiseWithResolvers<string>) | null = null
  // The account revision the last whole read was as of (null: none yet), and who waits for one (@@@whole-answer): the read
  // on its way, and the next one to be sent.
  let wholeRevision: string | null = null
  let wholeSent: PromiseWithResolvers<string> | null = null
  let wholeAsked: PromiseWithResolvers<string> | null = null
  // The read of the return now being answered: whoever asks again before it answers (the list, the account log, a second
  // return) joins it.
  let returnRead: PromiseWithResolvers<string> | null = null
  const askReturn = (read: () => void): PromiseWithResolvers<string> => {
    if (returnRead) return returnRead
    const answer = returnRead = wholeAsked ??= Promise.withResolvers<string>()
    void answer.promise.then(() => { returnRead = null })
    read()
    return answer
  }
  // @@@list-read-clock — the list's reads have the one retry clock (SPEC §2.3): a key whose read failed waits on its clock
  // (1/2/5/10/30 s; nothing while the link is down) and is left out of every wave until the clock runs it, so a push that
  // names it does not read it again; one bad key holds back no other key. The whole-list read has a clock of its own. Clocks clear only when a channel feeding the list stands again (`user:<me>`, a group head).
  let retrigger: () => void = () => {}
  const listClock = createReadClock<EntityKey>(() => retrigger())
  const snapshotClock = createReadClock<'snapshot'>(() => retrigger())

  /**
   * @@@durable-snapshot — the stored list IS a snapshot at the committed cursor: every operation up to it was either
   * published into those rows before the inbox acknowledged it, or still waits in the inbox and is replayed into
   * `advance`. So the warm start draws it at once, and the whole list is read behind it; a start waits for that read only when the list was
   * never stored. Its rows are published rows, not cells: a conversation the journal touches is read whole before it is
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
    for (const row of durable.rows) linkPeer(row.id, row.peer_user_id)
    setRows(shareRows(held?.rows() ?? [], [...durable.rows].sort(compareListRows)))
    snapshotAt = cursor
    whole = true
    log.info({ head: cursor, chats: rows.length }, 'chat projection adopted the stored list')
    readBack?.('start')
  }

  /** Conversations a settled key re-assembles whose line was never read: read the line, the whole row (an operation
   * that read the chat and my seat does not leave the row without its preview). */
  const incompleteTouched = (settled: readonly EntityKey[]): EntityKey[] => {
    const missing: EntityKey[] = []
    for (const chatId of touchedChats(settled, userId => chatsByUser.get(userId) ?? [])) {
      // The line read is the whole row: its conversation and my seat come with it (@@@list-line).
      if (!cache.has(entityKey('line', chatId))) missing.push(entityKey('line', chatId))
    }
    return missing
  }

  /**
   * @@@list-line — my_list reads exactly these conversations' rows (≤ 200, the line family's batch): each row is the
   * conversation, my seat in it, its line (preview, latest seq, my unread, the channel number it is as of) and the
   * peer's and the group's alias; the line cells are the answer, the others settle alongside. A conversation the answer
   * does not list is not in my list ⇒ tombstone (SPEC §2.1). Its people[] are the peers' identity cells (@@@identity-cell).
   */
  const readListRows = async (
    ids: readonly string[] | null, signal: AbortSignal, onReferenceRead: Parameters<FamilyReader>[2], alongside: Parameters<FamilyReader>[3],
  ): Promise<{ lines: Map<string, unknown>; revision: string }> => {
    const answer = await readMyList(ids, signal)
    const previews = await previewValues(answer.rows.map(rowPreview), signal, () => onReferenceRead())
    const byChat = new Map<string, unknown>()
    for (const [index, row] of answer.rows.entries()) byChat.set(row.id, rowCells(row, previews[index]!, alongside))
    // An asked conversation the answer does not list: my seat in it is gone (SPEC §2.1); why is the list event's to say.
    for (const id of ids ?? []) if (!byChat.has(id)) alongside('membership', membershipId(id, viewerId), null)
    carryPeople(answer.people, alongside)
    // The answer's account revision is what the cursor moves to after a whole read (@@@whole-answer), not a seat's order (@@@list-v).
    return { lines: ids ? indexExact(ids, byChat) : byChat, revision: answer.personal_state_observed_revision }
  }
  /** One my_list row (read, or carried by my channel): its line, and beside it its conversation, my seat and the aliases. */
  const rowCells = (row: MyListRow, preview: PreviewValue | null, alongside: Parameters<FamilyReader>[3]): LineValue => {
    alongside('chat', row.id, chatValueOfRow(row))
    alongside('membership', membershipId(row.id, viewerId), membershipValue({ ...row, chat_id: row.id, user_id: viewerId, inbox_published_at: row.created_at }))
    if (row.peer_user_id) alongside('override', row.peer_user_id, { alias: row.peer_alias ?? null })
    if (row.kind === 'group') alongside('override', `group/${row.id}`, { alias: row.alias ?? null })
    return lineValue(lineRowOf(row), preview)
  }

  /**
   * @@@identity-cell — the people a list or roster read names come with it, eight fields each: they settle as identity
   * cells beside the rows, with publication authority over the identity this owner held when they arrived (as a
   * by-id read has). Their profile cells are not touched: a person's profile is read where it is shown.
   */
  const carryPeople = (people: readonly Identity[], alongside: Parameters<FamilyReader>[3]): void => {
    for (const person of people) {
      const before = held?.identity(person.id)
      const value = shareObject(before, person)
      readBefore.set(value, before)
      alongside('identity', person.id, value)
    }
  }

  const readers: Record<ReadFamily, FamilyReader> = {
    profile: async (ids, signal, _onExtraRead, alongside) => {
      // The by-id read (agent_changed, my own identity): the full row, so it answers both cells (@@@profile-read).
      const before = new Map(ids.map(id => [id, { identity: held?.identity(id), profile: held?.profiles()[id] }]))
      const found = new Map((await readDisplayIdentities([...ids], signal)).map(row => [row.id, row]))
      const profiles = new Map<string, unknown>()
      for (const id of ids) {
        const row = found.get(id)
        if (!row) { alongside('identity', id, null); continue }
        const identity: Identity = shareObject(held?.identity(id), identityFromRow(row))
        readBefore.set(identity, before.get(id)?.identity)
        alongside('identity', id, identity)
        const profile = shareObject(held?.profiles()[id], profileFromRow(row))
        profileBefore.set(profile, before.get(id)?.profile)
        profiles.set(id, profile)
      }
      return indexExact(ids, profiles)
    },
    line: async (ids, signal, onReferenceRead, alongside) => (await readListRows(ids, signal, onReferenceRead, alongside)).lines,
    roster: async (ids, signal, _onExtraRead, alongside) => {
      const { rooms, people } = await readRosters(ids, signal)
      carryPeople(people, alongside)
      // A room asked and not answered is not mine: my seat in it is gone too.
      for (const id of ids) if (!rooms.has(id)) alongside('membership', membershipId(id, viewerId), null)
      return indexExact(ids, rooms)
    },
  }

  const identitySnapshot = (): Identity[] => {
    const next = [...identitiesById.values()].map(cached => {
      const now = { identity: held?.identity(cached.id), profile: held?.profiles()[cached.id] }
      // @@@people-read-order — a fresh read loses its say if another writer stored the person during its GET or while
      // its list publication waited for the repository transaction; a cell that was not read here never had one.
      // A profile read goes with it until one is stored: the repository then holds another object, this read's or a
      // later writer's, and the list has nothing more to say of it.
      const read = cache.get(entityKey('profile', cached.id))?.value as Profile | null | undefined
      const profile = read && read !== now.profile ? read : undefined
      return cellsToWrite({ identity: cached, profile }, { identity: readBefore.get(cached), profile: profile && profileBefore.get(profile) }, now)
    })
    if (identities && identities.length === next.length && next.every((value, index) => value === identities![index])) return identities
    return identities = Object.freeze(next) as Identity[]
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
   * N=400 时 `line` 一族是 2 发,账本写 1 就是把自己的代价瞒掉了(判据要能看见它)。
   * 引用说明那一发也记进 requests/reference 和 waves;没有引用的会话不多发、不多一波。
   *
   * 失败:把这一波在途的键退回脏位(`releaseWave`)、写一行失败账本、原样抛出。
   * ❌ 不吞。没中止的失败把这一波的键挂到各自的读钟上(@@@list-read-clock):重读由钟发起,❌ 不由下一次 wake 或推送发起。
   */
  const runWaves = async (
    cursor: string,
    signal: AbortSignal,
    context: { trigger: string[]; from: string; requests?: number },
  ): Promise<{ requests: number; keys: EntityKey[] }> => {
    const startedAt = Date.now()
    const requestsByFamily: Record<string, number> = { ...(context.requests ? { list: context.requests } : {}) }
    let requests = context.requests ?? 0
    let waves = 0
    const dirtyAtEntry = planner.dirty.size
    let guard = 0
    // Keys on their clock sit this batch out and go back to the dirty set after it (@@@list-read-clock).
    const held = new Map<EntityKey, string>()
    for (const [key, stamp] of planner.dirty) if (listClock.waiting(key)) held.set(key, stamp)
    if (held.size > 0) {
      const dirty = new Map(planner.dirty)
      for (const key of held.keys()) dirty.delete(key)
      planner = { dirty, inflight: planner.inflight }
    }
    const restoreHeld = () => {
      if (held.size === 0) return
      const dirty = new Map(planner.dirty)
      for (const [key, stamp] of held) if (!dirty.has(key)) dirty.set(key, stamp)
      planner = { dirty, inflight: planner.inflight }
    }
    const failWith = (err: unknown): never => {
      restoreHeld()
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
      const planned = planWave(planner, cursor, userId => chatsByUser.get(userId) ?? [])
      if (planned.groups.size === 0) break
      waves += 1
      // 这一波的在途键 —— 失败时要原样退回脏位,否则单飞表会把它们永久扣住。
      const claimed = planned.claimed
      const issued = [...planned.groups.entries()].flatMap(([family, batches]) =>
        batches.map((batch) => [family, batch] as const))
      let extraDepth = 0
      const carried: CarriedRead[] = []
      const sent = new Map(listVersions)
      planner = planned.next
      let results: ReadonlyArray<readonly [EntityFamily, Map<string, unknown>]>
      try {
        results = await Promise.all(issued.map(async ([family, batch]) => {
          requests += 1
          requestsByFamily[family] = (requestsByFamily[family] ?? 0) + 1
          return [family, await readers[family](batch, signal, (extra = 'reference', depth = 1) => {
            requests += 1
            requestsByFamily[extra] = (requestsByFamily[extra] ?? 0) + 1
            waves += Math.max(0, depth - extraDepth)
            extraDepth = Math.max(extraDepth, depth)
          }, (other, id, value) => carried.push([other, id, value]))] as const
        }))
        signal.throwIfAborted()
      } catch (err) {
        planner = releaseWave(planner, claimed)
        if (!signal.aborted) for (const key of claimed) listClock.failed(key)
        return failWith(err)
      }
      const { cells, settled } = projectionWaveCells(results, carried, cursor)
      merge(admitRead(cells, sent))
      // 请求过但一个批都没提到的键(理论上不该有)也要出在途表,否则它会被永久扣住。
      planner = settleWave(planner, [...settled, ...claimed])
      for (const key of claimed) listClock.clear(key)
      planner = settleCarriedReads(planner, carried, cursor)

      const missing = [...missingDependencies(cache, viewerId, settled), ...incompleteTouched(settled)]
      if (missing.length === 0) continue
      const dirty = new Map(planner.dirty)
      for (const key of missing) dirty.set(key, cursor)
      planner = { dirty, inflight: planner.inflight }
    }
    restoreHeld()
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
    if (snapshot) whole = true
    const next = snapshot
      ? assemble(cache, viewerId)
      : reassemble(rows, touchedChats(unpublished, userId => chatsByUser.get(userId) ?? []), source, viewerId)
    setRows(snapshot ? shareRows(held?.rows() ?? rows, next) : next)
    unpublished.clear()
    announceRosterChanges(viewerId, rosterMoves.splice(0))
    announceRosterCells(viewerId, [...rosterCells])
    rosterCells.clear()
    return rows
  }

  /**
   * @@@whole-list — the whole list in one read (no ids), with every group's roster beside it (two requests, one wave):
   * every row it lists fills its cells at once (@@@list-line), and a
   * conversation whose line this owner holds but the answer does not list is not in my list now (SPEC §2.1): its line
   * becomes a tombstone. The people both answers name come with them (@@@identity-cell).
   */
  const readWholeList = async (cursor: string, signal: AbortSignal): Promise<void> => {
    const sent = new Map(listVersions)
    const carried: CarriedRead[] = []
    const [{ lines, revision }, { rooms: rosters, people }] = await Promise.all([
      readListRows(null, signal, () => {}, (family, id, value) => carried.push([family, id, value])),
      // Every group's roster with it (list_rosters without ids), in the same wave (@@@roster-cell).
      readRosters(null, signal),
    ])
    for (const [id, roster] of rosters) carried.push(['roster', id, roster])
    carryPeople(people, (family, id, value) => carried.push([family, id, value]))
    for (const key of cache.keys()) {
      const { family, id } = splitKey(key)
      if (family === 'line' && !lines.has(id)) {
        lines.set(id, null)
        carried.push(['membership', membershipId(id, viewerId), null])
      }
    }
    const { cells, settled } = projectionWaveCells([['line', lines]], carried, cursor)
    merge(admitRead(cells, sent))
    planner = observeKeys(planner, cache, missingDependencies(cache, viewerId, settled), cursor)
    wholeRevision = revision
  }

  const answerWhole = async (cursor: string, signal: AbortSignal): Promise<void> => {
    // @@@want-spent-at-send — a whole read is for what was before it went out: the want is spent when it is sent.
    // One raised while it is in flight (a wave answered after the read on coming back went out) asks for its own read.
    const wanted = wholeWanted
    wholeWanted = false
    const answer = wholeSent = wholeAsked ?? Promise.withResolvers<string>()
    wholeAsked = null
    try {
      await readWholeList(cursor, signal)
      answer.resolve(wholeRevision!)
    } catch (error) {
      wholeWanted ||= wanted
      // Who waited for this one waits for the next.
      const next = wholeAsked as PromiseWithResolvers<string> | null
      if (next) void next.promise.then(answer.resolve)
      else wholeAsked = answer
      if (!signal.aborted) snapshotClock.failed('snapshot')
      throw error
    } finally {
      wholeSent = null
    }
  }

  const startBatch = async (): Promise<ChatItem[] | null> => {
    const { batch, snapshot: wantsSnapshot, signal: batchSignal } = open!
    open = null // 开跑即关批
    // 排队期间前一批已经建好了快照 ⇒ 这一批只剩它折进来的增量,连整表那一读都不必发。
    // The whole-list read on its clock: this batch reads only what it already knows (@@@list-read-clock).
    const isSnapshot = wantsSnapshot && snapshotAt === null && !snapshotClock.waiting('snapshot')
    const readsWhole = isSnapshot || (wholeWanted && !snapshotClock.waiting('snapshot'))
    const trigger = isSnapshot ? [...new Set(['hydrate', ...batch.trigger])] : [...batch.trigger]
    let listRequests = 0
    if (readsWhole) {
      await answerWhole(batch.head, batchSignal)
      snapshotClock.clear('snapshot')
      listRequests = 2
    } else if (planner.dirty.size === 0 && unpublished.size === 0) {
      // 排队期间上一批把这些键一起排掉了(共享脏位)⇒ 这一批无事可做。
      log.info({ trigger, head: batch.head }, 'chat projection wake covered')
      return null
    }
    const { keys } = await runWaves(batch.head, batchSignal, { trigger, from: batch.from, requests: listRequests })
    // #2548 a group read as archived leaves the list below; say so first, for whoever lists it from another source.
    for (const key of keys) {
      if (!key.startsWith('chat:')) continue
      const chat = cache.get(key)?.value as { kind?: unknown; status?: unknown } | null | undefined
      if (chat?.kind === 'group') noteGroupArchived(key.slice('chat:'.length), chat.status === 'archived')
    }
    await ingestMessages(viewerId, { writes: messageAccessWrites(cache, viewerId, keys) })
    // A newer queued batch owns these unread keys. Publishing this older snapshot
    // would mistake an unobserved conversation for a removed one.
    if ([...planner.dirty.values()].some((stamp) => compareStamp(stamp, batch.head) > 0)) return null
    // 快照成功 ⇒ 这个游标上有了完整快照;失败时 runWaves 已经抛出,这行不会执行(戳不前进)。
    if (isSnapshot) snapshotAt = batch.head
    return readsWhole ? republish(true) : keys.length > 0 ? republish() : null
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
    if (!snapshot && !wholeWanted && planner.dirty.size === 0 && unpublished.size === 0) {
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

    readWhole(cursor, signal, again) {
      assertRevision(cursor, 'projection cursor')
      if (!again && wholeRevision !== null) return Promise.resolve(wholeRevision)
      const { promise } = (!again && wholeSent) || (readBack ? readBack('log') : askReturn(() => {
        wholeWanted = true
        void schedule({ head: cursor, from: cursor, trigger: ['log'] }, snapshotAt === null, signal).catch(() => undefined)
      }))
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason)
        if (signal.aborted) return abort()
        signal.addEventListener('abort', abort, { once: true })
        // Its rows are in place when the batch that read it has settled.
        void promise.then(async (revision) => {
          await inflight?.catch(() => undefined)
          signal.removeEventListener('abort', abort)
          resolve(revision)
        })
      })
    },

    async advance(operations, cursor, signal) {
      assertRevision(cursor, 'projection cursor')
      adoptDurable(cursor)
      // An alias edit is its own value, as of its revision (no read).
      merge(operations.flatMap((operation): Array<readonly [EntityKey, Cell]> => operation.alias
        ? [[aliasKey(operation), { value: { alias: operation.alias.alias } as unknown as Cell['value'], stamp: operation.revision }]] : []))
      // A removal is its own value too: written into the identity held (a blank cell stays blank until a read shows it).
      merge(operations.flatMap((operation): Array<readonly [EntityKey, Cell]> => {
        if (!operation.removedAt || !operation.entityId) return []
        const before = held?.identity(operation.entityId)
        const current = (cache.get(entityKey('identity', operation.entityId))?.value as Identity | null | undefined) ?? before
        if (!current) return []
        const value = { ...current, removed_at: operation.removedAt }
        readBefore.set(value, before)
        return [[entityKey('identity', operation.entityId), { value: value as unknown as Cell['value'], stamp: operation.revision }]]
      }))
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
      const previews = await previewValues(events.map(event => event.kind === 'news' || event.kind === 'call' || event.kind === 'sent' ? event.preview
        : event.kind === 'row' ? rowPreview(event.row as MyListRow) : event.kind === 'line' ? rowPreview(event.line as MyListRow) : null), signal)
      signal.throwIfAborted()
      const reread = new Set<string>()
      const rosters = new Set<string>()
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
        // About my seat on my channel: an event at or below the version applied is old (@@@list-v).
        const about = event.kind === 'reread' ? (event.list_v === undefined ? null : { chatId: event.chat_ids[0]!, listV: event.list_v })
          : 'list_v' in event ? { chatId: event.chat_id, listV: event.list_v } : null
        if (about && !admitEvent(about.chatId, about.listV)) continue
        if (event.kind === 'row') {
          // My whole row: what a read of it would settle, nothing read (§2, §3).
          const carried: CarriedRead[] = []
          const value = rowCells(event.row as MyListRow, previews[index]!, (family, id, cell) => carried.push([family, id, cell]))
          carryPeople(peopleOf(event.people as unknown[], event.row.peer_user_id ? [String(event.row.peer_user_id)] : [], 'my channel row'),
            (family, id, cell) => carried.push([family, id, cell]))
          const { cells } = projectionWaveCells([['line', new Map([[event.chat_id, value]])]], carried, cursor)
          merge(cells)
          planner = settleCarriedReads(planner, [['line', event.chat_id, value], ...carried], cursor)
          reread.delete(event.chat_id)
          // A room new to my list reads its roster (@@@roster-cell), as its read would.
          if (kindOf(event.chat_id) !== 'dm' && !cache.has(entityKey('roster', event.chat_id))) rosters.add(event.chat_id)
          continue
        }
        if (event.kind === 'line') {
          // The shared half of a line I hold, as of the group's head_seq: mine stays (§1); archived, its conversation
          // leaves the list as a read of it would (#2548 is said in startBatch). A line I do not hold is not made here
          // (it comes with `list joined`). The preview is everyone's newest: where mine differs (I hid it, or
          // my history starts after it), my line is read (§6).
          const state = line(event.chat_id)
          const chat = cache.get(entityKey('chat', event.chat_id))?.value as ChatValue | null | undefined
          if (event.topic_of && cache.get(entityKey('roster', event.chat_id))?.value) rosters.add(event.chat_id)
          if (!state || !chat || reread.has(event.chat_id) || event.head_seq <= state.order) continue
          const preview = previews[index] ?? null
          if ((preview?.seq ?? null) !== (state.preview?.seq ?? null)) { reread.add(event.chat_id); continue }
          const chatKey = entityKey('chat', event.chat_id)
          cache.set(chatKey, { value: chatValueOfRow({ ...event.line, id: event.chat_id } as MyListRow) as unknown as Cell['value'], stamp: cache.get(chatKey)!.stamp })
          // Unpublished, the conversation is what startBatch reads an archive from (#2548).
          unpublished.add(chatKey)
          write(event.chat_id, { ...state, preview, latest_seq: Number(event.line.latest_seq), order: event.head_seq, origin: 'event' })
          continue
        }
        if (event.kind === 'roster') {
          // A version already held (the read after this change answered first) reads nothing.
          const held = (cache.get(entityKey('roster', event.chat_id))?.value as RosterValue | null | undefined)?.v
          if (held === undefined || event.v > held) rosters.add(event.chat_id)
          continue
        }
        if (event.kind === 'reread') {
          // A message deleted or recalled at `seq`: a row that read past it, and does not show it, stays as it is.
          if (event.seq !== undefined && event.chat_ids.length === 1 && !reread.has(event.chat_ids[0]!)) {
            const id = event.chat_ids[0]!
            const seat = cache.get(entityKey('membership', membershipId(id, viewerId)))?.value as MembershipValue | null | undefined
            const shown = line(id)?.preview
            if (seat && shown && event.seq <= seat.last_read_seq && shown.seq != null && shown.seq !== event.seq) continue
          }
          for (const id of event.chat_ids) reread.add(id)
          // A topic's seats changing comes as its row on the group's head (no `roster` for a topic): its roster, if
          // held, is read again with it.
          if (event.topic_of || event.refused) for (const id of event.chat_ids) if (cache.get(entityKey('roster', id))?.value) rosters.add(id)
          continue
        }
        if (event.kind === 'gone') {
          // Out of my list: its line is gone as of now, and my seat when the event says so (@@@list-kinds); no read (SPEC §2.1).
          const seat = entityKey('membership', membershipId(event.chat_id, viewerId))
          for (const key of event.seat === 'gone' ? [entityKey('line', event.chat_id), seat] : [entityKey('line', event.chat_id)]) {
            const current = cache.get(key)
            if (current?.value === null) continue
            cache.set(key, { value: null, stamp: current?.stamp ?? cursor })
            unpublished.add(key)
          }
          reread.delete(event.chat_id)
          // #2548 a dissolved group: say so for whoever lists it from another source, as a read of its row does.
          if (event.archived && kindOf(event.chat_id) === 'group') noteGroupArchived(event.chat_id, true)
          continue
        }
        if (event.kind === 'seat') {
          // My seat as of the event: written in place, no read.
          const key = entityKey('membership', membershipId(event.chat_id, viewerId))
          const current = cache.get(key)
          const seat = current?.value as MembershipValue | null | undefined
          if (!current || !seat) { reread.add(event.chat_id); continue }
          const activity = event.activity
          const next: MembershipValue = { ...seat, list_v: event.list_v, ...(event.settings_version === undefined ? {} : { settings_version: event.settings_version }),
            ...(event.is_pinned === undefined ? {} : { is_pinned: event.is_pinned }),
            ...(event.notification_level === undefined ? {} : { notification_level: event.notification_level as MembershipValue['notification_level'] }),
            ...(activity ? { native_personal_activity_at: activity.at, native_personal_activity_revision: activity.revision } : {}) }
          cache.set(key, { value: next as unknown as Cell['value'], stamp: current.stamp })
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
          if (current && seat) {
            const next: MembershipValue = { ...seat, list_v: event.list_v, version: event.version, last_read_seq: event.last_read_seq }
            cache.set(key, { value: next as unknown as Cell['value'], stamp: current.stamp })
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
          // my_list): @@@seat-read.
          const next = lineAfterRead(state, event.last_read_seq)
          if (!next) reread.add(event.chat_id)
          else write(event.chat_id, next)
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
      if (reread.size > 0 || rosters.size > 0) {
        // The row whole in one read: my_list carries the line, the conversation (a rename, an archive, a pinned message),
        // my seat and a direct conversation's peer. A room whose roster is not held yet (joined on my channel) reads it
        // in the same wave.
        const dirty = new Map(planner.dirty)
        for (const id of reread) {
          dirty.set(entityKey('line', id), cursor)
          if (kindOf(id) !== 'dm' && !cache.has(entityKey('roster', id))) dirty.set(entityKey('roster', id), cursor)
        }
        for (const id of rosters) dirty.set(entityKey('roster', id), cursor)
        planner = { dirty, inflight: planner.inflight }
      }
      // Already trusted rows can publish independently of another conversation's repair.
      if (reread.size === 0 && rosters.size === 0 && snapshotAt !== null && (planner.dirty.size || planner.inflight.size)
        && events.every(event => event.kind === 'head_gap' || event.kind === 'news' || event.kind === 'call')) {
        const changed = new Set(events.flatMap(event => event.kind === 'news' || event.kind === 'call' ? [event.chat_id] : []))
        const pending = touchedChats([...planner.dirty.keys(), ...planner.inflight.keys()], user => chatsByUser.get(user) ?? [])
        if (changed.size && [...changed].every(id => !pending.has(id) && rows.some(row => row.id === id))) {
          setRows(reassemble(rows, changed, source, viewerId))
          for (const id of changed) unpublished.delete(entityKey('line', id))
          return rows
        }
      }
      return schedule({ head: cursor, from: cursor, trigger: ['channel'] }, snapshotAt === null, signal)
    },

    readRestoredLayoutMemberships(chatIds, cursor, signal) {
      // @@@restored-layout — an id the restored layout names and the list holds no row for is read as any row is
      // (`reread`, the one path, I7): its row, its conversation and my seat in one read; not listed ⇒ my seat is gone.
      // A row read once (listed or a tombstone) holds a cell, so a later check reads nothing for it.
      const unread = [...new Set(chatIds)].filter(id => !cache.has(entityKey('line', id)))
      if (unread.length === 0) return Promise.resolve(null)
      return owner.applyChannel([{ kind: 'reread', chat_ids: unread }], cursor, signal)
    },

    current: () => rows,
    holdsWhole: () => whole,
    identities: identitySnapshot,
    rosters: () => rosters,
    isMembershipRevoked(chatId) {
      const cell = cache.get(entityKey('membership', membershipId(chatId, viewerId)))
      // 从没读过这个键 ⇒ false。沉默是仪器还没读到,不是阴性读数(铁律 2)。
      return !!cell && cell.value === null
    },
    isConversationArchived(chatId) {
      return (cache.get(entityKey('chat', chatId))?.value as { status?: unknown } | null | undefined)?.status === 'archived'
    },
    isConversationDeleted(chatId) {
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
          // A topic's line value (made, renamed, archived, a seat) is its row too: the group's topic list reads that topic.
          else if (event.kind === 'line' && event.topic_of) announceTopicLineChange(viewerId, event.topic_of, { kind: 'row', topicId: event.chat_id })
          if (event.kind === 'reread') for (const id of event.chat_ids) announceMessageGone(id, event.seq)
        }
        for (const groupId of topicListsBehind) announceTopicLineChange(viewerId, groupId, { kind: 'all' })
        topicListsBehind.clear()
      }
      // @@@announced-mark — what my channels have announced, per conversation: the messages (by seq) a push announced and
      // the sends they belonged to. Only a push adds to it; no read touches it, so what a read brings is never announced
      // (coming back, a wave's read, a cold start's backlog), and a push the read already brought still is, once.
      // The same message by two channels (a group's head and my `call`), or pushed again, is not new: it is dropped
      // here. One that comes after a later message is new: a whisper to me comes on my channel, the group's messages on
      // its head, and two channels keep no order between them. A later file of a send already announced is announced (an
      // App package in it still counts) but as `sameSend`: one banner per send, also when two sends arrive interleaved.
      const announced = new Map<string, { seqs: Set<number>; sends: Set<string> }>()
      const announceable = (arrivals: readonly PushedArrival[]): MessageArrival[] => arrivals.flatMap((arrival) => {
        const mark = announced.get(arrival.chat_id) ?? { seqs: new Set<number>(), sends: new Set<string>() }
        if (mark.seqs.has(arrival.seq)) return []
        const sameSend = !!arrival.send_group_id && mark.sends.has(arrival.send_group_id)
        mark.seqs.add(arrival.seq)
        if (arrival.send_group_id) mark.sends.add(arrival.send_group_id)
        announced.set(arrival.chat_id, mark)
        return [{ ...arrival, sameSend }]
      })
      const channels = attachListChannels(viewerId, topics, (events, pushed) => {
        const arrivals = announceable(pushed)
        // @@@message-arrivals — announced once the rows they change are published.
        owner.applyChannel(events, cursor(), signal()).then(published).then(() => {
          announceMessageArrivals(viewerId, arrivals)
          announceTopicLines(events)
        }).catch((error: unknown) => {
          if (signal().aborted) return
          log.error({ events: events.map(event => event.kind), error: String(error) }, 'list channel events failed')
        })
      }, why => { void readWholeNow(why) })
      // @@@back-read — what the rows are now is one read of my whole list (my_list), at two moments:
      // - the app came back (@@@back): at once, beside the reconnect, not behind the joins;
      // - a wave of joins holding a list channel (my `user:` or a group's head) was answered (@@@wave: each socket open,
      //   and a channel joined or rejoined while the socket stands — a wave of one): a channel carries changes only from
      //   when it stands, so what came between an earlier read and the joins standing is in this read. A wave of
      //   conversation channels only has no list behind it: no list read.
      // @@@two-reads-new-group — a group new to my list: `list joined` carries its row (listChannels), so it appears
      //   before its head is joined, with no read; this read, after that join is answered, brings what was sent between
      //   that row and the join (one read; `joined` with `read: true` reads its row first, as before).
      // Each row of an answer is
      // taken as of its numbers (@@@list-order, @@@list-v), so no read takes a row back. A back while the read
      // of an earlier back has not answered is the same return: it joins that read.
      const readWholeNow = (trigger: string): Promise<void> => {
        wholeWanted = true
        snapshotClock.clear('snapshot')
        return schedule({ head: cursor(), from: cursor(), trigger: [trigger] }, snapshotAt === null, signal()).then(published)
          .then(() => announceTopicLines([])).catch((error: unknown) => {
            if (signal().aborted) return
            log.error({ trigger, error: String(error) }, 'whole list read failed')
          })
      }
      const readOfReturn = (trigger: string) => askReturn(() => { void readWholeNow(trigger) })
      readBack = readOfReturn
      const stopBack = onBack(() => { listClock.back(); snapshotClock.back(); readOfReturn('back') })
      const listTopic = (topic: string) => topic === userChannel(viewerId) || (topic.startsWith('chat:') && topic.endsWith(':head'))
      const stopWave = onWave((topics) => { if (topics.some(listTopic)) void readWholeNow('wave') })
      // A start: with no stored list the snapshot read is the whole read; with one, it is read at once, as on coming back.
      if (snapshotAt !== null) readOfReturn('start')
      // @@@list-read-clock: a failed read is read again by its clock, through the same entry a channel event takes.
      retrigger = () => {
        owner.applyChannel([], cursor(), signal()).then(published).catch((error: unknown) => {
          if (signal().aborted) return
          log.error({ error: String(error) }, 'list read retry failed')
        })
      }
      const userTopic = userChannel(viewerId)
      const stopClocks = onChannel((topic, state) => {
        if (state !== 'stood' || (topic !== userTopic && !topic.endsWith(':head'))) return
        listClock.back()
        snapshotClock.back()
      })
      // @@@room-changes: a roster version said by an open conversation (its open's answer, its `room` event) is the
      // same event as a group head's `roster`: read only when the cell does not hold that version.
      const stopRooms = subscribeRoomChanges((viewer, chatId, kind, v) => {
        if (viewer !== viewerId || kind !== 'roster') return
        owner.applyChannel([{ kind: 'roster', chat_id: chatId, v }], cursor(), signal()).then(published).catch((error: unknown) => {
          if (signal().aborted) return
          log.error({ chatId, error: String(error) }, 'room roster read failed')
        })
      })
      // @@@roster-cell-port: a surface asking for a cell not held reads it here (any version is newer than none).
      const unbindRosters = bindRosterCells(viewerId, async (chatId) => {
        const key = entityKey('roster', chatId)
        if (!cache.has(key)) await owner.applyChannel([{ kind: 'roster', chat_id: chatId, v: 0 }], cursor(), signal()).then(published)
        const cell = cache.get(key)
        if (!cell) throw new Error(`roster of ${chatId} was not read`)
        return cell.value as RosterValue | null
      })
      followRows = next => channels.groups(groups(next))
      followRows(rows)
      // The same user: channel carries what only I see of a message's content (@@@my-copies): into the store.
      const copies = attachMyCopies(viewerId, topics, writes => ingestMessages(viewerId, { writes }))
      const stop = subscribe(PROJECTED_REVISION_EVENTS, async (operations) => {
        await published(await owner.advance(toProjectionOperations(operations), cursor(), signal()))
      }, () => undefined) // The cursor jumped to a whole read of this list: what was skipped is in its rows, rosters and people.
      return () => { followRows = null; retrigger = () => {}; readBack = null; stopBack(); stopWave(); stopClocks(); stopRooms(); unbindRosters(); stop(); channels.stop(); copies() }
    },
    reset() {
      listClock.stop()
      snapshotClock.stop()
      forgetArchivedGroups()
      heads.clear()
      topicListsBehind.clear()
      cache = new Map()
      rosters.clear()
      rosterCells.clear()
      chatsByUser.clear()
      unpublished.clear()
      identitiesById.clear()
      readBefore = new WeakMap()
      profileBefore = new WeakMap()
      identities = undefined
      planner = EMPTY_PLANNER
      setRows([])
      ledger.length = 0
      open = null
      inflight = null
      tail = Promise.resolve()
      snapshotAt = null
      whole = false
      wholeRevision = null
      wholeSent = wholeAsked = returnRead = null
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
      cells.push([key, { value: (value ?? null) as Cell['value'], stamp: cursor }])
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

type MyListRow = Record<string, unknown> & {
  id: string; kind: string; created_at: string; peer_user_id?: string; peer_alias?: string; alias?: string
  preview?: Record<string, unknown>; latest_call?: Record<string, unknown>; latest_call_is_preview?: boolean
}
type MyListAnswer = { rows: MyListRow[]; people: Identity[]; personal_state_observed_revision: string }

/** A list row's preview in list_chat_previews' shape (previewValues): its conversation named. */
function rowPreview(row: { id: string; preview?: Record<string, unknown> }): Record<string, unknown> | null {
  return row.preview ? { ...row.preview, chat_id: row.id } : null
}

/** A read's people[]: identity cells (@@@identity-cell). Every id `named` must be among them, or the read failed. */
function peopleOf(raw: unknown[], named: Iterable<string>, read: string): Identity[] {
  const people = raw.map(person => identityFromRow(person))
  const ids = new Set(people.map(person => person.id))
  for (const id of named) if (!ids.has(id)) throw new Error(`${read} answered without the person ${id}`)
  return people
}

/** chat.my_list: the given conversations' rows (or, with no ids, my whole list). */
async function readMyList(ids: readonly string[] | null, signal: AbortSignal): Promise<MyListAnswer> {
  const { data, error }: PostgrestSingleResponse<unknown> = await chatDb.rpc('my_list', ids ? { p_chat_ids: [...ids] } : {})
    .abortSignal(signal)
  if (error) throw new Error(error.message)
  // @@@no-body-is-not-gone — a conversation the answer does not list becomes a tombstone, so only a whole answer may say
  // "not listed": anything else (a 200 with no body) is a failed read, not an empty list.
  const answer = data as (Partial<MyListAnswer> & { complete?: unknown }) | null
  if (answer?.complete !== true || !Array.isArray(answer.rows) || !Array.isArray(answer.people)) throw new Error('my_list answered without a whole list')
  const rows = answer.rows as MyListRow[]
  return { ...answer as MyListAnswer, people: peopleOf(answer.people, rows.flatMap(row => row.peer_user_id ? [row.peer_user_id] : []), 'my_list') }
}

/** chat.list_rosters: the asked rooms' rosters (or, with no ids, every group of my list); a room absent is not mine. */
async function readRosters(ids: readonly string[] | null, signal: AbortSignal): Promise<{ rooms: Map<string, RosterValue>; people: Identity[] }> {
  const { data, error }: PostgrestSingleResponse<unknown> = await chatDb.rpc('list_rosters', ids ? { p_chat_ids: [...ids] } : {})
    .abortSignal(signal)
  if (error) throw new Error(error.message)
  const answer = data as { rooms?: unknown; people?: unknown; complete?: unknown } | null
  // An absent room is not mine (@@@no-body-is-not-gone): only a whole answer may say so.
  if (answer?.complete !== true || !Array.isArray(answer.rooms) || !Array.isArray(answer.people)) throw new Error('list_rosters answered without whole rooms')
  const rooms = new Map<string, RosterValue>()
  for (const room of answer.rooms as Array<{ chat_id: string; complete?: unknown; roster_v: unknown; seats: unknown[][] }>) {
    if (room.complete !== true) throw new Error(`list_rosters answered ${room.chat_id} in part`)
    const seats = room.seats.map(([userId, role, type, listenMode]): RosterSeat => ({
      user_id: String(userId), role: (role ?? null) as RosterSeat['role'], type: String(type),
      listen_mode: typeof listenMode === 'string' ? listenMode : null,
    }))
    rooms.set(room.chat_id, { chat_id: room.chat_id, v: Number(room.roster_v), seats })
  }
  // Every seat comes with its person, and every seated agent with its owner (· X's agent).
  return { rooms, people: peopleOf(answer.people, [...rooms.values()].flatMap(room => room.seats.map(seat => seat.user_id)), 'list_rosters') }
}

/** A my_list row's conversation. The server strips null fields: absent = null. */
function chatValueOfRow(row: MyListRow): ChatValue {
  const text = (value: unknown) => typeof value === 'string' ? value : null
  return {
    id: row.id, public_id: typeof row.public_id === 'number' ? row.public_id : null, kind: row.kind as ChatValue['kind'],
    status: row.status as ChatValue['status'], name: text(row.name), avatar_url: text(row.avatar_url), created_at: row.created_at,
    next_message_seq: Number(row.next_message_seq), pinned_message_id: text(row.pinned_message_id),
    source_chat_id: text(row.source_chat_id), source_message_id: null, peer_user_id: row.peer_user_id ?? null,
  }
}

/** A my_list row in lineValue's shape: absent = none; the newest call may be the preview message itself (a flag). */
function lineRowOf(row: MyListRow): Record<string, unknown> {
  const call = row.latest_call_is_preview && row.preview ? { ...row.preview, message_id: row.preview.id } : row.latest_call
  return {
    chat_id: row.id, latest_seq: row.latest_seq, head_seq: row.head_seq ?? null, calls: row.calls,
    first_unread: row.first_unread ?? null, first_call: row.first_call ?? null, latest_call: call ? { ...call, chat_id: row.id } : null,
  }
}

export function membershipValue(row: Record<string, unknown>): Record<string, unknown> {
  return {
    chat_id: String(row.chat_id),
    user_id: String(row.user_id),
    last_read_seq: Number(row.last_read_seq ?? 0),
    version: Number(row.version ?? 0),
    settings_version: Number(row.settings_version ?? 0),
    notification_level: (row.notification_level ?? 'all') as NotificationLevel,
    is_pinned: row.is_pinned === true,
    updated_at: String(row.updated_at ?? ''),
    joined_at: String(row.joined_at ?? row.updated_at ?? ''),
    inbox_published: row.inbox_published_at != null,
    conversation_deleted_at: typeof row.conversation_deleted_at === 'string' ? row.conversation_deleted_at : null,
    native_personal_activity_at: typeof row.native_personal_activity_at === 'string' ? row.native_personal_activity_at : null,
    native_personal_activity_revision: typeof row.native_personal_activity_revision === 'string' ? row.native_personal_activity_revision : undefined,
    list_v: listVersion(row, `my seat in ${String(row.chat_id)}`),
    historical_only: row.historical_only === true,
    role: typeof row.role === 'string' ? (row.role as GroupMemberRole) : null,
  }
}

/** One conversation's list line, as my_list gives it. */
export function lineValue(row: Record<string, unknown>, preview: PreviewValue | null): LineValue {
  const chatId = row.chat_id
  if (typeof chatId !== 'string' || !chatId) throw new Error('unread row has no chat_id')
  // my_list gives a position as: {message_id, seq} or null.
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
 * @@@seat-read — a line as of my read cursor `lastReadSeq`: read to the newest message it shows clears its unread in place;
 * short of that, what is left unread is not known here (null: read the row). A read against an older seat than the one
 * held is old as a whole (@@@list-v), so only a `read` event comes here.
 */
function lineAfterRead(state: LineValue, lastReadSeq: number): LineValue | null {
  // latest_seq is only an upper bound (it counts whispers I cannot see), so the newest I can see is what the row shows
  // (its preview is the newest visible message) or the last event it counted.
  const seen = Math.max(state.preview?.seq ?? (state.origin === 'event' ? 0 : state.latest_seq), state.origin === 'event' ? state.seen_seq : 0)
  if (lastReadSeq < seen) return null
  if (!state.first_unread && state.calls === 0 && lastReadSeq <= state.seen_seq) return state
  return { ...state, first_unread: null, calls: 0, first_call: null, latest_call: null, seen_seq: Math.max(state.seen_seq, lastReadSeq) }
}

/**
 * The preview line of each list_chat_previews-shaped row (null = nothing visible): what my_list and the
 * head event carry. A message still waiting for an agent to take it is not a preview (its bubble says so).
 */
async function previewValues(
  rows: ReadonlyArray<Record<string, unknown> | null>, signal?: AbortSignal, onReferenceRead?: () => void,
): Promise<Array<PreviewValue | null>> {
  // No time = no visible message: no preview (❌ String(null) as a date — the list assembler parses it).
  const shown = rows.map(row => row && row.created_at != null && !isPendingDelivery(row as Parameters<typeof isPendingDelivery>[0]) ? row : null)
  const lines = await messagePreviewLines(shown.flatMap(row => row ? [{
    preview: typeof row.preview === 'string' ? row.preview : null,
    source: typeof row.preview_source === 'string' ? row.preview_source : null,
    truncated: row.preview_source_truncated === true,
  }] : []), signal, onReferenceRead)
  let next = 0
  return shown.map(row => {
    if (!row) return null
    const line = lines[next++]
    return {
      chat_id: String(row.chat_id),
      created_at: String(row.created_at),
      // Only a row that quotes has its source: the quote is replaced by its summary first, then cut.
      preview: line == null ? null : composerCardLine(line),
      send_group_size: typeof row.send_group_size === 'number' ? row.send_group_size : null,
      // A system row as the last message: the list says it in the viewer's language (systemNotice.ts).
      notice: parseSystemNotice(row as Parameters<typeof parseSystemNotice>[0]),
      seq: typeof row.seq === 'number' ? row.seq : null,
    }
  })
}

/** 请求过的键一律落位:读到 = 值,没读到 = null(tombstone,spec I3)。 */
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
