import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { RecordCursor, Settlement, TimelineAfterResult, TimelineOlderResult, TimelineSnapshot } from '@gugu/session-core/session-record/contract'
import { applyLocalSettlement, applySnapshot, applyTimelineResult, prependOlder, type AgentWatchTimeline } from './agent-watch-store'
import { withWholeTurns } from './folded-pages'
import { comesBack, ENDED_FOR_GOOD, LOAD_RETRY_DELAYS_MS, LOST_RETRY_MS, readRetryDelay } from './read-retry'
import type { SessionStreamState } from './timeline-cache'

/**
 * @@@timeline-follow — following one session's timeline on its host, as a pure state machine: `step(state, event)`
 * gives the next state and what to ask the host for. It knows no client, no provider and no clock: the shell
 * (`session-stream.ts`) turns a client's answers and pushes into events and carries the effects out, so the same events
 * give the same timeline whichever machine they came from, and a reader that takes over from another only continues
 * the state that one left. The equations it keeps are in `timeline-follow.test.ts`.
 *
 * One `run` is one subscription: a restart (a gap, a reset older page, the line back, a reload) ends it and starts the
 * next. Every answer names the run that asked, and one from an earlier run changes nothing.
 */
export type Failure = { message: string; code: string | null }

export type Follow = {
  /** Names this follow's subscriptions on the host: `<id>.<run>`. */
  readonly id: string
  /** The reader reconciles over a request of its own when it subscribes with a cursor (a line whose pushes can be late). */
  readonly reconcileOnSubscribe: boolean
  run: number
  /** False while no page showing it can reach the machine: the copy held is shown, nothing is asked. */
  live: boolean
  closed: boolean
  /** What the pages draw. */
  stream: SessionStreamState
  /** The copy held cannot be continued (a gap, another epoch): a snapshot is owed before anything else is taken. */
  fresh: boolean
  /** The copy held was reconciled with the host in this run: only then is a row not in it known to be new. */
  synced: boolean
  /** The subscription failed or was dropped, and was not taken again since. */
  dropped: boolean
  /** A subscribe is asked and not answered. The host's word that it ended can be heard before the answer: that answer says nothing. */
  subscribing: boolean
  /** Failures of this run to be subscribed, or to stay so, since a read landed with the subscription standing. */
  attempt: number
  /** A catch-up is in flight. */
  reading: boolean
  /** The failure shown came from a catch-up: the next result that lands takes it back. */
  catchUpFailed: boolean
  /** Epochs this run was reset away from: a late result of one is not this timeline's. */
  retired: readonly string[]
}

export type FollowEvent =
  /** Open, or start again: `fresh` reads a snapshot whatever is held. */
  | { kind: 'start'; live: boolean; fresh?: boolean }
  | { kind: 'hydrated'; run: number; stored: AgentWatchTimeline | null }
  | { kind: 'snapshot'; run: number; snapshot: TimelineSnapshot }
  | { kind: 'subscribed'; run: number; current: boolean }
  /** The snapshot or the subscribe failed. */
  | { kind: 'loadFailed'; run: number; failure: Failure }
  | { kind: 'retry'; run: number }
  | { kind: 'pushed'; run: number; result: TimelineAfterResult }
  | { kind: 'after'; run: number; asked: RecordCursor; result: TimelineAfterResult }
  | { kind: 'afterFailed'; run: number; failure: Failure }
  /** The host ended the subscription. */
  | { kind: 'hostEnded'; run: number; failure: Failure }
  | { kind: 'link'; open: boolean }
  /** Ask now for what came after the cursor (back in front, a revert just made). */
  | { kind: 'catchUp' }
  /** The page before `oldest`, asked while the timeline was on `epoch`. */
  | { kind: 'older'; oldest: string; epoch: string | null; page: TimelineOlderResult }
  /** Turns sent folded, read whole. */
  | { kind: 'held'; whole: ReadonlyMap<string, TranscriptTurn> }
  | { kind: 'settled'; settlement: Settlement }
  | { kind: 'close' }

