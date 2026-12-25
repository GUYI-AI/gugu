// NEVER DELAY GROUP OR TOPIC READ RECEIPTS UNTIL A TOOL BOUNDARY OR THE END OF A TURN.
// FOR A HUMAN DM ON ACP, WAIT FOR ACP TO CONFIRM ADMISSION. ENQUEUEING ALONE DOES NOT COUNT.
// ON 'accepted', `receiptEffects` EMITS 'mark-source-read'. THE HOST THEN CALLS `markInboxRowsRead` FOR INBOX SOURCES.
// `goesWhileBusy` CONTROLS DISPATCH ONLY. A 'next-tool-call' CHANNEL CAN TAKE INSERTED OR EAGER ROWS MID-REPLY
// UNLESS THEY ARE BEING EDITED OR MUST WAIT BETWEEN TURNS. SEE `pendingView` IN `session-life-adapter.ts`.
import type {
  Destination, Effect, Event, Gen, Hold, InterruptEvent, Life, LifeShape, PendingView,
  Progress, ReceiptEvent, Seq, SerializedError, StageResult, StepContext, Transition,
} from './types.ts'

export class LifeProtocolError extends Error {
  readonly state: Life['kind']
  readonly event: Event['k']
  constructor(state: Life['kind'], event: Event['k']) {
    super(`Session lifecycle protocol violation: ${state} × ${event}`)
    this.name = 'LifeProtocolError'
    this.state = state
    this.event = event
  }
}

function assertNever(value: never): never {
  throw new Error(`Unreachable session lifecycle discriminant: ${String(value)}`)
}

// Only this module seals lifecycle values. Hydration can only construct non-running states.
function seal(value: LifeShape): Life { return value as Life }
function unchanged(state: Life): Transition { return [state, []] }
type RowlessEvent = Exclude<Event, { k: 'discard-row' }>

function protocol(state: Life, event: Event): never { throw new LifeProtocolError(state.kind, event.k) }

export function hydrateLife(input: { readonly archived: boolean; readonly hold: Hold | null }): Life {
  if (input.archived) return seal({ kind: 'archived' })
  if (input.hold?.reason === 'start-failed' || input.hold?.reason === 'effect-fault') return seal({ kind: 'failed', hold: input.hold, residue: [] })
  return seal({ kind: 'dormant', hold: input.hold, lastExit: null })
}

function sameGen(a: Gen | null, b: Gen | null): boolean {
  return a === null || b === null ? a === b : a.auth === b.auth && a.attempt === b.attempt
}

function head(q: PendingView): Seq | null { return q.queued[0] ?? null }

function maxSeq(q: PendingView): Seq | null {
  const queued = q.queued.at(-1)
  const dispatching = q.dispatching.at(-1)
  if (queued === undefined) return dispatching ?? null
  return dispatching === undefined || queued > dispatching ? queued : dispatching
}

function afterBarrier(q: PendingView, barrier: Seq | null): boolean {
  return q.queued.some(seq => barrier === null || seq > barrier)
}

function hasStartableRow(hold: Hold | null, q: PendingView): boolean {
  if (hold?.reason === 'user-stop') return q.queued.some(seq => !heldRow(hold, q, seq))
  return hold?.reason !== 'sign-out' && !awaitsPerson(hold) && afterBarrier(q, hold?.barrier ?? null)
}

type UserStop = Extract<Hold, { reason: 'user-stop' }>

/** Held by the person's stop: their own message, even when reordered, waits for them, unless they sent it now (inserted).
 * Deliveries are not theirs to send or delete: a stop never holds them. */
function heldRow(hold: UserStop | null, q: PendingView, seq: Seq): boolean {
  const id = q.ownIds?.[seq]
  return id !== undefined && hold !== null && !q.inserted?.includes(seq)
    && (hold.messageIds ? hold.messageIds.includes(id) : hold.barrier !== null && seq <= hold.barrier)
}

function userStop(q: PendingView): UserStop {
  return { reason: 'user-stop', barrier: maxSeq(q), messageIds: Object.values(q.ownIds) }
}

/** The person's stop in force, whatever holds the session now: it outlives starts, failures and teardowns, and lets go
 * only when none of its rows is left (pump). */
