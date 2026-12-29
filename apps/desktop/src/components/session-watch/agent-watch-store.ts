import type {
  RecordCursor,
  RecordResetReason,
  Settlement,
  TimelineAfterResult,
  TimelineBatch,
  TimelineOlderResult,
  TimelineSnapshot,
  TimelineSubagent,
  TimelineRuntime,
  SessionLiveReply,
  TurnPatch,
} from '@gugu/session-core/session-record/contract'
import { settlementFromWire } from '@gugu/session-core/session-record/contract'
import { compareTurns, type TranscriptItem, type TranscriptTurn } from '@gugu/session-core/acp/client'

/**
 * 手机看管 agent —— 一份会话时间线的纯状态机。
 *
 * 为什么单独一份、且是纯函数:断线补缺口这件事只有在**能被反复喂同一批**的地方才验得动。
 * 组件里做的话,判据只能是「屏幕上看着没重复」;放在这里,判据是
 * `f(f(s, b), b)` 与 `f(s, b)` 相等 —— 一条会红的等式(见 agent-watch-history.test.ts)。
 *
 * 契约见 packages/session-core/src/session-record/contract.ts:
 *   ok:true  → 按**条目**替换(TurnPatch:变过的条目 + 完整的条目 id 顺序)+ 删除 removedTurnIds
 *              + 合并 settlements
 *   ok:false → 用快照重载。同一游标的重复尾页保留已翻到的历史。
 */
export type AgentWatchTimeline = {
  /** 手里这份读到哪了。null = 还没收到过任何快照。 */
  cursor: RecordCursor | null
  /** 按 seq 升序;同 seq 按 id 稳定排序(seq 本该唯一,并列时不许每次渲染换位置)。 */
  turns: readonly TranscriptTurn[]
  /** itemId → 结算。审批/提问卡片按它决定能不能点。 */
  settlements: Readonly<Record<string, Settlement>>
  /** 快照只取最近若干轮;true = 更早的轮不在手里(如实说,❌ 假装这就是全部)。 */
  hasOlder: boolean
  /** More turns are before these but cannot be read now (`TimelineSnapshot.olderLost`): not the session's start. */
  olderLost?: true
  /** 与桌面聊天浮层共享的时间线动作投影。 */
  recentActions: readonly string[]
  /** 最近一次已知动作的 provider 时间;没有动作时为 null。 */
  lastActionAt: number | null
  nativePublicationFailures?: readonly string[]
  /** 已发出、还排着没被 agent 接走的输入:那台机器上的队列,与桌面「Queued prompts」同一份。只读投影。 */
  queuedPrompts: NonNullable<TimelineSnapshot['queuedPrompts']>
  liveReply: SessionLiveReply | null
  terminals: NonNullable<TimelineSnapshot['terminals']>
  /** Running subagents with the calls each has made (#2500): beside the turns, not inside the launching turn. */
  subagents: readonly TimelineSubagent[]
  /** What the agent's runtime says now (`TimelineRuntime`); null when the host does not say. Live only, never cached. */
  runtime: TimelineRuntime | null
  /** 最近一次整份重载的原因;null = 没重载过。 */
  lastReset: RecordResetReason | null
  /**
   * 收到了**别的世代**的增量 ⇒ 手里这份接不上它,必须重新拉快照。
   * 这里只记事实,拉快照由页面做 —— reducer 不发请求。
   */
  needsSnapshot: RecordResetReason | null
}

export function emptyAgentWatchTimeline(): AgentWatchTimeline {
  return {
    cursor: null,
    turns: [],
    settlements: {},
    hasOlder: false,
    recentActions: [],
    lastActionAt: null,
    queuedPrompts: [],
    liveReply: null,
    subagents: [],
    terminals: [],
    runtime: null,
    lastReset: null,
    needsSnapshot: null,
  }
}

