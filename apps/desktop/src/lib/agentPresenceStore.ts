import { loadOnce } from './loadOnce'
import { recordPresenceBatch } from './perfCounters'
import { desktopIpc } from '../platform/desktopIpc'
import { rendererLogger } from './log'
import type { DeviceCommandHolding } from '@gugu/core/cloud/deviceCommands'
import { eventsChannel } from './chatChannelNames'
import { requests } from './connection/clock'
import { link } from './connection/link'
import { subscribeRosterChanges } from './rosterChanges'
import type { Readable } from './selectStore'
// 渲染层**唯一**的那张 agent 状态表:键是 agentId,值是「关于这个 agent 我观测到什么」。
// 会话列表、标题栏、头像、群成员、群汇总、会话里的运行条、composer 忙态 —— 全部读它,读法只有一种。
// ❌ 这里没有「按会话」的任何一维:一个 agent 在不在干活是它自己的事实,不是某条会话的属性
// (那一维正是 owner 2026-09-11 报的「群里工作中、单聊空闲」的来源)。
//
// 一个 agent 的状态有三根互相独立的轴(spec agent-status-vocabulary):
//   · 可达 —— 云端那一行(账号 / 设备 / 意图 / runtime);本机再核命令队列同源的持有事实
//   · 读数 —— 跑这个 agent 的宿主的状态写入者写下的那一句(基础态 + 附属态)
//   · 未读 —— 看的人自己的
// 读数只有一个写入者,走两条路:这台机器就是它的宿主时读本机流(宿主按 agent 的流,同一个写入者、路更短),
// 否则读云端那一行上的读数(宿主写 presence 时带上的同一句)。❌ 两条路比版本:本机有就是本机的。

import {
  parseAgentPresencePayload,
  type AgentPresencePayload,
} from '@gugu/core/cloud/agentPresenceProtocol'
import {
  deriveAgentReachability,
  displayStatusOf,
  readingOfPresenceProjection,
} from '@gugu/core/shared/ui/agentConversationStatusModels'
import {
  presentAgentStatus,
  type AgentStatusPresentation,
} from '@gugu/core/shared/agentStatusPresentation'
import { isDeviceOnline } from '@gugu/core/shared/enums/deviceModels'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import type { AgentStatusReading, AgentStatusView } from '@gugu/core/shared/agentStatus'
import type { ProviderBlocker, ProviderReviewGate } from './sessionpageAgentProjection'
import { displayStatus, type LifeStatus } from '@/session/shared/core/sessions/session-life'

/**
 * 本机宿主按 agent 的流里这个 agent 的那一条(spec agent-status-writer「宿主按 agent 的流」):这台机器就是它的
 * 宿主时才有。读数之外还带着只有宿主知道的两件事:审阅门与 provider 阻塞。
 */
export type LocalAgentStatus = {
  sessionId: string
  reading: AgentStatusReading | null
  unseen: boolean
  reviewGate: ProviderReviewGate | null
  providerBlocker: ProviderBlocker | null
  /** 声明了的状态来源读不出时的一句原因;`null` = 正常。 */
  statusSourceFault: string | null
  /** The session's lifecycle; null = session-life does not own it (terminal legs). */
  life: LifeStatus | null
}

export type AgentPresenceState = {
  agentUserId: string
  /** 粗分类(头像动效、群汇总、运行条、忙态),由 `presentation` 折出。 */
  status: AgentDisplayStatus
  /** 画成什么(tone、文案、动不动):可达 × 读数 → `presentAgentStatus`,与会话页、手机同一个函数。 */
  presentation: AgentStatusPresentation
  /** 这个 agent 此刻的读数:本机宿主的,没有才是云端那一行上的;`null` = 没有读数(老宿主、没有状态源)。 */
  reading: AgentStatusView | null
  /** 本机宿主按 agent 的流里的那一条;这台机器不是它的宿主时为 null。 */
  local: LocalAgentStatus | null
  payload: AgentPresencePayload | null
  deviceOnline: boolean
  error: string | null
  source: 'pending' | 'snapshot' | 'local-overlay'
  lastUpdatedAt: number
}

export type AgentPresenceListener = (state: AgentPresenceState) => void

// @@@3839 这个 store 持有的是**知识**,不是订阅。谁在看只决定两件事:谁会被通知,以及是否值得为这个
// agent 花网络。观测过的 agent 不因视图卸载被遗忘 —— 展示态是 (payload, now) 的函数,而 payload 自带
// 时间戳:心跳过期时按当前时钟重算自然落到「不在线」,不需要网络往返,也没有撒谎。
// 于是 `pending` 收紧回它本来的意思:**从未观测过这个 agent**。
// (在此之前 refCount 归零就删 entry,而 MainLayout 的 tab 是会整块卸载的兄弟块 → 每次切 tab 都把
// 刚确认过的事实全丢掉、从 pending 重来并再付一次往返。见 #3839 的 A 读数。)
//
// 缓存是有界的:没人看的 entry 只留最近看过的这么多个,被淘汰之后它**确实**回到「从未观测过」,
// 那时再显示 `确认中` 是诚实的。
// 装得下一个上千人的群:离开再进去,还新的一条也不重读。
const UNWATCHED_ENTRY_MAX = 5_000

