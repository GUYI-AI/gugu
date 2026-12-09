// @@@chat-projection — 渲染进程聊天投影的推进代数(纯函数、零 IO)。
//
// 合同在 product spec…/conversation-data/chat-projection/spec.md。本文件只承载那份合同里
// **代数**的那一半:键空间、按键版本格的 join、单飞/脏位规划、闭包、纯装配。
// 取数与账本在 chatProjection.ts;两者分开是为了让性质测试能直接驱动代数本体,
// 而不是驱动一份会与产品漂移的第二实现。
//
// 为什么是 join 而不是「后到的赢」:把归并定成「按键取戳最大者」之后,收敛、幂等、
// 与到达顺序无关这三件事就是这个代数的**定理**(见 spec 的 I1–I4),不再是调用点要守的纪律。

import { replaceEqualDeep } from '@tanstack/react-query'
import { historyTime } from '@gugu/core/shared/conversationHistoryTime'
import { IN_FILTER_CHUNK } from '@gugu/core/shared/inChunks'
import type { SystemNotice } from '@gugu/core/shared/ui/systemNotice'
import type { ChatItem, ChatKind, ChatMessagePosition, ChatStatus, GroupMemberRole, NotificationLevel } from '@gugu/core/shared/types/chat'
import { compareChatsByActivityDesc, fallbackChatName, isRoomChat } from '@gugu/core/shared/ui/chatModels'

/** 实体族 = 批量取数的单位:一个族一波,该族这一轮要的键按**有界批**放进 `in()`(见 FAMILY_BATCH_KEYS)。 */
const ENTITY_FAMILIES = [
  'chat', 'membership', 'identity', 'line', 'override', 'roster',
] as const
export type EntityFamily = typeof ENTITY_FAMILIES[number]

const FAMILY_SET: ReadonlySet<string> = new Set(ENTITY_FAMILIES)

/**
 * @@@in-filter-budget — 一发能带多少键,由**实测的传输预算**推出;那个预算与推导只有**一处**属主:
 * `@gugu/core/shared/inChunks` 的 `IN_FILTER_CHUNK`(#5458)。本文件 ❌ 不再自己算一份 ——
 * 两个数必然漂移,而漂掉的那个只在会话多的账号上错。
 *
 * 需要的背景一句话:带**真实用户 session** 的 `in()` 在 URL 约 3.34–3.53 KiB 之间越界,失败是网络层
 * `net::ERR_FAILED`(JS 侧 = `TypeError: Failed to fetch`)—— 不是 HTTP 状态码,请求根本没发出去,
 * 所以只能在**规划期**就不越界。完整实测表、仪器与阳控读数在那个常量的注释里,
 * 合同在 spec 的「键空间」一节。
 *
 * ⇒ 一波的发数 = `Σ ⌈键/K_族⌉`,批间并行 ⇒ **仍是一波**;有界批只放大发数,不放大串行深度。
 */
const FAMILY_BATCH_KEYS: Readonly<Record<ReadFamily, number>> = {
  identity: IN_FILTER_CHUNK,
  // my_list reads at most 200 conversations at once.
  line: 200,
  // list_rosters reads at most 200 rooms by id.
  roster: 200,
}

/**
 * @@@line-carries — the families that have a read of their own. A conversation, my seat in it and its aliases (the
 * `chat`, `membership` and `override` cells) have none: the line read (my_list) answers them alongside the line, so a
 * key of theirs is read as the lines it settles (`readAs`).
 */
export type ReadFamily = 'identity' | 'line' | 'roster'

/**
 * The keys whose read settles `key`. A contact's alias reaches the list only on our direct conversation's row: a
 * contact I have no conversation with has nothing here to read (the contacts domain holds that alias).
 */
export function readAs(key: EntityKey, chatsOf: (userId: string) => Iterable<string>): EntityKey[] {
  const { family, id } = splitKey(key)
  switch (family) {
    case 'chat': return [entityKey('line', id)]
    case 'membership': return [entityKey('line', splitMembershipId(id).chatId)]
    case 'override': return id.startsWith('group/')
      ? [entityKey('line', id.slice('group/'.length))]
      : [...chatsOf(id)].map(chatId => entityKey('line', chatId))
    default: return [key]
  }
}