function stopOf(state: Life): UserStop | null {
  const of = (hold: Hold | null): UserStop | null => hold === null ? null : hold.reason === 'user-stop' ? hold
    : hold.reason === 'sign-out' ? hold.prior : hold.stopped ?? null
  switch (state.kind) {
    case 'ready': return state.hold
    case 'starting': return state.held
    case 'dormant': case 'failed': return of(state.hold)
    case 'stopping': return state.destination.kind === 'held' ? of(state.destination.hold) : state.destination.kind === 'rest' ? state.destination.stopped ?? null : null
    case 'archived': return null
    default: return assertNever(state)
  }
}
const withStop = (stop: UserStop | null) => stop ? { stopped: stop } : {}

/** The rows the person's stop holds now, in any state: the ones they send or delete themselves. */
export function heldRows(state: Life, q: PendingView): readonly Seq[] {
  const stop = stopOf(state)
  return q.queued.filter(seq => heldRow(stop, q, seq))
}

/** A failure only the person resolves: nothing starts the session again on its own (hydrate, settle, an outage ending). */
function awaitsPerson(hold: Hold | null): boolean {
  return hold?.reason === 'start-failed' && hold.awaitsPerson === true
}

/** New input starts it again (StartFailedHold.recheckOnInput). Holds persisted before that field only name the cause. */
function recheckOnInput(hold: Hold | null): boolean {
  if (hold?.reason !== 'start-failed') return false
  const { name, data } = hold.cause
  return hold.recheckOnInput === true || name === 'ProviderSessionMissing' || (typeof data === 'string' && data.includes('"type":"provider_session_missing"'))
}

/**
 * The wait before the n-th retry of something that failed for a passing reason (a start, a wake): 30 s, doubling, at most
 * 30 min.
 */
export const RETRY_FIRST_MS = 30_000
export const RETRY_MAX_MS = 30 * 60_000
export function retryBackoffMs(failures: number): number {
  return Math.min(RETRY_FIRST_MS * 2 ** (Math.max(1, failures) - 1), RETRY_MAX_MS)
}

/**
 * How many times a failed start is retried on its own: its waits run 30 s to 16 min, about half an hour in all. A cause
 * that outlasts them is not passing; the session waits for new input, the backend coming back, or its person.
 */
export const START_RETRIES = 6

/** Retry an outage-held batch when the backend returns, unless a person must resolve the failure. */
export function shouldStartAfterOutage(state: Life, q: PendingView): boolean {
  return state.kind === 'failed' && state.hold.reason === 'start-failed' && !awaitsPerson(state.hold) && q.queued.some(seq => !heldRow(stopOf(state), q, seq))
}

/** The same durable predicate is used after teardown and after a crash before deliver was stepped. */
export function shouldStartOnHydrate(state: Life, q: PendingView): boolean {
  switch (state.kind) {
    case 'failed': case 'dormant': return hasStartableRow(state.hold, q)
    case 'starting': case 'ready': case 'stopping': case 'archived': return false
    default: return assertNever(state)
  }
}

function running(gen: Gen, progress: Progress, told: Seq | null, held: UserStop | null): Transition {
  return [seal({ kind: 'starting', gen, progress, told, held }), [{ e: 'run-stage', gen, ...progress }]]
}

/** A row whose delivery outcome cannot be known: written unknown (never replayed) and reported to its source, once. */
export const OUTCOME_UNKNOWN = { name: 'OutcomeUnknown', message: 'Failed to send' }
function unknownRows(seqs: readonly Seq[]): Effect[] {
  return seqs.length ? [...seqs.map((seq): Effect => ({ e: 'write-receipt', seq, receipt: { state: 'unknown' } })),
    { e: 'report-failure', seqs, cause: OUTCOME_UNKNOWN }] : []
}

/** held: the person's stop goes on through the start and the run it opens; it lets go once none of its rows is left (pump). */
function start(ctx: StepContext, clearHold: boolean, told: Seq | null = null, before: readonly Effect[] = [], held: UserStop | null = null): Transition {
  const [next, run] = running(ctx.next, { at: 'identity', have: {} }, told, held)
  return [next, clearHold ? [...before, { e: 'write-hold', hold: null }, ...run] : [...before, ...run]]
}