type Entry = {
  agentUserId: string
  state: AgentPresenceState
  listeners: Set<AgentPresenceListener>
  /**
   * @@@presence-stay: whether this computer's command queue holds it, learned in stay `heldIn`; a read sent to learn it in
   * stay `askedIn`. A stay is one unbroken spell on one drawn device and one local binding (`stay` counts them): another
   * device, by a read or a push, or another binding begins the next. Asked once per stay, whatever that answers.
   */
  holding: DeviceCommandHolding | null
  stay: number
  heldIn: number
  askedIn: number
  // @@@presence-fresh - the one mark: `stale` counts the times this cell stopped being fresh (created, its channel stood
  // again, it moved device), `readOf` is the `stale` its last answered read was asked at. Fresh ⇔ equal, so a cell made
  // not fresh while a read is out stays not fresh after that read's answer.
  stale: number
  readOf: number
  /**
   * @@@presence-order: pushes applied. While an error is drawn, every push counted since cleared or replaced it: a read
   * asked at this very count is as new as the error, one asked before is older.
   */
  told: number
  /**
   * @@@presence-cross: what drew the result drawn (`from`), and whether it is a terminal answer (not_found / unauthorized,
   * no revision: `terminal`). A revision orders values, not whether this viewer may still see them; `heldBack`: the
   * greatest revision of a pushed value not drawn because it crossed a read's terminal answer.
   */
  from: 'read' | 'push' | null
  terminal: boolean
  heldBack: number
  /** In the next batch, or out: one read at a time per cell. */
  reading: boolean
  /** 最后一次有人看它的时刻:没人看的按它排淘汰先后。 */
  seenAt: number
  /** 本机宿主按 agent 的流里的那一条。没有本机腿、或这台机器不是它的宿主时为 null。 */
  local: LocalAgentStatus | null
}

const entries = new Map<string, Entry>()

let accountContext: { currentUserId: string | null } = { currentUserId: null }
/** Counts the accounts left: what was asked for one says nothing to the next. */
let identity = 0

// @@@3839 身份是缓存的边界:缓存里每一条都是**某个账号**观测到的,换了人就得重新观测。
export function setPresenceBusContext(ctx: { currentUserId: string | null }): void {
  const previousUserId = accountContext.currentUserId
  accountContext = ctx
  if (ctx.currentUserId === previousUserId) return
  // ⚠️ 只有**离开一个已登录身份**(登出 / 换人)才清空 —— 此前观测到的每一条都属于那个身份。
  // `null → 某个身份` 是**激活**,不是换人:那一刻屏上已经确认过的状态仍然是这个人自己的,
  // 把它打回 pending 只会在启动时白闪一次(shell 提交发生在会话列表已经订阅之后)。
  const leftAnIdentity = previousUserId !== null
  if (leftAnIdentity) {
    identity += 1
    for (const entry of [...entries.values()]) {
      // 没人看的直接丢。有人看的退回 pending —— 这正是 pending 唯一合法的场合:
      // 对**新身份**而言这个 agent 确实从未观测过。❌ 不许把上一个账号的绿点留在屏上。
      dropEntry(entry)
      if (entry.listeners.size === 0) continue
      Object.assign(entry, { ...newCell(entry.agentUserId), listeners: entry.listeners })
      entries.set(entry.agentUserId, entry)
      notify(entry)
    }
  }
  for (const entry of entries.values()) want(entry)
}

/**
 * What these agents show may have changed: each is no longer fresh. One somebody looks at is read again (@@@presence-fresh),
 * any other when it is looked at next.
 */
function noLongerFresh(changed: Iterable<Entry>): void {
  for (const entry of changed) {
    entry.stale += 1
    want(entry)
  }
}

// @@@presence-pushed — an agent's presence changes reach its viewers as `agent_presence_changed` on their user topic (one
// event per committing transaction and viewer, at most 50 ids each), each id with what get_agent_presence_batch answers of
// it as of the commit (`presences[id]`): applied as a read's answer is, and nothing is read.
type PresenceChange = { ids: string[]; presences: Record<string, unknown> }

function readAgentPresenceChanged(raw: unknown): PresenceChange | null {
  if (!raw || typeof raw !== 'object') return null
  const { agent_user_ids: ids, presences } = raw as { agent_user_ids?: unknown; presences?: unknown }
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id): id is string => typeof id === 'string' && id.trim() !== '')) return null
  if (!presences || typeof presences !== 'object' || Array.isArray(presences) || !ids.every(id => Object.hasOwn(presences, id))) return null
  return { ids, presences: presences as Record<string, unknown> }
}

