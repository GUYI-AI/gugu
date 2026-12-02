import type { AgentRuntimeStateWrite } from './agentRuntimeStateReporter'
import type { AgentActivityStatus } from '../shared/types/chat'
import { isAgentActive, type AgentStatusReading } from '../shared/agentStatus'

const RECENT_ACTIONS_PUBLISH_INTERVAL_MS = 30_000

/** Compare action instants rather than cloud/local timestamp string spellings. */
export function recentActionsKey(snapshot: { actions: string[]; lastActionAt: string | null } | null): string {
  if (!snapshot) return ''
  return JSON.stringify([snapshot.actions, snapshot.lastActionAt ? new Date(snapshot.lastActionAt).toISOString() : null])
}

export type PublishedAgentActions = { key: string; publishedAt: number }

export function recentActionsPublication(
  previous: PublishedAgentActions | undefined,
  snapshot: Parameters<typeof recentActionsKey>[0],
  at: number,
  stateEdge = false,
): PublishedAgentActions | null {
  if (stateEdge) return { key: snapshot ? recentActionsKey(snapshot) : previous?.key ?? '', publishedAt: at }
  if (!snapshot || (previous && at - previous.publishedAt < RECENT_ACTIONS_PUBLISH_INTERVAL_MS)) return null
  const key = recentActionsKey(snapshot)
  return previous?.key === key ? null : { key, publishedAt: at }
}

type PublishedRuntimeState = PublishedAgentStatus & Pick<AgentRuntimeStateWrite, 'runtimeKind' | 'runtimeLabel'>

type RuntimeStateWithdrawal = { holders: number; removed: boolean }
type RuntimeStatePublicationCache = {
  published: Map<string, PublishedRuntimeState>
  recent: Map<string, PublishedAgentActions>
  withdrawing: Map<string, RuntimeStateWithdrawal>
}
type WriteRuntimeState = (state: AgentRuntimeStateWrite) => Promise<void>

function runtimePublicationEdge(state: AgentRuntimeStateWrite, previous: PublishedRuntimeState | undefined) {
  const next = { activityStatus: state.activityStatus,
    reading: state.agentStatus ? { status: state.agentStatus, detail: state.agentStatusDetail ?? null } : null,
    lastInteractedAt: state.lastInteractedAt ?? null,
    // null says nothing and the cloud keeps its value, so what was published stays what the cloud holds.
    modelName: state.modelName ?? previous?.modelName ?? null,
    runtimeKind: state.runtimeKind ?? null, runtimeLabel: state.runtimeLabel ?? null }
  const edge = !samePublishedStatus(previous, next)
    || previous?.runtimeKind !== next.runtimeKind || previous?.runtimeLabel !== next.runtimeLabel
  return { next, edge }
}

function writeRuntimePublication(
  { published, recent, withdrawing }: RuntimeStatePublicationCache,
  id: string,
  state: AgentRuntimeStateWrite,
  next: PublishedRuntimeState,
  snapshot: Parameters<typeof recentActionsKey>[0],
  publication: PublishedAgentActions | null,
  report: WriteRuntimeState,
): Promise<boolean> {
  return Promise.resolve().then(async () => {
    if (withdrawing.has(id)) return false
    await report({ ...state, recentActions: publication ? snapshot?.actions ?? null : null,
      lastActionAt: publication ? snapshot?.lastActionAt ?? null : null })
    if (!withdrawing.has(id)) {
      published.set(id, next)
      if (publication) recent.set(id, publication)
    }
    return true
  })
}

/** Withdraw before the identity RPC and drain the writes already admitted under its old authority. */
function createRuntimeStateRemoval(
  { published, recent, withdrawing }: RuntimeStatePublicationCache,
  writing: Map<string, Promise<boolean>>,
) {
  return async function beginRemoval(id: string): Promise<(removed: boolean) => void> {
    const withdrawal = withdrawing.get(id) ?? { holders: 0, removed: false }
    withdrawal.holders += 1
    withdrawing.set(id, withdrawal)
    const pending = writing.get(id)
    if (pending) await Promise.allSettled([pending])
    return (removed) => {
      withdrawal.removed ||= removed
      withdrawal.holders -= 1
      if (removed) { published.delete(id); recent.delete(id) }
      if (!withdrawal.removed && withdrawal.holders === 0) withdrawing.delete(id)
    }
  }
}