/** 把一族这一轮的键切成有界批(批间并行)。键数为 0 时没有批 —— ❌ 不发空 `in()`。 */
export function batchFamilyKeys(family: ReadFamily, ids: readonly string[]): string[][] {
  const limit = FAMILY_BATCH_KEYS[family]
  if (ids.length === 0) return []
  if (!(limit > 0)) throw new Error(`family ${family} has a non-positive batch limit`)
  if (ids.length <= limit) return [[...ids]]
  const batches: string[][] = []
  for (let index = 0; index < ids.length; index += limit) batches.push(ids.slice(index, index + limit))
  return batches
}

/** 稳定键 = `<族>:<id>`。membership 的 id 是 `<chatId>/<userId>`。 */
export type EntityKey = string

export function entityKey(family: EntityFamily, id: string): EntityKey {
  if (!FAMILY_SET.has(family)) throw new Error(`unknown entity family: ${family}`)
  if (!id) throw new Error(`entity key requires an id (family ${family})`)
  if (id.includes(':')) throw new Error(`entity id must not contain ':' (${family}:${id})`)
  return `${family}:${id}`
}

export function membershipId(chatId: string, userId: string): string {
  if (!chatId || !userId) throw new Error('membership key requires chatId and userId')
  return `${chatId}/${userId}`
}

export function splitKey(key: EntityKey): { family: EntityFamily; id: string } {
  const index = key.indexOf(':')
  if (index <= 0) throw new Error(`malformed entity key: ${key}`)
  const family = key.slice(0, index)
  if (!FAMILY_SET.has(family)) throw new Error(`malformed entity key: ${key}`)
  return { family: family as EntityFamily, id: key.slice(index + 1) }
}

export function splitMembershipId(id: string): { chatId: string; userId: string } {
  const index = id.indexOf('/')
  if (index <= 0) throw new Error(`malformed membership id: ${id}`)
  return { chatId: id.slice(0, index), userId: id.slice(index + 1) }
}

// ── 值形状(投影消费的那部分权威列,不是整行) ────────────────────────────────

export type ChatValue = {
  id: string
  public_id: number | null
  kind: ChatKind
  status: ChatStatus
  name: string | null
  avatar_url: string | null
  created_at: string
  next_message_seq: number
  pinned_message_id: string | null
  // @@@5856 话题的溯源指针(仅 kind==='topic' 非空)。
  source_chat_id: string | null
  source_message_id: string | null
  // A direct conversation's peer, as the list read names it (the other seat I can see).
  peer_user_id: string | null
}

export type MembershipValue = {
  chat_id: string
  user_id: string
  last_read_seq: number
  version: number
  /** Moved by pin and mute only (`version` by reads): what a local pin or mute is held against. */
  settings_version: number
  notification_level: NotificationLevel
  is_pinned: boolean
  updated_at: string
  joined_at: string
  inbox_published: boolean
  conversation_deleted_at?: string | null
  native_personal_activity_at?: string | null
  native_personal_activity_revision?: string
  personal_state_observed_revision?: string
  role: GroupMemberRole | null
}

/** 完整的 display identity 行(装配只用它的**存在性**,消费者要整行)。 */
type IdentityValue = { id: string } & Record<string, unknown>
/**
 * @@@list-line — what a conversation's list row shows that changes with its messages, read whole by my_list and
 * kept current by its channels: the last visible message (preview), the latest seq, and my unread (delivery contract
 * §2: the first unread, how many call on me, the first explicit call). `order` is the channel number the value is as
 * of (@@@list-order): its group's head_seq for a group or topic, its latest_seq for a direct chat. `seen_seq` is the
 * replayable-attention mark (listRowAttention.ts). `origin`: a read or a channel event (joinCell).
 */
export type LineValue = {
  chat_id: string; preview: PreviewValue | null; latest_seq: number
  latest_call?: ChatItem['latest_call']
  first_unread: ChatMessagePosition | null; calls: number; first_call: ChatMessagePosition | null
  order: number; seen_seq: number; origin: 'read' | 'event'
  /** A read line's unread was computed against my seat at this version (my_list reads both in one row). */
  seat_version?: number
}
type PresenceValue = { id: string; online: boolean }
/** viewer-scoped 最后一条可见消息:gated 成员看到的活动可能与 chat 行不同。 */
export type PreviewValue = { chat_id: string; created_at: string | null; preview: string | null; notice: SystemNotice | null
  /** Files sent at once: drawn as their count in the viewer's language (chatPreviewText), not stored as words. */
  send_group_size?: number | null
  /** The message it shows (null: a row read before previews named it). */
  seq?: number | null }