/**
 * @@@presence-order — one cell, four kinds of input (every case has a cell in agentPresenceStore.test.ts):
 * - a pushed value: applied when its revision is greater than the drawn one's (or none is drawn), clearing the error;
 *   counted (`told`). Not greater: nothing. Over a read's terminal answer: not drawn, held back (@@@presence-cross).
 * - a pushed not_found / unauthorized: the error, counted; over a value a read drew, one read confirms it.
 * - a read value: current unless an error is drawn and a push landed since it was asked (a pushed not_found; not current,
 *   one read confirms it). Current:
 *   applied when its revision is greater, clearing the error. An equal revision orders nothing between two answers: one
 *   is applied (what changes without a revision, recent actions) only from the read's own generation, nothing pushed,
 *   made not fresh or answered since it was asked; a cell has one read out at a time, so no later read races it. Else,
 *   and when less, it only clears the error. Its holding is taken when it was asked for the device now drawn.
 * - a read without a value (not_found, unauthorized, malformed): the error when no push landed since it was asked; when
 *   the last was a value, what was drawn when it was asked with the error, and one read confirms it (@@@presence-cross).
 * - a read that failed: the error when no push landed since it was asked; it goes again on the clock (@@@presence-failed).
 * A terminal answer (no revision) and a value cross between a read and a push unordered: a revision orders values, not
 * whether this viewer may still see them. The answer is drawn, and one read confirms it; the same pushes again start none.
 * A confirmation below a value held back while it was out confirms nothing; the read owed for that one does.
 * After each: a desktop cell whose drawn device was not asked for its holding is read once for it, or, while a read is
 * out, when that answers (`owe`). Once per stay (@@@presence-stay): an answer without a value (not_found) or a failure
 * (retried on the clock) does not ask again; another drawn device (away and back too) or another binding does.
 */
function presenceChanged({ ids, presences }: PresenceChange): void {
  for (const id of ids) {
    const entry = entries.get(id)
    if (!entry) continue
    const answer = answerFor(id, presences)
    if (typeof answer !== 'string') {
      if (revisionOf(answer) <= Math.max(revisionOf(entry.state.payload), entry.heldBack)) continue
      // A read's terminal answer and this value cannot be ordered: the answer stays drawn, and one read confirms it.
      if (entry.terminal && entry.from === 'read') { entry.heldBack = revisionOf(answer); noLongerFresh([entry]); continue }
    }
    entry.told += 1
    if (typeof answer !== 'string') applyPayload(entry, answer, undefined, 'push')
    else {
      const crosses = !entry.terminal && entry.from === 'read' // a value a read drew: confirmed by one read
      applyTerminal(entry, answer, 'push')
      if (crosses) noLongerFresh([entry])
    }
    owe(entry)
  }
}

/** Whether this computer holds it is learned only by its read (agent-status-feed:holding), for the device it asked. */
function owe(entry: Entry): void {
  if (!desktopIpc() || !entry.state.payload?.deviceId || entry.heldIn === entry.stay || entry.askedIn === entry.stay || entry.reading) return
  entry.askedIn = entry.stay
  noLongerFresh([entry])
}

/** The holding learned in this stay; none otherwise. */
const heldOf = (entry: Entry): DeviceCommandHolding | null => entry.heldIn === entry.stay ? entry.holding : null

/** The next stay (@@@presence-stay): the one entry for another drawn device and another local binding alike. */
function nextStay(entry: Entry): void { entry.stay += 1 }

const loadConnection = loadOnce(() => import('./connection'))
/**
 * @@@presence-after-channel - their channel was asked for, or fell, and has not been answered since: nothing is read yet.
 * Read before it stands, all would be read once more when it does. Stood, refused, not answered in time, no connection:
 * each is an answer, and after it what is looked at is read.
 */
let channelAsked = false
function channelAnswered(stood: boolean): void {
  channelAsked = false
  if (stood) noLongerFresh(entries.values())
  else for (const entry of entries.values()) want(entry)
}

/**
 * Listen to this account's `agent_presence_changed` events. Each time the channel stands no agent is fresh any more: what
 * changed while it did not was told to nobody. The connection is loaded here, on subscribing, as the
 * network client is on reading (`presenceClient`): importing this table opens neither. Returns an unsubscribe.
 */