export type Effect =
  /** Look in the local store; `budgetMs`: answer `null` when it has not answered by then. */
  | { kind: 'hydrate'; run: number; budgetMs: number | null }
  | { kind: 'snapshot'; run: number }
  | { kind: 'subscribe'; run: number; subscriptionId: string; cursor: RecordCursor }
  | { kind: 'unsubscribe'; run: number; subscriptionId: string }
  | { kind: 'after'; run: number; cursor: RecordCursor }
  /** `retry` after `ms`, in place of one still to come; `seen`: only while the page is looked at, coming back to it asks at once (`catchUp`). */
  | { kind: 'timer'; run: number; ms: number; seen?: true }
  /** The run ended holding this: what the next visit can start from. */
  | { kind: 'keep'; timeline: AgentWatchTimeline }
  | { kind: 'note'; level: 'debug' | 'info'; message: string; fields: Record<string, unknown> }

export type Step = { state: Follow; effects: Effect[] }

/**
 * 等本地库最多这么久。它只是为了不白拉一次整份快照,所以宁可等一小会儿;但本地库卡住(配额、被禁、另一个标签页占着升级)
 * ❌ 不能把「打开会话」拖死 —— 超时就当没有存过,照旧整份拉。
 */
const HYDRATE_BUDGET_MS = 400

export function initialFollow(id: string, stream: SessionStreamState, options: { reconcileOnSubscribe?: boolean } = {}): Follow {
  return {
    id, reconcileOnSubscribe: options.reconcileOnSubscribe === true, run: 0, live: false, closed: false, stream,
    fresh: false, synced: false, dropped: false, subscribing: false, attempt: 0, reading: false, catchUpFailed: false, retired: [],
  }
}

/** The copy held can be continued from its cursor. */
export function ready(state: Follow): boolean {
  return state.live && !state.fresh && state.stream.timeline.cursor !== null
}

/**
 * The host answers a session whose agent has not written its record yet with its stand-in, and pushes the record when
 * it is written (@@@record-arrival): until then the page says it is waiting for the agent, ❌ a reading in progress.
 */
function awaitsRecord(stream: SessionStreamState): boolean {
  return stream.error === null && !!stream.timeline.cursor?.epoch.startsWith('stand-in:')
}

const subscriptionOf = (state: Follow) => `${state.id}.${state.run}`
const holds = (timeline: AgentWatchTimeline) => timeline.cursor !== null || timeline.turns.length > 0
/** A copy is on screen of a machine that can be asked: for the rest, or for a snapshot when one is owed. */
const shows = (state: Follow) => state.live && holds(state.stream.timeline)

function show(state: Follow, fields: Partial<SessionStreamState>): Follow {
  const stream = { ...state.stream, ...fields }
  return { ...state, stream: { ...stream, waitingForRecord: awaitsRecord(stream) } }
}

/** What a run asks first, and again after a failed load: the rest from its cursor, or a snapshot. */
function load(state: Follow): Step {
  const cursor = state.stream.timeline.cursor
  if (!ready(state) || !cursor) return { state, effects: [{ kind: 'snapshot', run: state.run }] }
  const subscribe: Effect = { kind: 'subscribe', run: state.run, subscriptionId: subscriptionOf(state), cursor }
  const asked = { ...state, subscribing: true }
  if (state.attempt > 0 || !state.reconcileOnSubscribe) return { state: asked, effects: [subscribe] }
  const reconciling = catchUp(asked)
  return { state: reconciling.state, effects: [...reconciling.effects, subscribe] }
}

function end(state: Follow): Effect[] {
  if (state.run === 0) return []
  return [
    ...(state.live ? [{ kind: 'unsubscribe', run: state.run, subscriptionId: subscriptionOf(state) } as const] : []),
    ...(state.stream.timeline.cursor ? [{ kind: 'keep', timeline: state.stream.timeline } as const] : []),
  ]
}

function start(state: Follow, live: boolean, fresh: boolean): Step {
  // The first run of a follow that found nothing in memory looks in the local store before it asks the host.
  const cold = state.run === 0 && !holds(state.stream.timeline)
  const ended = end(state)
  const next: Follow = {
    ...state, run: state.run + 1, live, fresh: state.fresh || fresh, synced: false, dropped: false, subscribing: false, attempt: 0, reading: false, catchUpFailed: false, retired: [],
  }
  if (!live) {
    return { state: show(next, { error: null, errorCode: null, link: 'lost' }), effects: [...ended, ...(cold ? [{ kind: 'hydrate', run: next.run, budgetMs: null } as const] : [])] }
  }
  const shown = show(next, { error: null, errorCode: null, link: 'connecting', phase: holds(next.stream.timeline) ? 'ready' : 'loading' })
  if (cold) return { state: shown, effects: [...ended, { kind: 'hydrate', run: shown.run, budgetMs: HYDRATE_BUDGET_MS }] }
  const loading = load(shown)
  return { state: loading.state, effects: [...ended, ...loading.effects] }
}