/** v3.1 #9: any non-archived state × fault → failed. In-flight rows become unknown; queued rows never left. */
function faulted(state: Exclude<Life, { kind: 'archived' }>, event: Extract<Event, { k: 'fault' }>, q: PendingView): Transition {
  const current = state.kind === 'starting' || state.kind === 'ready' || state.kind === 'stopping' ? state.gen : null
  if (!sameGen(current, event.run)) return unchanged(state)
  const own = state.kind === 'starting' ? [{ gen: state.gen, have: state.progress.have }]
    : state.kind === 'ready' || state.kind === 'stopping' ? [{ gen: state.gen, have: state.have }]
      : state.kind === 'failed' ? state.residue : []
  const residue = event.unreleased ? [event.unreleased, ...own] : own
  const hold = { reason: 'effect-fault' as const, barrier: maxSeq(q), cause: event.cause, ...withStop(stopOf(state)) }
  return [seal({ kind: 'failed', hold, residue }),
    [...unknownRows(q.dispatching), { e: 'write-hold', hold }]]
}

function residueTeardown(state: Extract<Life, { kind: 'failed' }>): Effect[] {
  return state.residue.map((r): Effect => ({ e: 'teardown', gen: r.gen, have: r.have }))
}

/** A row that ends failed is written and reported together: the report is what settles its unit. */
function failedRows(seqs: readonly Seq[], cause: SerializedError): Effect[] {
  return seqs.length ? [...seqs.map((seq): Effect => ({ e: 'write-receipt', seq, receipt: { state: 'failed', cause } })),
    { e: 'report-failure', seqs, cause }] : []
}

const SESSION_ARCHIVED = { name: 'SessionArchived', message: 'Session is archived' }
function archivedRows(q: PendingView): Effect[] {
  return failedRows(q.queued, SESSION_ARCHIVED)
}

/** stop: the person's stop in force; a run that only rests keeps it, and a sign-out remembers it. */
function destination(event: InterruptEvent, q: PendingView, stop: UserStop | null = null): Destination {
  switch (event.reason) {
    case 'user-stop': return { kind: 'held', hold: userStop(q) }
    case 'sign-out': return { kind: 'held', hold: { reason: 'sign-out', ownerUserId: event.ownerUserId, prior: stop } }
    case 'archive': return { kind: 'archived' }
    case 'delete': return { kind: 'deleted' }
    case 'version-switch': case 'idle-reap': case 'reconfigure': return stop ? { kind: 'held', hold: stop } : { kind: 'rest', wakeAfter: false }
    default: return assertNever(event)
  }
}

function tighten(current: Destination, event: InterruptEvent, q: PendingView): Destination {
  switch (current.kind) {
    case 'rest':
      return event.reason === 'version-switch' || event.reason === 'idle-reap' || event.reason === 'reconfigure' ? current : destination(event, q, current.stopped ?? null)
    case 'held':
      if (event.reason === 'archive' || event.reason === 'delete') return destination(event, q)
      // v3.1 #7: sign-out outranks a failure hold and remembers a person's stop.
      if (event.reason === 'sign-out' && (current.hold.reason === 'user-stop' || current.hold.reason === 'start-failed')) {
        return { kind: 'held', hold: { reason: 'sign-out', ownerUserId: event.ownerUserId,
          prior: current.hold.reason === 'user-stop' ? current.hold : current.hold.stopped ?? null } }
      }
      return current
    case 'archived': return event.reason === 'delete' ? { kind: 'deleted' } : current
    case 'deleted': return current
    default: return assertNever(current)
  }
}

type Ready = Extract<LifeShape, { kind: 'ready' }>

/** Goes in while the agent works: an inserted row, or a delivery, where the harness takes one mid-reply. That includes a
 * delivery queued while the session started: held back, later ones would overtake it and it would wait out the turn. */
function goesWhileBusy(state: Ready, q: PendingView, seq: Seq): boolean {
  return state.have.channel.timing === 'next-tool-call' && !q.editing?.includes(seq) && !q.betweenTurns?.includes(seq) && (!!q.inserted?.includes(seq) || !!q.eager?.includes(seq))
}