export function subscribeAgentPresenceChanges(userId: string): () => void {
  const log = rendererLogger('agent-presence')
  let stopped = false
  let unlisten: (() => void) | null = null
  channelAsked = true
  void loadConnection().then(({ listen }) => {
    if (stopped) return
    unlisten = listen(eventsChannel(userId), 'agent_presence_changed', (raw) => {
      const changed = readAgentPresenceChanged(raw)
      if (!changed) {
        log.error({}, 'Malformed agent_presence_changed event')
        return
      }
      presenceChanged(changed)
    }, (state) => {
      if (state === 'fell') channelAsked = true
      else channelAnswered(state === 'stood')
    })
  }).catch((error: unknown) => {
    log.error({ error }, 'Agent presence topic failed to open')
    if (!stopped) channelAnswered(false)
  })
  return () => {
    stopped = true
    channelAsked = false
    unlisten?.()
  }
}

/**
 * 一个房间的座位变了(@@@roster-changes):先前问不到的 agent 可能此刻看得到了 —— 它刚进了我在的群(审批过后才进群的 agent,
 * 卡上早已画着它)。服务端说「看不到」只是**那一刻**的事实,❌ 当成这个 agent 的终态一直留着;所以重问上次没问到的
 * (gugu-dev#181 80e):换了座位的那几个,不知道是谁时(没人看着的房间)全部。Presence itself arrives on the user topic
 * (`subscribeAgentPresenceChanges`). 返回一个退订。
 */
export function subscribeAgentPresenceRosters(viewerId: string): () => void {
  return subscribeRosterChanges((viewer, changes) => {
    if (viewer !== viewerId) return
    const anyone = changes.some(change => change.memberId === null)
    const seated = new Set(changes.map(change => change.left ? null : change.memberId))
    noLongerFresh([...entries.values()].filter(entry => entry.state.error && (anyone || seated.has(entry.agentUserId))))
  })
}

/**
 * 本机宿主按 agent 的流里这个 agent 的那一条(`null` = 它不再绑在这台机器的任何会话上)。
 * **这是这张表唯一的本机写入口** —— 产品里只允许 agentStatusFeedBridge 调它(渲染层的单属主;❌ 新增第二个
 * 写入者)。❌ 不要从某个会话面调:挂在视图上的写入者只在自己挂载那段时间里说话,它写下的状态在视图卸载之后
 * 没有人来收尾。先后由那座桥按宿主的版本排好,到这里的就是最新的一条。
 */
export function setLocalAgentStatus(agentUserId: string, local: LocalAgentStatus | null): void {
  if (!agentUserId) throw new Error('local agent status has no agent id')
  const entry = local ? ensureEntry(agentUserId) : entries.get(agentUserId)
  if (!entry || sameLocal(entry.local, local)) return
  const bindingChanged = entry.local?.sessionId !== local?.sessionId
  entry.local = local
  if (bindingChanged) { nextStay(entry); owe(entry) }
  reproject(entry)
}

/** What it shows after a local fact changed (its local row, whether this computer holds it); `cleared`: its error too. */
function reproject(entry: Entry, cleared = false): void {
  let projected = projectState(entry.state, Date.now(), entry.local, heldOf(entry))
  if (cleared && projected.error !== null) projected = { ...projected, error: null, lastUpdatedAt: Date.now() }
  if (projected === entry.state) return
  entry.state = projected
  notify(entry)
}

function sameLocal(a: LocalAgentStatus | null, b: LocalAgentStatus | null): boolean {
  if (a === null || b === null) return a === b
  return a.sessionId === b.sessionId
    && a.unseen === b.unseen
    && a.reviewGate === b.reviewGate
    && a.providerBlocker?.reason === b.providerBlocker?.reason
    && a.providerBlocker?.message === b.providerBlocker?.message
    && a.statusSourceFault === b.statusSourceFault
    && JSON.stringify(a.reading) === JSON.stringify(b.reading)
    && JSON.stringify(a.life) === JSON.stringify(b.life)
}

export function subscribeAgentPresence(
  agentUserId: string,
  listener: AgentPresenceListener,
): () => void {
  const entry = ensureEntry(agentUserId)
  const first = entry.listeners.size === 0
  entry.listeners.add(listener)
  if (first && link.state() === 'down' && !entry.reading) { requests.done(retryKey(entry)); want(entry, 0, true) }
  else want(entry)
  // Synchronous push so the caller doesn't have to special-case the first render.
  queueMicrotask(() => {
    if (entry.listeners.has(listener)) listener(entry.state)
  })
  return () => {
    if (!entry.listeners.delete(listener)) return
    if (entry.listeners.size > 0) return
    entry.seenAt = Date.now()
    if (!forgetting) queueMicrotask(forgetUnwatched) // a room left is thousands at once
    forgetting = true
  }
}

// @@@5912 读到的就是存着的那一条 —— 这里不再有「按当前时钟重算一次」。
// 设备在不在线是库给的结论(status),它变了会作为一次边沿推过来;本机叠加(activity / 批准门)
// 在写入那一刻就已经折进 state。⇒ 这个函数不可能给出与 state 不同的答案,所以它不再投影。
export function getAgentPresenceSnapshot(agentUserId: string): AgentPresenceState | null {
  return entries.get(agentUserId)?.state ?? null
}