/** One publication state machine for desktop and phone: edges, trailing actions and failed writes. */
export function createAgentRuntimeStatePublisher(options: {
  published?: Map<string, PublishedRuntimeState>
  recent?: Map<string, PublishedAgentActions>
  nowMs?: () => number
} = {}) {
  const published = options.published ?? new Map<string, PublishedRuntimeState>()
  const recent = options.recent ?? new Map<string, PublishedAgentActions>()
  const writing = new Map<string, Promise<boolean>>()
  const withdrawing = new Map<string, RuntimeStateWithdrawal>()
  const cache = { published, recent, withdrawing }
  const publish = async (read: () => AgentRuntimeStateWrite | null | Promise<AgentRuntimeStateWrite | null>, report: WriteRuntimeState): Promise<boolean> => {
    const state = await read()
    if (!state) return false
    const id = state.agentUserId
    if (withdrawing.has(id)) return false
    const pending = writing.get(id)
    if (pending) { await pending; return publish(read, report) }
    const previous = published.get(id)
    const { next, edge } = runtimePublicationEdge(state, previous)
    const snapshot = state.recentActions == null ? null : { actions: [...state.recentActions], lastActionAt: state.lastActionAt ?? null }
    const before = recent.get(id)
    const publication = recentActionsPublication(before, snapshot, (options.nowMs ?? Date.now)(), edge)
    if (!edge && !publication) return false
    const work = writeRuntimePublication(cache, id, state, next, snapshot, publication, report)
    writing.set(id, work)
    try { return await work } finally {
      if (writing.get(id) === work) writing.delete(id)
    }
  }
  return Object.assign(publish, {
    canPublish: (id: string) => !withdrawing.has(id),
    beginRemoval: createRuntimeStateRemoval(cache, writing),
  })
}

// 本机 agent 状态边沿发布的纯逻辑(可单测,无 closure/IO 依赖)。gone 的写(DB 里已删/非本 owner,
// `can_write_agent_runtime_state` 的「not writable」)由 `createAgentRuntimeStateReporter` 这一个 choke point
// drop + swallow,这里只看到真错误。
//
// 发布的内容只有一个来源:这个 agent 在本机的读数(spec agent-status-vocabulary,会话页状态写入者 → 宿主按 agent
// 的流)。云端行上同时写读数本身(新客户端读)与它的 running/idle 投影(老客户端读)。❌ 在此另立一套判断
// (最近有没有动作、有没有回过消息、投递命令在不在执行之类):那正是「两个事实源给出两个答案」的来源。

/**
 * 一次发布写到云端 presence 行上的内容:running/idle 投影 + 读数本身 + 它绑的那条会话最后一次有动静的时刻
 * (会话行的 lastInteractedAt:开工、停下、等人、出错时写下;各端按最近活动排 agent 都读它)。
 */
export interface PublishedAgentStatus {
  activityStatus: AgentActivityStatus
  reading: Pick<AgentStatusReading, 'status' | 'detail'> | null
  /** ISO;null = 本机说不出(老宿主、没有会话),云端 COALESCE 保留原值。 */
  lastInteractedAt: string | null
  /**
   * The model the agent runs, as its host's model list names it (#3938). '' = the host knows there is no concrete
   * model to name (the cloud clears its value); null = this host says nothing (not live, a terminal session): the
   * cloud keeps its value.
   */
  modelName: string | null
}

export function publishedStatusOf(
  reading: AgentStatusReading | null,
  lastInteractedAt: string | null = null,
  modelName: string | null = null,
): PublishedAgentStatus {
  return {
    activityStatus: isAgentActive(reading) ? 'running' : 'idle',
    reading: reading ? { status: reading.status, detail: reading.detail } : null,
    lastInteractedAt,
    modelName,
  }
}

export function samePublishedStatus(a: PublishedAgentStatus | undefined, b: PublishedAgentStatus): boolean {
  return a !== undefined
    && a.activityStatus === b.activityStatus
    && (a.reading?.status ?? null) === (b.reading?.status ?? null)
    && (a.reading?.detail ?? null) === (b.reading?.detail ?? null)
    && sameInstant(a.lastInteractedAt, b.lastInteractedAt)
    // A next value that says nothing about the model changes nothing the cloud holds.
    && (b.modelName === null || a.modelName === b.modelName)
}