type OverrideValue = { alias: string | null }
/** One seat of a room's roster, as list_rosters gives it. */
export type RosterSeat = { user_id: string; role: GroupMemberRole | null; type: string; listen_mode: string | null }
/**
 * @@@roster-cell — who has a seat in one room, read whole (list_rosters: an answered room is always whole, so seats not
 * in it are gone); `v` is the room's roster version, the number a head `roster` event carries.
 */
export type RosterValue = { chat_id: string; v: number; seats: readonly RosterSeat[] }

export type EntityValue =
  | ChatValue | MembershipValue | IdentityValue | LineValue | PresenceValue | OverrideValue | RosterValue

/**
 * 一格缓存。`value === null` 表示**权威读没有返回该行** —— 那本身就是 tombstone,
 * 所以删除不需要特例(spec I3)。`stamp` 是发出该次取数时的游标,十进制字符串。
 */
export type Cell = { readonly value: EntityValue | null; readonly stamp: string }

export type ProjectionCache = ReadonlyMap<EntityKey, Cell>

const DECIMAL = /^(0|[1-9]\d*)$/

export function assertRevision(value: string, label: string): string {
  if (typeof value !== 'string' || !DECIMAL.test(value)) {
    throw new Error(`${label} must be a decimal revision string, got ${String(value)}`)
  }
  return value
}