// @@@3839 从未观测过某个 agent 时的状态。**单点定义** —— 消费方(hook 的初始值)不得另起一份副本,
// 否则「什么算没观测过」会有两个口径。
export function neverObservedAgentPresence(agentUserId: string): AgentPresenceState {
  return {
    agentUserId,
    // An in-flight snapshot proves neither online nor offline. Keep the word neutral until the
    // authoritative payload arrives instead of flashing either false capability claim.
    status: 'pending',
    presentation: presentAgentStatus({ reading: null, reachability: 'pending' }),
    reading: null,
    local: null,
    payload: null,
    deviceOnline: false,
    error: null,
    source: 'pending',
    lastUpdatedAt: Date.now(),
  }
}

const neverObserved = new Map<string, AgentPresenceState>()
const readables = new Map<string, Readable<AgentPresenceState>>()

/** One agent's presence as a `Readable` for `useSelect` (@@@client-state-model §6): the stored state, or one cached never-observed state per id (stable reference). */
export function agentPresenceReadable(agentUserId: string): Readable<AgentPresenceState> {
  let readable = readables.get(agentUserId)
  if (!readable) {
    readable = {
      get: () => getAgentPresenceSnapshot(agentUserId) ?? neverObserved.get(agentUserId)
        ?? neverObserved.set(agentUserId, neverObservedAgentPresence(agentUserId)).get(agentUserId)!,
      subscribe: (listener) => (agentUserId ? subscribeAgentPresence(agentUserId, () => listener()) : () => undefined),
    }
    readables.set(agentUserId, readable)
  }
  return readable
}

const newCell = (agentUserId: string): Entry => ({
  agentUserId, state: neverObservedAgentPresence(agentUserId), listeners: new Set(), holding: null, stay: 0, heldIn: -1, askedIn: -1,
  stale: 1, readOf: 0, told: 0, from: null, terminal: false, heldBack: -1, reading: false, seenAt: Date.now(), local: null,
})

function ensureEntry(agentUserId: string): Entry {
  const existing = entries.get(agentUserId)
  if (existing) return existing
  const entry = newCell(agentUserId)
  entries.set(agentUserId, entry)
  return entry
}

function dropEntry(entry: Entry): void {
  entries.delete(entry.agentUserId)
  requests.done(retryKey(entry))
}

// @@@3839 最后一个订阅者离开:停下为它花网络,但**留着已知的事实**。缓存必须有界,否则一个长会话里的 agent 知识只增不减:
// 没人看的,看得最久以前的先走。有本机那一条的不走 —— 桥只在它变的时候说一次。
let forgetting = false
function forgetUnwatched(): void {
  forgetting = false
  const unwatched = [...entries.values()].filter(entry => entry.listeners.size === 0 && !entry.local)
  if (unwatched.length <= UNWATCHED_ENTRY_MAX) return
  unwatched.sort((a, b) => a.seenAt - b.seenAt)
  for (const entry of unwatched.slice(0, unwatched.length - UNWATCHED_ENTRY_MAX)) dropEntry(entry)
}

// @@@5912 把本机那一条折进已存下的权威载荷。这里**没有时钟规则**:设备在不在线由载荷里的 status 直说,越过某个
// 窗口自己变暗的那条规则已经删掉 —— 那条规则正是「每个客户端各数一遍超时」的最后一处,而它要成立就得让库
// 把每一次心跳广播给每一个客户端。还没有权威载荷时展示态照旧是 pending(可达还没观测过),读数与本机那一条先记下。
function projectState(
  state: AgentPresenceState,
  now: number,
  local: LocalAgentStatus | null,
  holding: DeviceCommandHolding | null,
): AgentPresenceState {
  const payload = state.payload
  const reading = readingOf(payload, local)
  const deviceOnline = payload ? computeDeviceOnline(payload) : state.deviceOnline
  const presentation = payload ? presentationOf(payload, deviceOnline && holding !== 'unheld', reading, local) : state.presentation
  const unchanged = samePresentation(presentation, state.presentation) && deviceOnline === state.deviceOnline
    && sameLocal(state.local, local) && sameView(state.reading, reading)
  if (unchanged) return state
  const status = displayStatusOf(presentation.tone)
  return { ...state, status, presentation, deviceOnline, reading, local, source: 'local-overlay', lastUpdatedAt: now }
}

/** 本机就是这个 agent 的宿主 ⇒ 读本机那一条;否则读云端那一行上的读数(新宿主才写)。❌ 两条比版本。 */
function readingOf(payload: AgentPresencePayload | null, local: LocalAgentStatus | null): AgentStatusView | null {
  if (local) return local.reading ? { status: local.reading.status, detail: local.reading.detail } : null
  return payload?.status ?? null
}