/** A waiting row goes out when the agent is idle; an inserted row overtakes what waits, and goes in mid-reply where the
 * harness takes it. It never overtakes an `opening` row (sent before it, still waiting only for the session to start): that
 * one opens the turn the insert goes into. Rows a stop holds stay; the hold lets go once none of them is left. */
function pump(state: Ready, q: PendingView): Transition {
  const hold = state.hold !== null && q.queued.some(row => heldRow(state.hold, q, row)) ? state.hold : null
  const ready = (row: Seq | null) => row !== null && !q.editing?.includes(row) ? row : null
  const goesFirst = (row: Seq) => (!!q.inserted?.includes(row) && ready(row) !== null) || (!!q.opening?.includes(row) && !heldRow(hold, q, row))
  const seq = state.agent === 'idle'
    ? ready(q.queued.find(goesFirst) ?? q.queued.find(row => !heldRow(hold, q, row)) ?? null)
    : q.queued.find(row => goesWhileBusy(state, q, row) && !heldRow(hold, q, row)) ?? null
  const released: Effect[] = hold === state.hold ? [] : [{ e: 'write-hold', hold: null }]
  return [seal({ ...state, hold, admission: seq === null ? { kind: 'free' } : { kind: 'awaiting', seq, idleSeen: false } }),
    seq === null ? released : [...released, { e: 'dispatch', gen: state.gen, seq, steer: state.agent !== 'idle' }]]
}

function receiptEffects(event: ReceiptEvent, disarmInsert = false): Effect[] {
  switch (event.result) {
    case 'accepted': return [{ e: 'write-receipt', seq: event.seq, receipt: { state: 'accepted', nativeReceiptId: event.nativeReceiptId } },
      { e: 'mark-source-read', seq: event.seq }]
    case 'rejected-before-admission': return failedRows([event.seq], event.cause)
    case 'channel-lost': return [{ e: 'write-receipt', seq: event.seq, receipt: { state: 'queued', channelLost: event.cause } }]
    case 'agent-busy': return [{ e: 'write-receipt', seq: event.seq, receipt: { state: 'queued', ...(disarmInsert ? { disarmInsert: true } : {}) } }]
  }
}

function advance(state: Extract<Life, { kind: 'starting' }>, out: StageResult, q: PendingView): Transition {
  const p = state.progress
  // Both discriminants are checked: a current-generation completion for the wrong stage is a protocol error.
  switch (p.at) {
    case 'identity':
      if (out.at !== 'identity') throw new LifeProtocolError(state.kind, 'stage-ok')
      return running(state.gen, { at: 'workspace', have: { identity: out.value } }, state.told, state.held)
    case 'workspace':
      if (out.at !== 'workspace') throw new LifeProtocolError(state.kind, 'stage-ok')
      return running(state.gen, { at: 'capabilities', have: { ...p.have, workspace: out.value } }, state.told, state.held)
    case 'capabilities':
      if (out.at !== 'capabilities') throw new LifeProtocolError(state.kind, 'stage-ok')
      return running(state.gen, { at: 'platform', have: { ...p.have, capabilities: out.value } }, state.told, state.held)
    case 'platform':
      if (out.at !== 'platform') throw new LifeProtocolError(state.kind, 'stage-ok')
      return running(state.gen, { at: 'cli', have: { ...p.have, platform: out.value } }, state.told, state.held)
    case 'cli':
      if (out.at !== 'cli') throw new LifeProtocolError(state.kind, 'stage-ok')
      return running(state.gen, { at: 'process', have: { ...p.have, cli: out.value } }, state.told, state.held)
    case 'process':
      if (out.at !== 'process') throw new LifeProtocolError(state.kind, 'stage-ok')
      return running(state.gen, { at: 'channel', have: { ...p.have, process: out.value } }, state.told, state.held)
    case 'channel':
      if (out.at !== 'channel' || !sameGen(out.value.gen, state.gen)) throw new LifeProtocolError(state.kind, 'stage-ok')
      return pump({ kind: 'ready', gen: state.gen, have: { ...p.have, channel: out.value }, admission: { kind: 'free' },
        agent: 'idle', hold: state.held }, q)
    default: return assertNever(p)
  }
}