/** Looked at again. A dropped subscription is taken again, ❌ only read once. */
function catchUp(state: Follow): Step {
  return shows(state) && state.dropped ? start(state, true, false) : readOn(state)
}

function readOn(state: Follow): Step {
  const cursor = state.stream.timeline.cursor
  if (state.closed || state.reading || !ready(state) || !cursor) return { state, effects: [] }
  return { state: { ...state, reading: true }, effects: [{ kind: 'after', run: state.run, cursor }] }
}

/** A result of the host over the copy held. `applied` false: it changed nothing here (stale, retired) or restarted the run. */
function take(state: Follow, result: TimelineAfterResult): Step & { applied: boolean } {
  const current = state.stream.timeline
  const received = result.ok ? result.batch.cursor : result.snapshot.cursor
  const next = state.retired.includes(received.epoch) ? current : applyTimelineResult(current, result)
  if (next === current) {
    return { applied: false, state, effects: [{ kind: 'note', level: 'debug', message: 'Discarded stale timeline result', fields: {
      epoch: received.epoch, heldEpoch: current.cursor?.epoch, heldSeq: current.cursor?.seq, fromSeq: result.ok ? result.batch.from : undefined, receivedSeq: received.seq,
    } }] }
  }
  // What is held cannot be continued by it: read the snapshot again.
  if (next.needsSnapshot) return { applied: false, ...start(state, state.live, true) }
  if (result.ok) return { applied: true, state: show(state, { timeline: next }), effects: [] }
  const left = current.cursor && current.cursor.epoch !== received.epoch ? [current.cursor.epoch] : []
  return {
    applied: true,
    state: show({ ...state, retired: [...state.retired, ...left] }, { timeline: next }),
    effects: [{ kind: 'note', level: 'info', message: 'Timeline snapshot reset', fields: { reason: result.reset } }],
  }
}

/** A result landed: the copy is reconciled. With the subscription standing, a failure shown before is taken back. */
function reconciled(state: Follow): Follow {
  const synced = { ...state, synced: true, catchUpFailed: false }
  if (state.dropped) return synced
  const failed = state.catchUpFailed || state.attempt > 0
  return failed ? show({ ...synced, attempt: 0 }, { link: 'ok', error: null, errorCode: null }) : synced
}

function loadFailed(state: Follow, failure: Failure): Step {
  const attempt = state.attempt + 1
  const counted = { ...state, dropped: true, subscribing: false, attempt }
  // A copy that can be continued is still true on screen: every failure is tried again before it is said.
  const delay = ready(state) ? LOAD_RETRY_DELAYS_MS.at(attempt - 1) ?? null : readRetryDelay({ code: failure.code, attempt })
  if (delay !== null) {
    // That machine did not answer: still tried again, but the page can say so meanwhile (link), ❌ a silent spinner.
    return { state: failure.code === 'timeout' ? show(counted, { link: 'lost' }) : counted, effects: [{ kind: 'timer', run: state.run, ms: delay }] }
  }
  return {
    state: show(counted, { error: failure.message, errorCode: failure.code, link: 'lost', phase: ready(state) ? 'ready' : 'error' }),
    effects: askedLater(state, failure),
  }
}

/** The quick tries ran out: asked again as long as the page is looked at. */
function askedLater(state: Follow, failure: Failure): Effect[] {
  return shows(state) && comesBack(failure.code) ? [{ kind: 'timer', run: state.run, ms: LOST_RETRY_MS, seen: true }] : []
}

const still = (state: Follow): Step => ({ state, effects: [] })