function sameView(a: AgentStatusView | null, b: AgentStatusView | null): boolean {
  return a?.status === b?.status && a?.detail === b?.detail
}

function samePresentation(a: AgentStatusPresentation, b: AgentStatusPresentation): boolean {
  return a.tone === b.tone && a.label === b.label && a.animate === b.animate && a.emphasis === b.emphasis
}

/**
 * 可达 × 读数 → 画成什么。聊天侧没有「未读」这一轴(消息未读另有一套),做完不加粗。
 * 别处的老宿主不写读数(`reading` 为 null、本机也不是它的宿主):那一行的 running/idle 投影还能陈述「在跑」,
 * 只拿来画,❌ 当成读数存进 `reading`。
 */
function presentationOf(
  payload: AgentPresencePayload,
  deviceOnline: boolean,
  reading: AgentStatusView | null,
  local: LocalAgentStatus | null,
): AgentStatusPresentation {
  const reachability = deriveAgentReachability({
    accountStatus: payload.accountStatus,
    sessionArchivedAt: payload.sessionArchivedAt,
    desiredStatus: payload.desiredStatus,
    deviceOnline,
  })
  if (local) return presentAgentStatus({ ...composeLocal(local, reading), reachability })
  return presentAgentStatus({ reading: reading ?? readingOfPresenceProjection(payload), reachability })
}

/** A session-life session's lifecycle answers first (`displayStatus`); otherwise the writer's reading. */
function composeLocal(local: LocalAgentStatus, reading: AgentStatusView | null): { reading: AgentStatusView | null; lifecycle: 'starting' | 'resuming' | 'archived' | 'offline' | null } {
  if (!local.life) return { reading, lifecycle: null }
  const shown = displayStatus(local.life, reading?.status ?? null)
  if (shown === 'starting') return { reading: null, lifecycle: local.life.resumes ? 'resuming' : 'starting' }
  if (shown === 'archived' || shown === 'offline') return { reading: null, lifecycle: shown }
  return { reading: shown === reading?.status ? reading : shown && { status: shown, detail: null }, lifecycle: null }
}

// @@@3841 (#3839 的 E) One read path: every cell that is due goes through `want` into one batch. The cap is
// identity.get_agent_presence_batch's own; more is split, never truncated (a truncated batch leaves ids never asked while
// the caller holds an answer that looks whole).
const BATCH_MAX_IDS = 200
const retryKey = (entry: Entry): string => `agent presence:${entry.agentUserId}`

const batch = new Set<Entry>()
let gathering: ReturnType<typeof setTimeout> | null = null
const loadPresenceClient = loadOnce(() => import('./supabase'))

/** A cell is read while somebody looks at it and it is not fresh: with what is asked for in the same task, or `within` this long. `looked`: somebody begins to. */
function want(entry: Entry, within = 0, looked = false): void {
  if (entry.listeners.size === 0 || entry.reading || entry.readOf === entry.stale || requests.waiting(retryKey(entry))) return
  // Without a link it is sent once (@@@asked-for), then waits for the link to be back, and for what was written.
  if ((link.state() === 'down' && !looked) || link.writing()) { requests.when(retryKey(entry), () => want(entry)); return }
  entry.reading = true
  batch.add(entry)
  if (within > 0) gathering ??= setTimeout(readBatch, within)
  else queueMicrotask(readBatch)
}

function readBatch(): void {
  if (gathering !== null) clearTimeout(gathering)
  gathering = null
  const due = [...batch]
  batch.clear()
  if (channelAsked) { for (const entry of due) entry.reading = false; return }
  for (let i = 0; i < due.length; i += BATCH_MAX_IDS) void readPresence(due.slice(i, i + BATCH_MAX_IDS))
}

/** One agent's answer in a batch, or why there is none. The server answers every id asked: one left out is a fault, said loudly. */
function answerFor(agentUserId: string, results: Record<string, unknown> | null): AgentPresencePayload | string {
  if (!results) return 'Invalid agent presence batch snapshot'
  const result = results[agentUserId]
  if (!result || typeof result !== 'object') return `Agent presence batch omitted ${agentUserId}`
  const { status, presence } = result as { status?: unknown; presence?: unknown }
  if (status === 'unauthorized') return 'Agent presence is not viewable by current user'
  if (status === 'not_found') return `Agent presence not found: ${agentUserId}`
  if (status !== 'presence') return `Unknown agent presence batch status for ${agentUserId}`
  const payload = parseAgentPresencePayload({ presence })
  return payload?.presenceRevision != null ? payload : 'Invalid agent presence snapshot'
}