function interruptIdle(state: Extract<Life, { kind: 'dormant' | 'failed' }>, event: InterruptEvent, q: PendingView): Transition {
  const teardown = () => state.kind === 'failed' ? residueTeardown(state) : []
  switch (event.reason) {
    case 'user-stop': {
      // The person's stop on a failed start: nothing starts it again but the person (awaitsPerson), not even new input.
      if (state.kind === 'failed') {
        if (state.hold.reason !== 'start-failed' || (state.hold.awaitsPerson && !state.hold.recheckOnInput)) return unchanged(state)
        const { recheckOnInput: _recheck, ...failed } = state.hold
        const hold = { ...failed, awaitsPerson: true as const }
        return [seal({ ...state, hold }), [{ e: 'write-hold', hold }]]
      }
      if (state.hold?.reason === 'sign-out') return protocol(state, event)
      if (state.hold) return unchanged(state)
      const hold = userStop(q)
      return [seal({ ...state, hold }), [{ e: 'write-hold', hold }]]
    }
    case 'sign-out': {
      if (state.kind === 'failed' || state.hold?.reason === 'sign-out') return unchanged(state)
      const hold: Hold = { reason: 'sign-out', ownerUserId: event.ownerUserId, prior: state.hold }
      return [seal({ ...state, hold }), [{ e: 'write-hold', hold }]]
    }
    case 'archive': return [seal({ kind: 'archived' }), [...teardown(), ...archivedRows(q), { e: 'write-hold', hold: null }, { e: 'end-dependents' }]]
    case 'delete': return [seal({ kind: 'archived' }), [...teardown(), { e: 'end-dependents' }, { e: 'remove' }]]
    // 2026-10-02: switching away from a delisted model must be able to recover a failed session.
    // A new configuration clears a failed run's leftovers before the session restarts.
    case 'reconfigure': return state.kind === 'failed'
      ? [seal({ kind: 'dormant', hold: stopOf(state), lastExit: null }), [...teardown(), { e: 'write-hold', hold: stopOf(state) }]]
      : unchanged(state)
    case 'version-switch': case 'idle-reap': return unchanged(state)
    default: return assertNever(event)
  }
}

function resumeDormantOwner(state: Extract<Life, { kind: 'dormant' }>, event: Extract<RowlessEvent, { k: 'signed-in' }>, q: PendingView, ctx: StepContext): Transition {
  const hold = state.hold
  if (hold?.reason !== 'sign-out' || hold.ownerUserId !== event.userId) return unchanged(state)
  const restored = seal({ ...state, hold: hold.prior })
  if (!hasStartableRow(hold.prior, q)) return [restored, [{ e: 'write-hold', hold: hold.prior }]]
  return hold.prior ? start(ctx, false, null, [{ e: 'write-hold', hold: hold.prior }], hold.prior) : start(ctx, true)
}

function dormantStart(state: Extract<Life, { kind: 'dormant' }>, event: Extract<RowlessEvent, { k: 'deliver' | 'start' }>, q: PendingView, ctx: StepContext): Transition {
  if (state.hold?.reason === 'sign-out') return event.k === 'deliver' ? unchanged(state) : protocol(state, event)
  if (state.hold?.reason === 'user-stop') {
    // Only rows the stop holds: nothing to start for until the person sends or deletes one.
    return event.k === 'deliver' && !hasStartableRow(state.hold, q) ? unchanged(state) : start(ctx, false, null, [], state.hold)
  }
  return start(ctx, event.k === 'start' || state.hold !== null)
}

function stepDormant(state: Extract<Life, { kind: 'dormant' }>, event: RowlessEvent, q: PendingView, ctx: StepContext): Transition {
  switch (event.k) {
    case 'deliver': case 'start': return dormantStart(state, event, q, ctx)
    case 'interrupt': return interruptIdle(state, event, q)
    case 'signed-in': return resumeDormantOwner(state, event, q, ctx)
    case 'fault': return faulted(state, event, q)
    case 'stage-ok': case 'stage-fail': case 'receipt': case 'turn-busy': case 'turn-idle': case 'exit': case 'settled': case 'restore':
      return protocol(state, event)
    default: return assertNever(event)
  }
}