/** 戳比较。BigInt —— revision 是 Postgres BIGINT,穿 JSON 时必须保持十进制字符串。 */
export function compareStamp(left: string, right: string): number {
  const a = BigInt(assertRevision(left, 'stamp'))
  const b = BigInt(assertRevision(right, 'stamp'))
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * ⊕ 的按键分量:取戳最大者。这是「按键版本格」上的 **join** ——
 * 可交换、可结合、幂等。戳相等时两个结果必然来自同一发(按键单飞,spec I2),故取任一;
 * 我们取既有值,使 join 在戳相等时是恒等映射(幂等的最强形式)。
 */
export function joinCell(current: Cell | undefined, incoming: Cell): Cell {
  if (!current) return incoming
  // @@@list-order — a read is the server's value at that moment, and reads of one key are serial: a newer read replaces
  // an older one. The channel number only decides between an event and a read: a value from events as of a number the
  // read has not reached stays; one the read has reached is replaced by it.
  const left = channelOrdered(current.value), right = channelOrdered(incoming.value)
  if (left && right) {
    if (right.origin === 'read') return left.origin === 'read' || right.order >= left.order ? incoming : current
    return right.order > left.order ? incoming : current
  }
  // @@@roster-cell — a roster is ordered by its own version (a re-read on a head `roster` event lands at the same cursor);
  // a read that did not answer the room (not mine any more) replaces it.
  if (isRoster(current.value) && (incoming.value === null || isRoster(incoming.value))) return joinRoster(current, incoming)
  // @@@seat-order — my seat has two halves, each as of its own version: what I read (`version`: last_read_seq) and my
  // settings (`settings_version`: pin, mute). Each half comes from whichever side holds the newer version, so a read
  // started before a change I already hold does not take that half back, and a read that carries a change made
  // elsewhere (I read on another device) is taken even at the cursor the seat already has.
  if (isSeat(current.value) && isSeat(incoming.value)) return joinSeat(current, incoming)
  // A my_list read that found no row (no longer in my list) is newer than the line it finds, and a line read after it
  // is newer than that nothing.
  if ((left && incoming.value === null) || (right?.origin === 'read' && current.value === null && !channelOrdered(current.value))) return incoming
  return compareStamp(incoming.stamp, current.stamp) > 0 ? incoming : current
}

function joinRoster(current: Cell, incoming: Cell): Cell {
  return incoming.value === null || (incoming.value as RosterValue).v >= (current.value as RosterValue).v ? incoming : current
}

function joinSeat(current: Cell, incoming: Cell): Cell {
  const held = current.value as MembershipValue, got = incoming.value as MembershipValue
  const base = compareStamp(incoming.stamp, current.stamp) >= 0 ? incoming : current
  const read = got.version >= held.version ? got : held
  const settings = got.settings_version >= held.settings_version ? got : held
  const value: MembershipValue = { ...(base.value as MembershipValue), version: read.version, last_read_seq: read.last_read_seq,
    settings_version: settings.settings_version, is_pinned: settings.is_pinned, notification_level: settings.notification_level }
  return sameSeat(value, current.value) ? current : { value: value as unknown as Cell['value'], stamp: base.stamp }
}

function isSeat(value: EntityValue | null): value is MembershipValue & EntityValue {
  if (!value || typeof value !== 'object') return false
  const { version, settings_version, last_read_seq } = value as Partial<MembershipValue>
  return typeof version === 'number' && typeof settings_version === 'number' && typeof last_read_seq === 'number'
}

function sameSeat(a: MembershipValue, b: EntityValue | null): boolean {
  const other = b as MembershipValue
  return (Object.keys(a) as Array<keyof MembershipValue>).every(key => a[key] === other[key])
    && Object.keys(other).length === Object.keys(a).length
}

function isRoster(value: EntityValue | null): value is RosterValue {
  return !!value && typeof value === 'object' && Array.isArray((value as { seats?: unknown }).seats)
}

function channelOrdered(value: EntityValue | null): { order: number; origin: 'read' | 'event' } | null {
  if (!value || typeof value !== 'object') return null
  const { order, origin } = value as { order?: unknown; origin?: unknown }
  return typeof order === 'number' && (origin === 'read' || origin === 'event') ? { order, origin } : null
}

/** 该键是否已新鲜到足以覆盖 revision r —— 已新鲜就**一发都不打**(spec I3 的「重放免费」)。 */
function isFresh(cache: ProjectionCache, key: EntityKey, revision: string): boolean {
  const cell = cache.get(key)
  return !!cell && compareStamp(cell.stamp, revision) >= 0
}

// ── operation → 它命名了哪些键 ───────────────────────────────────────────────

export type ProjectionOperation = {
  revision: string
  event: string
  chatId: string | null
  entityId: string | null
  /** An alias edit carries its value: the override cell is written from it, nothing is read (readAliasChange). */
  alias?: { alias: string | null }
  /** agent_changed for a removal carries removed_at: the identity cell is written from it, nothing is read. */
  removedAt?: string
}

/** The override cell an alias edit writes: a contact's, or my name for a group. */
export function aliasKey(operation: ProjectionOperation): EntityKey {
  if (operation.event === 'chat_meta_changed') return entityKey('override', `group/${operation.chatId ?? ''}`)
  if (!operation.entityId) throw new Error(`${operation.event} alias change requires its contact`)
  return entityKey('override', operation.entityId)
}

/**
 * 一条 operation 命名的键。用 `resource_key` **定位要读什么**,
 * ❌ 不把 payload 当第二份业务真相(spec「投影是什么」)。
 * 未知 event 响亮失败 —— 静默忽略会让收敛证明的前提悄悄失效。
 */
function operationKeys(operation: ProjectionOperation): EntityKey[] {
  if (operation.alias || operation.removedAt) return []
  const { event, chatId, entityId } = operation
  switch (event) {
    // A rename or a new avatar reaches the row as a row event on the group's head channel; this keeps only my own
    // name for the group.
    case 'chat_meta_changed':
      return [entityKey('override', `group/${chatId ?? ''}`)]
    default:
      return relationOperationKeys(event, entityId)
  }
}

function relationOperationKeys(event: string, entityId: string | null): EntityKey[] {
  switch (event) {
    case 'agent_changed':
      if (!entityId) throw new Error(`${event} revision requires entity_id`)
      return [entityKey('identity', entityId)]
    case 'friendship_changed':
    case 'friend_requests_changed':
      return entityId ? [entityKey('override', entityId)] : []
    // 这些 event 不投影进会话列表(有各自的属主面),但必须被承认 —— 承认为「零键」
    // 与「未知 event」是两件事,后者响亮失败。presence 的属主是 agentPresenceStore(用户频道上的
    // agent_presence_changed);S1c 起修订流不再写 presence_changed,之前写下的行只承认、不读。
    // group_collab_changed 同理:服务端仍为已发布的客户端写它,本客户端的工作板跟房间的 tasks 版本(@@@board-version)。
    case 'presence_changed':
    case 'group_collab_changed':
    case 'group_invitations_changed':
    case 'workspace_changed':
    case 'device_changed':
    case 'gugu_decision_event':
      return []
    default:
      throw new Error(`unknown account revision event: ${event}`)
  }
}

// ── 规划:脏位 + 按键单飞(spec I2) ────────────────────────────────────────

export type PlannerState = {
  /** 已被命名、但还没读到能覆盖该 revision 的值。值 = 需要覆盖的最高 revision。 */
  readonly dirty: ReadonlyMap<EntityKey, string>
  /** 在途的键 → 发出时的戳。同一键在途时不发第二发(单飞)。 */
  readonly inflight: ReadonlyMap<EntityKey, string>
}

export const EMPTY_PLANNER: PlannerState = { dirty: new Map(), inflight: new Map() }

/**
 * 观察一批 operation:命名的键若已新鲜则**不入脏**(重放免费);否则记下它需要覆盖的最高 revision。
 * 在途的键照样入脏 —— 在途那发的戳可能早于本 operation,落地后按脏位重取(spec I2)。
 */
export function observe(
  state: PlannerState,
  cache: ProjectionCache,
  operations: readonly ProjectionOperation[],
): PlannerState {
  let next = state
  for (const operation of operations) {
    assertRevision(operation.revision, 'operation revision')
    next = observeKeys(next, cache, operationKeys(operation), operation.revision)
  }
  return next
}

/**
 * 同一条规则的**键集合**入口:不来自某条 operation 的一组键(整表读之后,行里点名而缓存里没有的人)。
 * 走这里 ⇒ 快照与增量共用同一个新鲜度闸:**同一游标上重跑的快照,键已新鲜 ⇒ 一发都不打**
 * (spec I3「重放不是无害,是免费」;从前 `hydrate` 绕开这个闸直接标脏,于是同一游标被整轮重读一遍)。
 */
export function observeKeys(
  state: PlannerState,
  cache: ProjectionCache,
  keys: Iterable<EntityKey>,
  revision: string,
): PlannerState {
  assertRevision(revision, 'observed revision')
  let dirty: Map<EntityKey, string> | null = null
  for (const key of keys) {
    if (isFresh(cache, key, revision)) continue
    const inflightStamp = state.inflight.get(key)
    if (inflightStamp && compareStamp(inflightStamp, revision) >= 0) continue
    const existing = (dirty ?? state.dirty).get(key)
    if (existing && compareStamp(existing, revision) >= 0) continue
    dirty ??= new Map(state.dirty)
    dirty.set(key, revision)
  }
  return dirty ? { dirty, inflight: state.inflight } : state
}

/**
 * 这一波该取哪些键:脏且不在途。按族分组、每族切成**有界批**(`FAMILY_BATCH_KEYS`)——
 * 批间并行、族间并行 ⇒ **仍是一波**(spec I5)。返回的 state 把它们记为在途、从脏位移除。
 *
 * 分批放在这里(纯规划)而不是放在每个读函数里,是为了让「请求形状的上界」只有一个属主:
 * 调用方拿到的就已经是可以直接发的批,**没有一个可以忘记分批的入口**,账本也因此数得到真发数。
 * A key of a family with no read of its own is read as its lines (@@@line-carries); `claimed` is every key this wave
 * takes in flight, as named.
 */
export function planWave(
  state: PlannerState,
  stamp: string,
  chatsOf: (userId: string) => Iterable<string>,
): { groups: Map<ReadFamily, string[][]>; claimed: EntityKey[]; next: PlannerState } {
  assertRevision(stamp, 'wave stamp')
  const read = new Map<ReadFamily, Set<string>>()
  const claimed: EntityKey[] = []
  const dirty = new Map(state.dirty)
  const inflight = new Map(state.inflight)
  for (const [key, needed] of state.dirty) {
    if (inflight.has(key)) continue
    if (compareStamp(stamp, needed) < 0) continue // 游标还没走到,这一发读不出它要的那次写入
    for (const readKey of readAs(key, chatsOf)) {
      const { family, id } = splitKey(readKey)
      const bucket = read.get(family as ReadFamily)
      if (bucket) bucket.add(id)
      else read.set(family as ReadFamily, new Set([id]))
    }
    claimed.push(key)
    dirty.delete(key)
    inflight.set(key, stamp)
  }
  const groups = new Map<ReadFamily, string[][]>()
  for (const [family, ids] of read) groups.set(family, batchFamilyKeys(family, [...ids].sort()))
  return { groups, claimed, next: { dirty, inflight } }
}

/** 一波落地:从在途移除。仍留在脏位的键(落地期间又被命名)下一波再取。 */
export function settleWave(state: PlannerState, keys: Iterable<EntityKey>): PlannerState {
  const inflight = new Map(state.inflight)
  for (const key of keys) inflight.delete(key)
  return { dirty: state.dirty, inflight }
}

/**
 * 一波**失败**:在途的键退回脏位,需要覆盖的 revision 至少是这一发的戳。
 *
 * 这是 I1/I4 的失败支,不是重试:失败的一发**没有**产生任何值,所以那些键既不该留在缓存里冒充新鲜,
 * 也不该留在在途表里 —— 留在在途表里的键 `planWave` 永远不再规划它(单飞的定义),于是一次网络抖动
 * 会让那些键**再也读不到**,症状是一个再也不更新的角落(实测:冷启那一波失败之后,
 * 后续每次 wake 都规划出空波、`requests=0`,派发方把「什么都没做」当成功确认,列表就永久停在空态)。
 * 退回脏位之后,恢复由既有机制自己完成:下一次 wake 的 `planWave` 会重新把它们规划进去。
 */
export function releaseWave(state: PlannerState, keys: Iterable<EntityKey>): PlannerState {
  const dirty = new Map(state.dirty)
  const inflight = new Map(state.inflight)
  for (const key of keys) {
    const stamp = inflight.get(key)
    if (stamp === undefined) continue
    inflight.delete(key)
    const existing = dirty.get(key)
    if (!existing || compareStamp(existing, stamp) < 0) dirty.set(key, stamp)
  }
  return { dirty, inflight }
}

// ── 批:折进同一次推进的若干次到达(单飞,批一级 —— 见 spec「单飞」那一节) ──────────

/** 一批 = 折进同一次推进的若干次到达。`head` 是它取数的戳,`from` 是最早那条 operation。 */
export type ProjectionBatch = { readonly head: string; readonly from: string; readonly trigger: readonly string[] }

/**
 * 把一次到达折进当前这一批:head 取较大者(更晚的游标只让这一批读得更新)、from 取较小者、
 * trigger 取并集。⚠️ ❌ 不是防抖 —— 它没有时钟,窗口的边界是「这一批还没开跑」。
 */
export function foldBatch(open: ProjectionBatch | null, arrival: ProjectionBatch): ProjectionBatch {
  assertRevision(arrival.head, 'batch head')
  assertRevision(arrival.from, 'batch from')
  if (!open) return arrival
  return {
    head: compareStamp(arrival.head, open.head) > 0 ? arrival.head : open.head,
    from: compareStamp(arrival.from, open.from) < 0 ? arrival.from : open.from,
    trigger: [...new Set([...open.trigger, ...arrival.trigger])],
  }
}

// ── 闭包:assemble 要用而缓存里没有的键(深度 ≤ 1,spec I5) ────────────────

/**
 * 缺失依赖 = 已在缓存里的会话所需、而缓存尚无的键。人(身份格)随列表与名册的读一起来(@@@identity-cell),这里只问
 * 「我的身份」、会话的行与备注;不会引入新会话 ⇒ 闭包深度 ≤ 1,
 * 因此第二波之后必然为空;不为空就响亮失败,❌ 不循环补拉。
 */
export function missingDependencies(
  cache: ProjectionCache,
  viewerId: string,
  // @@@incremental-list: a wave only asks about the keys it just settled — the cells already in the cache had their
  // closure checked when they arrived. Default (snapshot / tests): every key in the cache.
  keys: Iterable<EntityKey> = cache.keys(),
): EntityKey[] {
  const missing = new Set<EntityKey>()
  if (!cache.has(entityKey('identity', viewerId))) missing.add(entityKey('identity', viewerId))
  const need = (key: EntityKey) => { if (!cache.has(key)) missing.add(key) }
  for (const key of keys) {
    const cell = cache.get(key)
    if (!cell?.value) continue
    const { family, id } = splitKey(key)
    if (family === 'chat') {
      // 会话要它的列表行(预览与未读);群还要群备注。
      need(entityKey('line', id))
      if ((cell.value as ChatValue).kind === 'group') need(entityKey('override', `group/${id}`))
      // The peer's identity comes with the list read (@@@identity-cell); its alias is an override cell.
      const peer = (cell.value as ChatValue).peer_user_id
      if (peer) need(entityKey('override', peer))
    } else if (family === 'membership') {
      const { chatId, userId } = splitMembershipId(id)
      // 我的成员行**蕴含**它的会话:成员行在、chat 行不在,就是那条会话刚被发布进收件箱。
      if (userId === viewerId) { need(entityKey('chat', chatId)); continue }
      need(entityKey('identity', userId))
      // 对端会话(dm)的对端:装配要它的 identity **与** override(备注名)。
      // ⚠️ override 也必须在闭包里 —— 装配消费它,不问就等于冷启静默丢掉所有联系人备注。
      const kind = (cache.get(entityKey('chat', chatId))?.value as ChatValue | null | undefined)?.kind
      if (kind === 'dm') need(entityKey('override', userId))
    }
  }
  return [...missing].sort()
}

// ── 装配:纯函数、零 IO ─────────────────────────────────────────────────────

/** Keep an equal published object whole; a changed input remains the incoming object. */
export function shareObject<T extends object>(current: T | undefined, next: T): T {
  return current && replaceEqualDeep(current, next) === current ? current : next
}

// @@@one-row-object — a conversation row exists once in memory as a list row. The projection mints it; the chat list,
// the projection's own snapshot and every derived list share that object. When a list is rebuilt, an unchanged row
// stays the object the list already held and a changed row is the new object itself — never a copy of it. (A copy
// is one more resident generation per conversation: every holder of an older list keeps a full set of rows alive.)
// Matching is by id, not by position: a new message moves one row to the top and must not turn every row below it
// into a new object. The repository's durable-shaped row (no read_state_version) is the one other copy, by contract.
export function shareRows<T extends { id: string }>(current: readonly T[], next: readonly T[]): T[] {
  const byId = new Map(current.map(row => [row.id, row]))
  let unchanged = current.length === next.length
  const shared = next.map((row, index) => {
    const kept = shareObject(byId.get(row.id), row)
    if (kept !== current[index]) unchanged = false
    return kept
  })
  return unchanged ? current as T[] : shared
}

/** What assembling one conversation reads: a cell value by key. */
export type AssembleSource = {
  value<T extends EntityValue>(family: EntityFamily, id: string): T | undefined
  stamp(family: EntityFamily, id: string): string | undefined
}

/** List order: most recent activity first; equal activity by id, so a full and an incremental assemble agree. */
export function compareListRows(left: ChatItem, right: ChatItem): number {
  return compareChatsByActivityDesc(left, right)
}

/** One conversation's list row, or null when it is not in the list (not published, deleted, peer not resolved yet). */
function assembleChat(source: AssembleSource, viewerId: string, chatId: string): ChatItem | null {
  const chat = source.value<ChatValue>('chat', chatId)
  if (!chat) return null
  if (chat.status !== 'active' && chat.status !== 'stopped' && chat.status !== 'paused') return null
  const own = source.value<MembershipValue>('membership', membershipId(chat.id, viewerId))
  // inbox publication 是独立事实,不是 membership 副作用(conversation-data):
  // 没发布的会话不进列表。
  if (!own || !own.inbox_published || own.conversation_deleted_at) return null
  const isPeerChat = chat.kind === 'dm'
  const peerUserId = isPeerChat ? chat.peer_user_id : null
  // 身份引用只存稳定 id;peer 身份缺行时不把 name='' 当成功投影 ⇒ 该行不发布。
  if (isPeerChat && (!peerUserId || !source.value('identity', peerUserId))) return null
  const line = source.value<LineValue>('line', chat.id) ?? null
  // my_list read this conversation and listed no row (@@@list-line): it is not in my list now — my agent archived, my
  // seat hidden. Read, not unread: a line never read yet stays undecided.
  if (!line && source.stamp('line', chat.id) !== undefined) return null
  return assembleChatRow(source, chat, own, peerUserId, line)
}

function assembleChatRow(
  source: AssembleSource, chat: ChatValue, own: MembershipValue,
  peerUserId: string | null, line: LineValue | null,
): ChatItem {
  const activity = readChatListActivity(line?.preview ?? null, own)
  const notificationLevel = own.notification_level
  return {
    id: chat.id,
    public_id: chat.public_id,
    kind: chat.kind,
    status: chat.status,
    ...chatRowPeople(source, chat, peerUserId),
    created_at: chat.created_at,
    ...activity,
    first_unread: line?.first_unread ?? null,
    calls: line?.calls ?? 0,
    first_call: line?.first_call ?? null,
    latest_call: line?.latest_call ?? null,
    pinned_message_id: chat.pinned_message_id,
    last_read_seq: own.last_read_seq,
    read_state_version: own.version,
    member_updated_at: own.updated_at,
    // A channel event moves the line past what the chat row was read at.
    next_message_seq: Math.max(chat.next_message_seq, (line?.latest_seq ?? 0) + 1),
    is_pinned: own.is_pinned,
    settings_version: own.settings_version,
    notification_level: notificationLevel,
    is_muted: notificationLevel === 'none',
    my_role: isRoomChat(chat.kind) ? own.role : undefined,
    source_chat_id: chat.source_chat_id,
    source_message_id: chat.source_message_id,
    native_personal_activity_revision: own.native_personal_activity_revision,
    personal_state_observed_revision: own.personal_state_observed_revision,
  }
}

function chatRowPeople(source: AssembleSource, chat: ChatValue, peerUserId: string | null) {
  return {
    peer_user_id: peerUserId,
    peer_alias: peerUserId ? (source.value<OverrideValue>('override', peerUserId)?.alias ?? null) : null,
    alias: chat.kind === 'group' ? (source.value<OverrideValue>('override', `group/${chat.id}`)?.alias ?? null) : null,
    avatar: isRoomChat(chat.kind) ? (chat.avatar_url ?? null) : null,
    name: isRoomChat(chat.kind) ? (chat.name ?? fallbackChatName(chat.kind)) : '',
  }
}

function readChatListActivity(preview: PreviewValue | null, own: MembershipValue) {
  // The line is read with the conversation; no preview there means none for me (all whispers to others).
  const messageAt = preview?.created_at ?? null
  const nativeAt = own.native_personal_activity_at
  const nativeNewer = !!nativeAt && (!messageAt || historyTime(nativeAt) > historyTime(messageAt))
  return {
    last_message_at: nativeNewer ? nativeAt : messageAt,
    last_message_preview: nativeNewer || !messageAt ? null : preview!.preview,
    last_message_notice: messageAt && !nativeNewer ? preview?.notice ?? null : null,
    last_message_send_group_size: messageAt && !nativeNewer ? preview?.send_group_size ?? null : null,
    native_personal_activity_at: nativeAt ?? null,
  }
}

/**
 * assemble : C → 会话列表。**纯函数、零 IO** —— 于是「界面为什么长这样」永远只由 C 回答,
 * 不必回答「哪次请求先到」(spec「投影是什么」)。冷启快照走这里(读一遍整个缓存);增量走 reassemble。
 */
export function assemble(cache: ProjectionCache, viewerId: string): ChatItem[] {
  if (!viewerId) throw new Error('assemble requires the viewer id')
  const values = new Map<EntityFamily, Map<string, EntityValue>>()
  for (const [key, cell] of cache) {
    if (!cell.value) continue
    const { family, id } = splitKey(key)
    let bucket = values.get(family)
    if (!bucket) values.set(family, bucket = new Map())
    bucket.set(id, cell.value)
  }
  const source: AssembleSource = {
    value: <T extends EntityValue>(family: EntityFamily, id: string) => values.get(family)?.get(id) as T | undefined,
    stamp: (family, id) => cache.get(entityKey(family, id))?.stamp,
  }
  const rows: ChatItem[] = []
  for (const chatId of values.get('chat')?.keys() ?? []) {
    const row = assembleChat(source, viewerId, chatId)
    if (row) rows.push(row)
  }
  return rows.sort(compareListRows)
}

/**
 * @@@incremental-list — 增量:上一版列表里只有 `touched` 这几条会话重拼,其余行原样沿用;重拼的行按序插回。
 * 每条消息的代价跟它碰到的会话数成正比,❌ 不随会话总数涨(owner O(1) 判据)。
 */
export function reassemble(
  rows: readonly ChatItem[],
  touched: ReadonlySet<string>,
  source: AssembleSource,
  viewerId: string,
): ChatItem[] {
  if (touched.size === 0) return rows as ChatItem[]
  const previous = new Map<string, ChatItem>()
  const next = rows.filter(row => {
    if (!touched.has(row.id)) return true
    previous.set(row.id, row)
    return false
  })
  for (const chatId of touched) {
    let row = assembleChat(source, viewerId, chatId)
    if (!row) continue
    const held = previous.get(chatId)
    // This assembly is not published yet; reuse its unchanged nested member arrays as well.
    if (held) row = replaceEqualDeep(held, row)
    let low = 0, high = next.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (compareListRows(next[middle]!, row) <= 0) low = middle + 1
      else high = middle
    }
    next.splice(low, 0, row)
  }
  return next
}

/** Which conversations' rows a set of changed keys can change. A person's identity or alias reaches every conversation they are in. */
export function touchedChats(keys: Iterable<EntityKey>, chatsOf: (userId: string) => Iterable<string>): Set<string> {
  const touched = new Set<string>()
  for (const key of keys) {
    const { family, id } = splitKey(key)
    if (family === 'chat' || family === 'line' || family === 'roster') touched.add(id)
    else if (family === 'membership') touched.add(splitMembershipId(id).chatId)
    else if (family === 'override' && id.startsWith('group/')) touched.add(id.slice('group/'.length))
    else if (family === 'override' || family === 'identity') for (const chatId of chatsOf(id)) touched.add(chatId)
  }
  return touched
}