async function readPresence(due: readonly Entry[]): Promise<void> {
  const asked = due.map(entry => ({ entry, stale: entry.stale, told: entry.told, drawn: entry.state, stay: -1 })), owner = identity
  const ids = due.map(entry => entry.agentUserId)
  let answers: Map<Entry, AgentPresencePayload | string> | null = null
  let holdings: Record<string, DeviceCommandHolding> = {}, failure = ''
  try {
    // Reading presence is platform-independent; initialize browser auth only for network I/O.
    const { dataClient } = await loadPresenceClient()
    recordPresenceBatch(ids.length)
    const { data, error } = await dataClient.schema('identity').rpc('get_agent_presence_batch', { p_agent_user_ids: ids })
    if (error) throw new Error(error.message)
    const results = readBatchResults(data)
    const read = new Map(due.map(entry => [entry, answerFor(entry.agentUserId, results)]))
    for (const one of asked) one.stay = one.entry.stay // the stay its holding is asked in
    holdings = await readAgentHoldings([...read.values()].filter(answer => typeof answer !== 'string'))
    answers = read
  } catch (error) { failure = errorMessage(error) }
  for (const { entry, stale, told, drawn, stay } of asked) {
    if (owner !== identity) return // asked for an account since left (a listener may leave it); its cells were made anew
    if (entries.get(entry.agentUserId) !== entry) continue
    const answer = answers?.get(entry)
    if (answer === undefined) { failedRead(entry, told, failure); continue }
    entry.reading = false
    requests.done(retryKey(entry)); entry.readOf = stale
    if (typeof answer !== 'string') landRead(entry, answer, holdings[answer.agentUserId] ?? null, { told, stale, stay })
    else if (told === entry.told) applyTerminal(entry, answer, 'read') // an answer, not a retry; none after a push since
    else if (!entry.terminal) crossedByPush(entry, answer, drawn)
    owe(entry)
    want(entry) // changed while it was read
  }
}

/**
 * @@@presence-failed - a read that did not answer ends here: its next is the clock's turn (`want(entry, 1)`), never one
 * asked from this answer, so whatever the clock says (`waiting`) no failure reads again at once. The cell stays out
 * (`reading`) while its error is told: a listener that looks again then, or clears the clock, neither reads nor takes the
 * turn back (subscribeAgentPresence's first look). Released only for the account it was asked for.
 */
function failedRead(entry: Entry, told: number, failure: string): void {
  requests.failed(retryKey(entry), () => want(entry, 1)) // those whose turn comes together go in one batch
  const owner = identity
  if (told === entry.told) applyError(entry, failure) // none after a push since
  if (owner === identity) entry.reading = false
}

/** A read's value (@@@presence-order), `asked`: the cell's counts when it was asked, and the stay its holding was asked in. */
function landRead(entry: Entry, answer: AgentPresencePayload, holding: DeviceCommandHolding | null, asked: { told: number; stale: number; stay: number }): void {
  // @@@presence-cross: a value was held back while it was out, newer than its answer: it does not confirm that one, and
  // the read owed for it confirms (an equal revision may be the current answer).
  if (asked.stale !== entry.stale && revisionOf(answer) < entry.heldBack) return
  const current = entry.state.error === null || asked.told === entry.told
  const ownGeneration = asked.told === entry.told && asked.stale === entry.stale
  const revision = revisionOf(answer), drawn = revisionOf(entry.state.payload)
  const applies = current && (revision > drawn || (ownGeneration && revision === drawn))
  // Its holding was asked of this computer for its device, in the stay then: taken when that stay still is, or when this
  // very answer begins the next one on that device (@@@presence-stay).
  const takes = asked.stay === entry.stay && (applies ? answer : entry.state.payload)?.deviceId === answer.deviceId
  if (applies) { applyPayload(entry, answer, takes ? holding : undefined, 'read'); return }
  if (takes) { entry.holding = holding; entry.heldIn = entry.stay }
  if (current && entry.state.error !== null) Object.assign(entry, { from: 'read', terminal: false, heldBack: -1 }) // it may be seen: the error clears
  reproject(entry, current)
  if (!current) noLongerFresh([entry]) // a pushed terminal answer it crossed (@@@presence-cross): one read confirms it
}

/**
 * @@@presence-cross - a read's terminal answer, after a value was pushed since it was asked: unordered (a revision does
 * not say whether this viewer may still see it). What was drawn when it was asked comes back, with the answer, and one
 * read confirms it; the values withdrawn are held back, so the same pushes again start nothing.
 */
function crossedByPush(entry: Entry, answer: string, drawn: AgentPresenceState): void {
  const withdrawn = revisionOf(entry.state.payload)
  if (drawn.payload?.deviceId !== entry.state.payload?.deviceId) nextStay(entry)
  entry.state = drawn
  reproject(entry)
  applyTerminal(entry, answer, 'read')
  entry.heldBack = withdrawn
  noLongerFresh([entry])
}