function stepFailed(state: Extract<Life, { kind: 'failed' }>, event: RowlessEvent, q: PendingView, ctx: StepContext): Transition {
  switch (event.k) {
    case 'deliver': case 'start': {
      if (event.k === 'deliver' && awaitsPerson(state.hold) && !recheckOnInput(state.hold)) return unchanged(state)
      const told = state.hold.reason === 'start-failed' ? state.hold.barrier : null
      const stop = stopOf(state)
      return stop ? start(ctx, false, told, [...residueTeardown(state), { e: 'write-hold', hold: stop }], stop) : start(ctx, true, told, residueTeardown(state))
    }
    case 'interrupt': return interruptIdle(state, event, q)
    case 'signed-in': return unchanged(state)
    case 'fault': return faulted(state, event, q)
    case 'stage-ok': case 'stage-fail': case 'receipt': case 'turn-busy': case 'turn-idle': case 'exit': case 'settled': case 'restore':
      return protocol(state, event)
    default: return assertNever(event)
  }
}

/** A start that failed (a stage failed, or the process exited): hold the batch, tear down, report rows not yet told. */
function startFailed(state: Extract<Life, { kind: 'starting' }>, event: Extract<RowlessEvent, { k: 'stage-fail' | 'exit' }>, q: PendingView): Transition {
  if (event.k === 'stage-fail' && event.at !== state.progress.at) return protocol(state, event)
  const cause = event.k === 'exit' ? event.exit.cause : event.cause
  // Rows already told by an earlier failure of this batch are not told again on its retry (N4).
  // Rows the person's stop holds were never on their way: nothing failed for them.
  const untold = q.queued.filter(seq => (state.told === null || seq > state.told) && !heldRow(state.held, q, seq))
  return [seal({ kind: 'stopping', gen: state.gen, have: state.progress.have,
    destination: { kind: 'held', hold: { reason: 'start-failed', barrier: maxSeq(q), stage: state.progress.at, cause,
      ...(event.k === 'stage-fail' && event.awaitsPerson ? { awaitsPerson: true as const } : {}),
      ...(event.k === 'stage-fail' && event.recheckOnInput ? { recheckOnInput: true as const } : {}), ...withStop(state.held) } } }),
  [{ e: 'abort', gen: state.gen }, { e: 'teardown', gen: state.gen, have: state.progress.have },
    ...(untold.length ? [{ e: 'report-failure' as const, seqs: untold, cause }] : [])]]
}

function stepStarting(state: Extract<Life, { kind: 'starting' }>, event: RowlessEvent, q: PendingView): Transition {
  switch (event.k) {
    case 'deliver': case 'start': return unchanged(state)
    case 'stage-ok': return advance(state, event.out, q)
    case 'stage-fail': case 'exit': return startFailed(state, event, q)
    case 'interrupt': return [seal({ kind: 'stopping', gen: state.gen, have: state.progress.have, destination: destination(event, q, state.held) }),
      [{ e: 'abort', gen: state.gen }, { e: 'teardown', gen: state.gen, have: state.progress.have }]]
    case 'fault': return faulted(state, event, q)
    // The agent's signal may precede its run's ready: ready starts idle and hears the next one.
    case 'turn-busy': case 'turn-idle': return unchanged(state)
    case 'receipt': case 'settled': case 'restore': case 'signed-in':
      return protocol(state, event)
    default: return assertNever(event)
  }
}

/** A delivery while ready: dispatched now only when admission is free and the queue has a head. */
function readyDeliver(state: Extract<Life, { kind: 'ready' }>, event: Extract<RowlessEvent, { k: 'deliver' }>, q: PendingView): Transition {
  if (state.admission.kind !== 'free') return unchanged(state)
  if (head(q) === null) return protocol(state, event)
  return pump(state, q)
}