/** What each event does to a follow that is open and on the run the event names. */
const on: { [Kind in FollowEvent['kind']]: (state: Follow, event: Extract<FollowEvent, { kind: Kind }>) => Step } = {
  start: (state, event) => start(state, event.live, event.fresh === true),
  close: (state) => ({ state: { ...state, closed: true }, effects: end(state) }),
  hydrated: (state, event) => {
    const stored = !holds(state.stream.timeline) && event.stored ? show(state, { timeline: event.stored, phase: 'ready' }) : state
    return state.live ? load(stored) : still(stored)
  },
  snapshot: (state, event) => ({
    state: show({ ...state, fresh: false, synced: true, dropped: false, subscribing: true, attempt: 0 }, {
      timeline: applySnapshot(state.stream.timeline, event.snapshot), error: null, errorCode: null, phase: 'ready',
    }),
    effects: [{ kind: 'subscribe', run: state.run, subscriptionId: subscriptionOf(state), cursor: event.snapshot.cursor }],
  }),
  subscribed: (state, event) => {
    if (!state.subscribing) return still(state)
    const subscribed = { ...state, dropped: false, subscribing: false, synced: state.synced || (ready(state) && event.current) }
    // Taken again after a failure: a phone answers before it reads, so only a read that lands says it stands (`attempt`).
    if (state.attempt > 0) return readOn(subscribed)
    return still(state.catchUpFailed ? subscribed : show(subscribed, { error: null, errorCode: null, link: 'ok' }))
  },
  loadFailed: (state, event) => loadFailed(state, event.failure),
  // What is owed: the subscription, else the read that failed under it.
  retry: (state) => (state.dropped || !ready(state) ? load(state) : state.catchUpFailed ? readOn(state) : still(state)),
  pushed: (state, event) => {
    // Nothing is taken before a snapshot landed: there is no copy it could continue.
    if (!ready(state)) return still(state)
    const taken = take(state, event.result)
    return taken.applied ? { state: reconciled(taken.state), effects: taken.effects } : taken
  },
  after: (state, event) => {
    const idle = { ...state, reading: false }
    if (!ready(state) || state.stream.timeline.cursor?.epoch !== event.asked.epoch) return still(idle)
    const taken = take(idle, event.result)
    // Overtaken by a push it changes nothing here, and still says that the machine answers.
    return taken.state.run === state.run ? { state: show(reconciled(taken.state), { link: state.dropped ? 'lost' : 'ok' }), effects: taken.effects } : taken
  },
  // What is on screen is still true, only not current: it stays, and the failure is said beside it.
  afterFailed: (state, event) => ({
    state: show({ ...state, reading: false, catchUpFailed: true }, { link: 'lost', error: event.failure.message, errorCode: event.failure.code }),
    effects: state.dropped ? [] : askedLater(state, event.failure),
  }),
  hostEnded: (state, event) => (ENDED_FOR_GOOD.has(event.failure.code)
    ? still(show({ ...state, subscribing: false, attempt: 0 }, { error: event.failure.message, errorCode: event.failure.code, phase: 'error' }))
    // The host dropped the subscription (a phone's, when one read of it failed): subscribed again, which reads on from the cursor.
    : loadFailed(show(state, { link: 'lost' }), event.failure)),
  link: (state, event) => {
    if (!state.live) return still(state)
    // Open again = that machine dropped this line's subscriptions with the old line: subscribe again from the cursor.
    return event.open ? start(state, true, false) : still(show(state, { link: 'lost' }))
  },
  catchUp: (state) => catchUp(state),
  older: (state, event) => {
    const timeline = state.stream.timeline
    // A reset, or a push that removed the oldest turn, since it was asked: the page is no longer the one before it.
    if (timeline.turns.at(0)?.id !== event.oldest || (timeline.cursor?.epoch ?? null) !== event.epoch) return still(state)
    const next = prependOlder(timeline, event.page)
    if (!next.needsSnapshot) return still(show(state, { timeline: next }))
    return state.live ? start(state, true, true) : still(state)
  },
  held: (state, event) => still(show(state, { timeline: { ...state.stream.timeline, turns: withWholeTurns(state.stream.timeline.turns, event.whole) } })),
  settled: (state, event) => still(show(state, { timeline: applyLocalSettlement(state.stream.timeline, event.settlement) })),
}

export function step(state: Follow, event: FollowEvent): Step {
  // A follow that closed takes nothing more, and an answer to a run that ended changes nothing.
  if (state.closed || ('run' in event && event.run !== state.run)) return still(state)
  return (on[event.kind] as (state: Follow, event: FollowEvent) => Step)(state, event)
}