async function readAgentHoldings(payloads: readonly AgentPresencePayload[]): Promise<Record<string, DeviceCommandHolding>> {
  if (payloads.length === 0) return {}
  const api = desktopIpc()
  if (!api) return {}
  try {
    const observed = await api.invoke('agent-status-feed:holding', payloads.map(payload => ({ agentUserId: payload.agentUserId, deviceId: payload.deviceId }))) as Record<string, DeviceCommandHolding>
    if (!observed || typeof observed !== 'object' || Array.isArray(observed) || Object.values(observed).some(value => value !== 'held' && value !== 'held-elsewhere' && value !== 'unheld')) throw new Error('Invalid local agent holding response')
    return observed
  } catch (err) {
    rendererLogger('agent-presence').error({ err }, 'Read local agent holding failed')
    return {}
  }
}

function readBatchResults(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null
  const results = (raw as { results?: unknown }).results
  if (!results || typeof results !== 'object' || Array.isArray(results)) return null
  return results as Record<string, unknown>
}

/** `learned`: the holding its read brought for its device, drawn with it in one notification (@@@presence-stay). */
function applyPayload(entry: Entry, payload: AgentPresencePayload, learned: DeviceCommandHolding | null | undefined, from: 'read' | 'push'): void {
  Object.assign(entry, { from, terminal: false, heldBack: -1 })
  if (entry.state.payload?.deviceId !== payload.deviceId) nextStay(entry) // drawn on another device
  if (learned !== undefined) { entry.holding = learned; entry.heldIn = entry.stay }
  const now = Date.now()
  const deviceOnline = computeDeviceOnline(payload)
  const reading = readingOf(payload, entry.local)
  const presentation = presentationOf(payload, deviceOnline && heldOf(entry) !== 'unheld', reading, entry.local)
  const status = displayStatusOf(presentation.tone)
  const prev = entry.state
  // Heartbeats arrive far more often than the dot actually changes. Only the derived
  // status/deviceOnline (plus clearing a prior error) is user-visible — skip notify when
  // none of those moved so subscribers don't re-render on every identical heartbeat.
  // @@@recent-actions (#518) - also notify when the recent-action sequence changed, so the
  // hover/long-press badge reflects the agent's latest actions even while its derived status stays same.
  // @@@host-capability (#647) - also notify when host_runtime_capability changed (incl. null→value on the
  const changed =
    prev.status !== status ||
    !samePresentation(prev.presentation, presentation) ||
    prev.deviceOnline !== deviceOnline ||
    prev.error !== null ||
    prev.payload?.hostRuntimeCapability !== payload.hostRuntimeCapability ||
    prev.payload?.activityStatus !== payload.activityStatus ||
    !sameView(prev.reading, reading) ||
    !sameRecentActions(prev.payload?.recentActions, payload.recentActions)
  entry.state = {
    agentUserId: entry.agentUserId,
    status,
    presentation,
    reading,
    local: entry.local,
    payload,
    deviceOnline,
    error: null,
    source: 'snapshot',
    lastUpdatedAt: now,
  }
  if (changed) notify(entry)
}

/** @@@presence-revision: in commit order, a removal's too (updated_at orders nothing); -1 with nothing drawn. */
const revisionOf = (payload: AgentPresencePayload | null): number => payload?.presenceRevision ?? -1

/** A terminal answer (not_found / unauthorized): drawn as an error, and what drew it kept (@@@presence-cross). */
function applyTerminal(entry: Entry, message: string, from: 'read' | 'push'): void {
  Object.assign(entry, { from, terminal: true })
  applyError(entry, message)
}

function applyError(entry: Entry, message: string): void {
  // Fail loudly — do NOT silently fall back to offline. Caller sees error in state + debug summary.
  const now = Date.now()
  entry.state = {
    ...entry.state,
    error: message,
    lastUpdatedAt: now,
  }
  notify(entry)
}

// @@@5912 设备在不在线 = 载荷里那一列。租约过期由服务端清扫者变成 status='offline' 并作为边沿推过来,
// ❌ 这里不再拿 deviceLastSeenAt 与本机时钟比 —— 那个比较两边来自两个钟,而且是心跳扇出的全部理由。
function computeDeviceOnline(payload: AgentPresencePayload): boolean {
  if (!payload.deviceId) return false
  if (!payload.deviceStatus) return false
  return isDeviceOnline(payload.deviceStatus)
}

function sameRecentActions(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const x = a ?? []
  const y = b ?? []
  if (x.length !== y.length) return false
  for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return false
  return true
}

function notify(entry: Entry): void {
  for (const listener of entry.listeners) listener(entry.state)
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  try {
    return JSON.stringify(err)
  } catch {
    return 'unknown error'
  }
}