/** The receipt of the awaited row: restart on a lost channel, else pump on. */
function readyReceipt(state: Extract<Life, { kind: 'ready' }>, event: Extract<RowlessEvent, { k: 'receipt' }>, q: PendingView, ctx: StepContext): Transition {
  if (state.admission.kind !== 'awaiting' || state.admission.seq !== event.seq) return protocol(state, event)
  const disarmInsert = event.result === 'agent-busy' && !!q.dispatchingInserts?.includes(event.seq)
  const effects = receiptEffects(event, disarmInsert)
  // #552: the row is back in the queue and this run's channel is gone: like an exit, but the row is its head.
  if (event.result === 'channel-lost') {
    effects.push({ e: 'teardown', gen: state.gen, have: state.have })
    return start(ctx, false, null, effects, state.hold)
  }
  // The agent took it (or was working): it works until its own idle, unless that idle already came, or it never says
  // when it is idle and the next row goes once it took this one.
  const agent = event.result === 'agent-busy' ? (state.admission.idleSeen ? 'idle' : 'busy')
    : event.result === 'accepted' ? (state.admission.idleSeen || state.have.channel.noIdleSignal ? 'idle' : 'busy') : state.agent
  // The row is queued by the receipt just before these effects commit.
  const [next, dispatch] = pump({ ...state, agent }, event.result === 'agent-busy' && !q.queued.includes(event.seq) ? { ...q, queued: [...q.queued, event.seq].sort((a, b) => a - b) } : q)
  return [next, [...effects, ...dispatch]]
}

/** The process exited while ready: an awaited row's fate is unknown; rest when the queue is empty, else start again. */
function readyExit(state: Extract<Life, { kind: 'ready' }>, event: Extract<RowlessEvent, { k: 'exit' }>, q: PendingView, ctx: StepContext): Transition {
  const effects: Effect[] = state.admission.kind === 'awaiting' ? unknownRows([state.admission.seq]) : []
  effects.push({ e: 'teardown', gen: state.gen, have: state.have })
  if (head(q) === null) return [seal({ kind: 'dormant', hold: null, lastExit: event.exit }), effects]
  // Only rows a stop holds are left: they keep waiting for the person, as after a stopped start.
  if (state.hold !== null && !hasStartableRow(state.hold, q)) return [seal({ kind: 'dormant', hold: state.hold, lastExit: event.exit }), effects]
  return start(ctx, false, null, effects, state.hold)
}

/** An interrupt while ready: an idle reap waits for an idle, empty session; anything else stops it. */
function readyInterrupt(state: Extract<Life, { kind: 'ready' }>, event: Extract<RowlessEvent, { k: 'interrupt' }>, q: PendingView): Transition {
  if (event.reason === 'idle-reap' && (state.admission.kind !== 'free' || state.agent === 'busy' || head(q) !== null)) return unchanged(state)
  return [seal({ kind: 'stopping', gen: state.gen, have: state.have, destination: destination(event, q, state.hold) }),
    [{ e: 'teardown', gen: state.gen, have: state.have }]]
}

function stepReady(state: Extract<Life, { kind: 'ready' }>, event: RowlessEvent, q: PendingView, ctx: StepContext): Transition {
  switch (event.k) {
    case 'deliver': return readyDeliver(state, event, q)
    case 'start': return unchanged(state)
    case 'receipt': return readyReceipt(state, event, q, ctx)
    case 'turn-busy': case 'turn-idle': {
      const agent = event.k === 'turn-idle' ? 'idle' : 'busy'
      if (state.admission.kind === 'awaiting') return [seal({ ...state, agent, admission: { ...state.admission, idleSeen: agent === 'idle' } }), []]
      return agent === 'idle' ? pump({ ...state, agent }, q) : [seal({ ...state, agent }), []]
    }
    case 'exit': return readyExit(state, event, q, ctx)
    case 'interrupt': return readyInterrupt(state, event, q)
    case 'fault': return faulted(state, event, q)
    case 'stage-ok': case 'stage-fail': case 'settled': case 'restore': case 'signed-in':
      return protocol(state, event)
    default: return assertNever(event)
  }
}

function settle(state: Extract<Life, { kind: 'stopping' }>, q: PendingView, ctx: StepContext): Transition {
  const effects: Effect[] = unknownRows(q.dispatching)
  const dest = state.destination
  switch (dest.kind) {
    case 'deleted': return [seal({ kind: 'archived' }), [...effects, { e: 'end-dependents' }, { e: 'remove' }]]
    case 'archived': return [seal({ kind: 'archived' }), [...effects, ...archivedRows(q), { e: 'write-hold', hold: null }, { e: 'end-dependents' }]]
    case 'rest': case 'held': {
      const hold = dest.kind === 'held' ? dest.hold : dest.stopped ?? null
      const failed = hold?.reason === 'start-failed'
      if ((dest.kind === 'rest' && dest.wakeAfter) || hasStartableRow(hold, q)) {
        // A person's stop goes on through the start, as on every restart (one a failure carries too): its rows still wait.
        const stop = stopOf(state)
        const told = failed ? hold.barrier : null
        return stop ? start(ctx, false, told, [...effects, { e: 'write-hold', hold: stop }], stop) : start(ctx, true, told, effects)
      }
      const next = failed ? seal({ kind: 'failed', hold, residue: [] }) : seal({ kind: 'dormant', hold, lastExit: null })
      return [next, [...effects, { e: 'write-hold', hold }]]
    }
    default: return assertNever(dest)
  }
}