// The cloud spells an instant as `…+00:00`, the host as `…Z`: the same moment is the same published value.
const sameInstant = (a: string | null, b: string | null): boolean =>
  a === b || (a !== null && b !== null && Date.parse(a) === Date.parse(b))

const errMsg = (error: unknown): string => String((error as Error)?.message ?? error)

// @@@activity-edge (#3961) — 边沿触发的状态发布。
//
// 为什么周期对账不够:对账间隔是 120s,而 UI 侧 #1947 的自愈死线是 90s(宽限期)。回合开始后若没有
// 一次对账正好落在这 90 秒之内,权威行仍停在 idle,自愈边照样开火 —— 约四分之一的长回合会漏。
// 所以读数**一变就发**(宿主按 agent 的流宣告变化,2 秒一轮的节律兜底);周期对账修补丢失的写。
//
// 只在与「上次已发布的值」不同时才写:tick 是 2 秒一轮,无条件写会把它变成一个每秒半次的写风暴,
// 写失败**不记入已发布**,于是下一轮自动重试 —— 不吞错、自愈。
interface AgentStatusTransitionDeps {
  /** 候选本机 agent 的 gugu_user_id。 */
  agentUserIds: string[]
  /** 本 host 生命周期内「已发布过什么」的记忆。函数会就地更新它。 */
  published: Map<string, PublishedAgentStatus>
  /** 这个 agent 在本机的读数;null = 本机没有它的状态。 */
  statusOf?: (agentUserId: string) => AgentStatusReading | null
  /** 这个 agent 绑的会话最后一次有动静的时刻(ISO);null = 本机说不出。 */
  lastInteractedAtOf?: (agentUserId: string) => string | null
  /** 这个 agent 此刻跑的模型(见 PublishedAgentStatus.modelName);null = 本机说不出。 */
  modelNameOf?: (agentUserId: string) => string | null
  report: (agentUserId: string, published: PublishedAgentStatus) => Promise<boolean | void>
  /** Optional second fact stream that may require a report while the status is unchanged. */
  shouldPublish?: (agentUserId: string) => boolean
  shouldBail: () => boolean
  warn?: (message: string) => void
}

function statusTransitionCandidate(
  agentUserId: string,
  published: Map<string, PublishedAgentStatus>,
  statusOf: AgentStatusTransitionDeps['statusOf'],
  deps: AgentStatusTransitionDeps,
): PublishedAgentStatus | null {
  const next = publishedStatusOf(statusOf?.(agentUserId) ?? null, deps.lastInteractedAtOf?.(agentUserId) ?? null,
    deps.modelNameOf?.(agentUserId) ?? null)
  if (samePublishedStatus(published.get(agentUserId), next) && !deps.shouldPublish?.(agentUserId)) return null
  return next
}

export async function publishAgentStatusTransitions(deps: AgentStatusTransitionDeps): Promise<void> {
  const { agentUserIds, published, statusOf, report, shouldBail, warn } = deps
  // 已不在候选里的 agent(删号/登出)不该继续占着记忆,否则它再出现时首次变化会被误判成「没变」。
  const alive = new Set(agentUserIds)
  for (const known of [...published.keys()]) {
    if (!alive.has(known)) published.delete(known)
  }
  for (const agentUserId of agentUserIds) {
    if (shouldBail()) return
    const next = statusTransitionCandidate(agentUserId, published, statusOf, deps)
    if (!next) continue
    try {
      const previous = published.get(agentUserId)
      const written = await report(agentUserId, next)
      // A write that says nothing about the model leaves the cloud's value, so the memory keeps it too.
      if (written !== false && published.get(agentUserId) === previous) {
        published.set(agentUserId, { ...next, modelName: next.modelName ?? previous?.modelName ?? null })
      }
    } catch (error) {
      // 不记入已发布 ⇒ 下一轮 tick 自动重试。gone 的写已在 reporter 层 drop+swallow,到不了这里。
      warn?.(`[device-runtime] activity publish failed for ${agentUserId}: ${errMsg(error)}`)
    }
  }
}