function sortTurns(turns: TranscriptTurn[]): TranscriptTurn[] {
  return turns.sort((a, b) => compareTurns(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function indexSettlements(settlements: readonly Settlement[]): Record<string, Settlement> {
  const next: Record<string, Settlement> = {}
  for (const settlement of settlements) next[settlement.itemId] = settlementFromWire(settlement)
  return next
}

/**
 * 合并结算。
 *
 * ⚠️ 已了结的**不会**被晚到/重放的 pending 重新打开:否则那张卡又变成可点 ——
 * 一个按下去必被拒的按钮,正是本仓禁止的假控件。这条同时也是「同一批应用两次结果相同」的一部分。
 *
 * 唯一例外是 `reopen`:**游标往前走的那一批**是宿主此刻的真值。宿主只在一种情况下把已答放回待答 ——
 * 抢到了、投递却失败(`releaseSettlement`)—— 这时不收,卡上就一直写着「已在手机端回答」,
 * 而其实什么都没答上(#6739)。重放的旧批与 RPC 带回的那条仍受上面那道保护。
 */
export function mergeSettlements(
  current: Readonly<Record<string, Settlement>>,
  incoming: readonly Settlement[],
  reopen = false,
): Readonly<Record<string, Settlement>> {
  // A batch with no settlement (an agent's reply streaming in) keeps the same object: its readers compare by identity.
  if (incoming.length === 0) return current
  const next: Record<string, Settlement> = { ...current }
  for (const settlement of incoming) {
    const existing = next[settlement.itemId]
    if (!reopen && existing && existing.state !== 'pending' && settlement.state === 'pending') continue
    next[settlement.itemId] = settlementFromWire(settlement)
  }
  return next
}

/** 整份替换。reset 传原因时同时记进 lastReset 并清掉 needsSnapshot。 */
export function applySnapshot(
  state: AgentWatchTimeline,
  snapshot: TimelineSnapshot,
  reset: RecordResetReason | null = null,
): AgentWatchTimeline {
  return {
    cursor: snapshot.cursor,
    turns: sortTurns([...snapshot.turns]),
    settlements: indexSettlements(snapshot.settlements),
    hasOlder: snapshot.hasOlder,
    ...(snapshot.olderLost ? { olderLost: true as const } : {}),
    recentActions: snapshot.recentActions ?? [],
    lastActionAt: snapshot.lastActionAt ?? null,
    nativePublicationFailures: snapshot.nativePublicationFailures ?? [],
    queuedPrompts: snapshot.queuedPrompts ?? [],
    liveReply: snapshot.liveReply ?? null,
    terminals: snapshot.terminals ?? [],
    subagents: snapshot.subagents ?? [],
    runtime: snapshot.runtime ?? null,
    lastReset: reset ?? state.lastReset,
    needsSnapshot: null,
  }
}

/**
 * 往前翻出来的更早那批，前插进手里这份。
 *
 * 世代对不上就**整批丢掉并要求重拉快照** —— 翻页途中宿主换过代（记录被分叉、整份重读），
 * 这一批与手里那份不是同一条时间线，前插进去正是 spec 禁的「少了中间的那一份」。
 */
export function prependOlder(
  state: AgentWatchTimeline,
  older: TimelineOlderResult,
): AgentWatchTimeline {
  if (state.cursor && state.cursor.epoch !== older.epoch) {
    return { ...state, needsSnapshot: 'epoch_changed' }
  }
  const byId = new Map<string, TranscriptTurn>()
  for (const turn of older.turns) byId.set(turn.id, turn)
  for (const turn of state.turns) byId.set(turn.id, turn)
  const turns = sortTurns([...byId.values()])
  return {
    ...state,
    turns,
    hasOlder: older.hasOlder,
    ...(older.olderLost ? { olderLost: true as const } : {}),
  }
}

/**
 * 把一条增量里的一轮并进手里那一轮:id 在 patch.items 里的取新的,
 * 不在的沿用手里的。手里也没有 ⇒ 返回 null(中间丢过一批,交给调用方按缺口处理)。
 */
function mergeTurnPatch(existing: TranscriptTurn | undefined, patch: TurnPatch): TranscriptTurn | null {
  const byId = new Map<string, TranscriptItem>()
  for (const item of existing?.items ?? []) byId.set(item.id, item)
  for (const item of patch.items) byId.set(item.id, item)
  const items: TranscriptItem[] = []
  for (const id of patch.itemIds) {
    const item = byId.get(id)
    if (!item) return null
    items.push(item)
  }
  const { itemIds: _ids, items: _items, ...meta } = patch
  return { ...meta, items }
}

/**
 * 这一批接不接得上手里读到 `cursor` 的那一份;接不上 ⇒ 原因(要重拉快照),接得上 ⇒ null。
 * 每个跟着时间线的读者(本文件的 `applyBatch`、`follow-timeline`)都按这一条判,❌ 各写一份。
 *
 * - 世代变了:手里这份与它不是同一条时间线,拼起来就是「少了中间的那一份」。新会话的替身
 *   (stand-in-timeline)在真记录出现时推的那一批就是这种,推完再不说话(#3588)。
 * - 断层:这一批声明自己从 `from` 接上,而手里的游标还没走到那儿 ⇒ 中间有一批没到。
 *   推送是「发出去不管有没有到」的广播,丢批不会报错,只会安静地少一段。
 * A batch can start before the current cursor if it also covers newer changes.
 */
export function batchDiscontinuity(cursor: RecordCursor | null, batch: TimelineBatch): 'epoch_changed' | 'gap' | null {
  if (!cursor) return null
  if (cursor.epoch !== batch.cursor.epoch) return 'epoch_changed'
  return batch.from > cursor.seq ? 'gap' : null
}

/** Incomplete patches may only precede the retained window, at its positions after the batch. */
function keepContiguousWindow(
  held: readonly TranscriptTurn[],
  byId: Map<string, TranscriptTurn>,
  missing: TurnPatch | undefined,
): boolean {
  let first: TranscriptTurn | undefined
  for (const turn of held) {
    const next = byId.get(turn.id)
    if (next && (!first || compareTurns(next, first) < 0)) first = next
  }
  if (!first) return !missing
  if (missing && compareTurns(first, missing) <= 0) return false

  // Older pages start before the first held turn. A journal turn across a missing input belongs
  // to that page, even when a later batch revises it in full without moving the inputs again.
  const start = compareTurns(first, held[0]!) < 0 ? first : held[0]!
  for (const [id, turn] of byId) {
    if (compareTurns(turn, start) < 0 || (missing && compareTurns(turn, missing) <= 0)) byId.delete(id)
  }
  return true
}

function mergeBatchTurns(state: AgentWatchTimeline, batch: TimelineBatch): TranscriptTurn[] | null {
  const byId = new Map<string, TranscriptTurn>()
  for (const turn of state.turns) byId.set(turn.id, turn)
  for (const id of batch.removedTurnIds) byId.delete(id)
  const oldest = state.hasOlder ? state.turns[0] : undefined
  let missing: TurnPatch | undefined
  let earlier = false
  for (const patch of batch.turns) {
    const held = byId.get(patch.id)
    const merged = mergeTurnPatch(held, patch)
    if (merged) {
      if (!held && oldest && compareTurns(merged, oldest) < 0) earlier = true
      byId.set(patch.id, merged)
      continue
    }
    if (!oldest || held) return null
    if (!missing || compareTurns(patch, missing) > 0) missing = patch
  }
  if ((earlier || missing) && !keepContiguousWindow(state.turns, byId, missing)) return null
  return sortTurns([...byId.values()])
}

/**
 * 应用一批增量。
 *
 * 每轮带的是变过的条目 + 完整的条目顺序 ⇒ 按条目 id 替换,所以同一批应用两次结果一样。
 * cursor 只前进不后退:重放一批旧的不该把游标拨回去(拨回去 = 下次重连从更早的地方补,
 * 补出来的又是同一批,自己把自己送进循环)。
 */
export function applyBatch(state: AgentWatchTimeline, batch: TimelineBatch): AgentWatchTimeline {
  const broken = batchDiscontinuity(state.cursor, batch)
  if (broken) return { ...state, needsSnapshot: broken }
  if (state.cursor && batch.cursor.seq < state.cursor.seq) return state

  const turns = mergeBatchTurns(state, batch)
  if (!turns) return { ...state, needsSnapshot: 'gap' }
  const terminals = terminalsOf(state.terminals, batch)
  // A terminal the batch names but neither carries nor finds held: a batch in between was lost, as with turns.
  if (terminals === null) return { ...state, needsSnapshot: 'gap' }

  return {
    cursor: batch.cursor,
    turns,
    settlements: mergeSettlements(state.settlements, batch.settlements, !state.cursor || batch.cursor.seq > state.cursor.seq),
    hasOlder: state.hasOlder,
    ...(state.olderLost ? { olderLost: true as const } : {}),
    ...liveBatchState(state, batch),
    terminals,
    // 一条正常增量到了 = 重载后的那份已经接上了,「时间线已整份重载」的横幅到此为止。
    // 以前这里原样保留 ⇒ 横幅一旦出现就挂到离开这一页(#3566 审计)。
    lastReset: null,
    needsSnapshot: null,
  }
}

/** Read-only runtime projections travel beside record deltas, including zero-change publication notifications. */
function liveBatchState(state: AgentWatchTimeline, batch: TimelineBatch) {
  return {
    recentActions: batch.recentActions !== undefined ? batch.recentActions : state.recentActions,
    lastActionAt: batch.lastActionAt !== undefined ? batch.lastActionAt : state.lastActionAt,
    nativePublicationFailures: batch.nativePublicationFailures ?? state.nativePublicationFailures,
    queuedPrompts: batch.queuedPrompts ?? state.queuedPrompts,
    liveReply: batch.liveReply !== undefined ? batch.liveReply : state.liveReply,
    subagents: batch.subagents !== undefined ? mergeSubagents(state.subagents, batch.subagents) : state.subagents,
    // Publication notices keep the cursor and omit runtime. Losing the runtime advances the record.
    runtime: batch.runtime ?? (batch.from === batch.cursor.seq ? state.runtime : null),
  }
}

/**
 * A batch's terminals over the ones held: absent = unchanged; a whole list replaces them; with `terminalIds` (asked for with
 * `terminalPatch`) the changed ones are taken by id and the rest kept, in the batch's order. Null = one is missing (a gap).
 */
function terminalsOf(held: AgentWatchTimeline['terminals'], batch: TimelineBatch): AgentWatchTimeline['terminals'] | null {
  if (!batch.terminalIds) return batch.terminals ?? held
  const changed = new Map((batch.terminals ?? []).map((terminal) => [terminal.terminalId, terminal]))
  const kept = new Map(held.map((terminal) => [terminal.terminalId, terminal]))
  const next = batch.terminalIds.map((id) => changed.get(id) ?? kept.get(id))
  return next.every((terminal) => terminal !== undefined) ? next as AgentWatchTimeline['terminals'] : null
}

/**
 * 订阅推来的一条结果;`after` 补缺口的返回值也走这里 —— 两条路同一套语义。
 *
 * A reset's snapshot of the epoch held, from before the cursor held, changes nothing: within an epoch a host's seq only
 * grows, so it is what the host held earlier (a reset answer to a subscribe overtaken by a catch-up asked after it).
 * Taking it would put the cursor back, as replaying an old batch would (`applyBatch`).
 */
export function applyTimelineResult(
  state: AgentWatchTimeline,
  result: TimelineAfterResult,
): AgentWatchTimeline {
  if (result.ok) return applyBatch(state, result.batch)
  const { cursor } = result.snapshot
  if (state.cursor && state.cursor.epoch === cursor.epoch && cursor.seq < state.cursor.seq) return state
  const next = applySnapshot(state, result.snapshot, result.reset)
  // Subscribe and catch-up can return the same reset. Paging between them extends the window without
  // advancing the cursor. Keep only the prefix before an exact tail match, taking live fields from the host.
  const prefix = state.turns.length - next.turns.length
  if (state.cursor?.epoch !== cursor.epoch || state.cursor.seq !== cursor.seq ||
      !next.hasOlder || next.olderLost || !next.turns.length || prefix <= 0) return next
  if (!next.turns.every((turn, i) => {
    const held = state.turns[prefix + i]
    return held.id === turn.id && compareTurns(held, turn) === 0
  })) return next
  return {
    ...next,
    turns: [...state.turns.slice(0, prefix), ...next.turns],
    hasOlder: state.hasOlder,
    ...(state.olderLost ? { olderLost: true as const } : {}),
  }
}

/** 把宿主答复里那条权威结算并进来(respond 返回 already_resolved 时也走这条)。 */
export function applyLocalSettlement(
  state: AgentWatchTimeline,
  settlement: Settlement,
): AgentWatchTimeline {
  return { ...state, settlements: mergeSettlements(state.settlements, [settlement]) }
}

function pendingSettlements(state: AgentWatchTimeline): Settlement[] {
  return Object.values(state.settlements).filter((settlement) => settlement.state === 'pending')
}

/**
 * 这条会话现在要不要打扰人。
 *   waiting = 有等着答的审批/提问(「在等你」)
 *   running = 它的运行时说有一轮在跑;运行时不报时(终端腿、旧宿主)= 最后一轮还没结算
 *   done    = 有轮、没在跑、没人在等(「做完了」)
 *   idle    = 一轮都没有
 * 运行时报了就信它:记录不写回合结束的那几家会把最后一轮一直开着,进程没了的那一轮也永远等不来结局。
 */
type AgentWatchAttention = 'waiting' | 'done' | 'running' | 'idle'

export function deriveAttention(state: AgentWatchTimeline): AgentWatchAttention {
  if (pendingSettlements(state).length > 0) return 'waiting'
  if (state.runtime && runtimeRunning(state.runtime)) return 'running'
  const last = state.turns.at(-1)
  if (!last) return 'idle'
  if (state.runtime) return 'done'
  return last.outcome ? 'done' : 'running'
}

function runtimeRunning(runtime: TimelineRuntime): boolean {
  return runtime.activeTurnId !== null || runtime.lifecycle === 'working' || runtime.lifecycle === 'cancelling'
}

/**
 * A batch names every subagent that is still running and carries only the calls that changed. A call replaces the
 * one held under the same id and keeps its place; a subagent the batch does not name has settled and is dropped.
 */
function mergeSubagents(held: readonly TimelineSubagent[], batch: readonly TimelineSubagent[]): TimelineSubagent[] {
  return batch.map((next) => {
    const previous = held.find((entry) => entry.toolCallId === next.toolCallId)
    if (!previous) return next
    // Absent text means unchanged since the batch's `from`.
    const text = {
      ...(next.output ?? previous.output) !== undefined ? { output: next.output ?? previous.output } : {},
      ...(next.reasoning ?? previous.reasoning) !== undefined ? { reasoning: next.reasoning ?? previous.reasoning } : {},
    }
    if (next.steps.length === 0) return { ...previous, completedSteps: next.completedSteps, ...text }
    const id = (step: TimelineSubagent['steps'][number]) => 'toolCallId' in step ? step.toolCallId : step.id
    const changed = new Map(next.steps.map((step) => [id(step), step]))
    const steps = previous.steps.map((step) => changed.get(id(step)) ?? step)
    const known = new Set(previous.steps.map(id))
    for (const step of next.steps) if (!known.has(id(step))) steps.push(step)
    return { toolCallId: next.toolCallId, completedSteps: next.completedSteps, steps, ...text }
  })
}