/** A delivery while stopping: refused when the session is going away, a wake-up when it will rest, kept when held. */
function stoppingDeliver(state: Extract<Life, { kind: 'stopping' }>, event: Extract<RowlessEvent, { k: 'deliver' }>): Transition {
  switch (state.destination.kind) {
    case 'archived': case 'deleted': return [state, failedRows([event.seq], SESSION_ARCHIVED)]
    case 'rest': return [seal({ ...state, destination: { ...state.destination, wakeAfter: true } }), []]
    case 'held': return unchanged(state)
    default: return assertNever(state.destination)
  }
}

function stepStopping(state: Extract<Life, { kind: 'stopping' }>, event: RowlessEvent, q: PendingView, ctx: StepContext): Transition {
  switch (event.k) {
    case 'interrupt': return [seal({ ...state, destination: tighten(state.destination, event, q) }), []]
    case 'deliver': return stoppingDeliver(state, event)
    case 'start': {
      if (state.destination.kind !== 'rest' && (state.destination.kind !== 'held' || state.destination.hold.reason === 'sign-out')) return unchanged(state)
      // It starts again once torn down; the person's stop goes on holding its rows.
      const stop = stopOf(state)
      return [seal({ ...state, destination: { kind: 'rest', wakeAfter: true, ...(stop ? { stopped: stop } : {}) } }), []]
    }
    case 'stage-ok': return [state, [{ e: 'teardown', gen: state.gen, have: { [event.out.at]: event.out.value } }]]
    case 'stage-fail': case 'exit': case 'turn-busy': case 'turn-idle': return unchanged(state)
    case 'receipt': return [state, receiptEffects(event)]
    case 'settled': return settle(state, q, ctx)
    case 'fault': return faulted(state, event, q)
    case 'restore': case 'signed-in': return protocol(state, event)
    default: return assertNever(event)
  }
}

function stepArchived(state: Extract<Life, { kind: 'archived' }>, event: RowlessEvent): Transition {
  switch (event.k) {
    case 'deliver': return [state, failedRows([event.seq], SESSION_ARCHIVED)]
    case 'restore': return [seal({ kind: 'dormant', hold: null, lastExit: null }), []]
    case 'start': case 'signed-in': return unchanged(state)
    case 'interrupt': return event.reason === 'delete' ? [state, [{ e: 'remove' }]] : unchanged(state)
    case 'fault': return unchanged(state)
    case 'stage-ok': case 'stage-fail': case 'receipt': case 'turn-busy': case 'turn-idle': case 'exit': case 'settled':
      return protocol(state, event)
    default: return assertNever(event)
  }
}

/** Decide and emit effects only. The owner commits receipt/hold effects before doing external IO. */
export function step(state: Life, event: Event, q: PendingView, ctx: StepContext): Transition {
  if (event.k === 'discard-row') {
    // Only a queued row: a dispatching one is on its way.
    if (!q.queued.includes(event.seq)) return protocol(state, event)
    return [state, [{ e: 'delete-row', seq: event.seq }]]
  }
  if ('gen' in event) {
    if (state.kind === 'dormant' || state.kind === 'failed' || state.kind === 'archived' || !sameGen(state.gen, event.gen)) return unchanged(state)
  }
  switch (state.kind) {
    case 'dormant': return stepDormant(state, event, q, ctx)
    case 'failed': return stepFailed(state, event, q, ctx)
    case 'starting': return stepStarting(state, event, q)
    case 'ready': return stepReady(state, event, q, ctx)
    case 'stopping': return stepStopping(state, event, q, ctx)
    case 'archived': return stepArchived(state, event)
    default: return assertNever(state)
  }
}
