import { describe, expect, it } from 'vitest'
import { createSessionTimeline, type SessionRecordSourceEvents, type SessionTimeline } from '@gugu/session-core/session-record'
import { settlementFromWire, type LeanPage, type RecordCursor, type TimelineAfterResult, type TimelineSnapshot } from '@gugu/session-core/session-record/contract'
import { turnHeld } from '@gugu/session-core/session-record/held-turn'
import type { HeldInsert } from '@gugu/session-core/session-record/inserts'
import { trimAfterResultForTransport, trimOlderForTransport, trimSnapshotForTransport } from '@gugu/session-core/session-record/transport-trim'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { emptyAgentWatchTimeline, type AgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { HARNESS_RECORDS, harnessRecord, type HarnessRecord } from '../../../support/harnessRecords'
import { LOAD_RETRY_DELAYS_MS, LOST_RETRY_MS } from '@/components/session-watch/read-retry'
import type { SessionStreamState } from '@/components/session-watch/timeline-cache'
import { initialFollow, ready, step, type Effect, type Follow, type FollowEvent } from '@/components/session-watch/timeline-follow'

/**
 * The equations following a timeline keeps, checked over the records of every harness the repository holds
 * (`tests/support/harnessRecords`) under schedules drawn from a seed. A host is a real session timeline fed a record a
 * few entries at a time; between host and reader sits a line that delays every answer, drops and repeats pushes, goes
 * down and comes back; readers come and go, each starting from what the one before left.
 *
 *  E1 convergence — once the line is quiet and one catch-up has landed, the reader holds exactly what a snapshot of the
 *     host gives over the turns it holds: every turn, id, seq and item, the settlements and the cursor.
 *  E2 client-free — `step` takes events only; nothing here names a machine or a harness.
 *  E3 form — a reader of folded pages converges turn for turn and row for row (a folded page leaves content out, never
 *     a turn or a row), and a held turn read whole takes the place of its folded form, nothing else moves.
 *  E4 monotone — within an epoch the cursor never goes back.
 *  E5 no second read — a reader that starts from a copy it can continue asks for no snapshot.
 *  E6 idempotent — a batch delivered twice leaves what it left the first time.
 */

type Form = { trim: boolean; lean: LeanPage | undefined }
const WHOLE: Form = { trim: false, lean: undefined }
const TRIMMED: Form = { trim: true, lean: undefined }
const FOLDED: Form = { trim: true, lean: 'folded' }

function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const streamOf = (cached: AgentWatchTimeline | null): SessionStreamState => ({
  timeline: cached ?? emptyAgentWatchTimeline(), phase: cached ? 'ready' : 'loading', link: 'connecting', error: null, errorCode: null, waitingForRecord: false,
})
/** What the local store gives back of a timeline kept in it (`timeline-cache`). */
const kept = (timeline: AgentWatchTimeline): AgentWatchTimeline => ({
  ...emptyAgentWatchTimeline(), cursor: timeline.cursor, turns: timeline.turns, hasOlder: timeline.hasOlder, settlements: timeline.settlements, queuedPrompts: timeline.queuedPrompts,
})
const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** A host, a line and a reader, moved one action at a time. */
async function world(record: HarnessRecord, form: Form, seed: number) {
  const rand = seeded(seed)
  const pick = (n: number) => Math.floor(rand() * n)
  let sink!: SessionRecordSourceEvents
  const host: SessionTimeline = await createSessionTimeline(
    { locator: { harness: record.harness, providerSessionId: 'record', roots: [] }, async start(events) { sink = events }, stop() {} },
    { sessionId: 'session', now: () => 97, defaultLimit: 3 },
  )
  const page = {
    snapshot: (value: TimelineSnapshot) => (form.trim ? trimSnapshotForTransport(value, undefined, undefined, form.lean) : value),
    after: (value: TimelineAfterResult) => (form.trim ? trimAfterResultForTransport(value, undefined, form.lean) : value),
  }
  let fed = 0
  /** In flight on the line. Items of one channel arrive in order; channels arrive in any order. */
  let line: Array<{ channel: string; push: boolean; run: () => void | Promise<void> }> = []
  let requests = 0
  let lineOpen = true
  let lineCuts = 0
  let failing = 0
  const subscriptions = new Map<string, () => void>()
  let cache: AgentWatchTimeline | null = null
  let held: HeldInsert[] = []
  let holds = 0
  let readers = 0
  let live: TranscriptTurn | null = null
  let lives = 0
  let follow: Follow = initialFollow('reader-0', streamOf(null))

  /** What happened, for the message of a schedule that fails. */
  const trace: string[] = []
  const dispatch = (event: FollowEvent) => {
    const before = follow
    const next = step(follow, event)
    follow = next.state
    trace.push(`${event.kind} ${said(event)} => run ${follow.run} at ${follow.stream.timeline.cursor?.epoch}:${follow.stream.timeline.cursor?.seq}, host at ${host.getCursor().seq}; asks ${next.effects.map((effect) => effect.kind).join(' ') || 'nothing'}`)
    // E4: within an epoch the cursor never goes back.
    const was = before.stream.timeline.cursor
    const now = follow.stream.timeline.cursor
    if (was && now && was.epoch === now.epoch) expect(now.seq).toBeGreaterThanOrEqual(was.seq)
    // E6: a batch delivered twice leaves what it left the first time.
    if (event.kind === 'pushed' && event.result.ok && follow.run === before.run) {
      expect(step(follow, event).state.stream.timeline).toEqual(follow.stream.timeline)
    }
    cover(before, follow, event, next.effects)
    for (const effect of next.effects) carryOut(effect)
  }
  /** An answer goes to the reader that asked: one that has gone hears nothing. */
  const toReader = () => {
    const reader = follow.id
    return (event: FollowEvent) => { if (follow.id === reader) dispatch(event) }
  }
  /** A request: the host answers when it arrives, the answer arrives later; either can be lost with the line. */
  const ask = <T>(run: number, compute: () => T | Promise<T>, landed: (value: T) => FollowEvent, failed: 'loadFailed' | 'afterFailed') => {
    const channel = `request-${requests++}`
    const cuts = lineCuts
    const answer = toReader()
    const lost = () => answer({ kind: failed, run, failure: { message: 'no answer', code: null } })
    line.push({ channel, push: false, run: async () => {
      if (!lineOpen || cuts !== lineCuts || failing > 0) { failing = Math.max(0, failing - 1); return lost() }
      const value = await compute()
      line.push({ channel, push: false, run: () => (cuts === lineCuts ? answer(landed(value)) : lost()) })
    } })
  }
  const carryOut = (effect: Effect) => {
    const answer = toReader()
    switch (effect.kind) {
      case 'hydrate': {
        const stored = cache
        line.push({ channel: `request-${requests++}`, push: false, run: () => answer({ kind: 'hydrated', run: effect.run, stored }) })
        return
      }
      case 'snapshot':
        return ask(effect.run, async () => page.snapshot((await host.getSnapshot())), (snapshot) => ({ kind: 'snapshot', run: effect.run, snapshot }), 'loadFailed')
      case 'subscribe': {
        const { run, subscriptionId, cursor } = effect
        return ask(run, () => {
          subscriptions.get(subscriptionId)?.()
          subscriptions.set(subscriptionId, host.subscribe(cursor, (result) => {
            const sent = page.after(result)
            line.push({ channel: subscriptionId, push: true, run: () => answer({ kind: 'pushed', run, result: sent }) })
          }, { terminalPatch: true }))
          const head = host.getCursor()
          return head.epoch === cursor.epoch && head.seq === cursor.seq
        }, (current) => ({ kind: 'subscribed', run, current }), 'loadFailed')
      }
      case 'unsubscribe':
        line.push({ channel: `request-${requests++}`, push: false, run: () => { subscriptions.get(effect.subscriptionId)?.(); subscriptions.delete(effect.subscriptionId) } })
        return
      case 'after':
        return ask(effect.run, async () => page.after((await host.getAfter(effect.cursor, { terminalPatch: true }))),
          (result) => ({ kind: 'after', run: effect.run, asked: effect.cursor, result }), 'afterFailed')
      case 'timer':
        line.push({ channel: `request-${requests++}`, push: false, run: () => answer({ kind: 'retry', run: effect.run }) })
        return
      case 'keep':
        cache = kept(effect.timeline)
        return
      case 'note':
        return
    }
  }
  /** The next item of the channel a random item is on. */
  const deliver = async (at = pick(line.length)) => {
    const first = line.findIndex((item) => item.channel === line[at]!.channel)
    const [item] = line.splice(first, 1)
    await item!.run()
  }
  const drain = async () => { while (line.length > 0) await deliver(0) }

  const actions: Array<[weight: number, act: () => void | Promise<void>]> = [
    [50, async () => { if (line.length > 0) await deliver() }],
    // The record grows by a few entries.
    [22, () => { if (fed < record.entries.length) sink.onEntries(record.entries.slice(fed, (fed = Math.min(record.entries.length, fed + 1 + pick(4))))) }],
    // A push is lost, or arrives twice.
    [8, () => { const pushes = line.filter((item) => item.push); if (pushes.length > 0) line.splice(line.indexOf(pushes[pick(pushes.length)]!), 1) }],
    [5, () => { const pushes = line.filter((item) => item.push); if (pushes.length > 0) { const again = pushes[pick(pushes.length)]!; line.splice(line.lastIndexOf(again) + 1, 0, again) } }],
    // The line goes down: the host drops the subscriptions made over it, what was on it is lost. Or it comes back.
    [4, () => {
      if (!lineOpen) { lineOpen = true; return dispatch({ kind: 'link', open: true }) }
      lineOpen = false
      lineCuts += 1
      for (const stop of subscriptions.values()) stop()
      subscriptions.clear()
      line = line.filter((item) => !item.push)
      dispatch({ kind: 'link', open: false })
    }],
    // Another reader takes over: from the copy in memory, from the local store, or from nothing.
    [4, () => {
      dispatch({ kind: 'close' })
      coverage.takeovers += 1
      const from = pick(3)
      if (from === 2) cache = null
      follow = initialFollow(`reader-${++readers}`, streamOf(from === 0 ? cache : null), { reconcileOnSubscribe: pick(2) === 0 })
      dispatch({ kind: 'start', live: true })
    }],
    [4, () => dispatch({ kind: 'catchUp' })],
    // The page before the oldest turn held.
    [5, () => {
      const timeline = follow.stream.timeline
      const oldest = timeline.turns.at(0)
      if (!timeline.hasOlder || !oldest) return
      const epoch = timeline.cursor?.epoch ?? null
      const answer = toReader()
      const channel = `request-${requests++}`
      line.push({ channel, push: false, run: async () => {
        const read = await host.getOlder({ beforeTurnId: oldest.id, limit: 1 + pick(3) })
        const older = form.trim ? trimOlderForTransport(read, undefined, undefined, form.lean) : read
        line.push({ channel, push: false, run: () => answer({ kind: 'older', oldest: oldest.id, epoch, page: older }) })
      } })
    }],
    // The record is replaced: the host reads it again from the start, on a new epoch.
    [2, async () => { sink.onReset('source_replaced'); sink.onEntries(record.entries.slice(0, fed)); await macrotask() }],
    // The runtime says a turn is running, adds a row to it, says more in its last row, or says none is running: a turn the
    // record does not hold comes, grows and goes.
    [8, () => {
      const rows = live?.items ?? []
      const row = (at: number, text: string) => ({ kind: 'message' as const, id: `live-${lives}-${at}`, seq: at, role: at === 0 ? 'user' as const : 'assistant' as const, text })
      const does = live === null ? 0 : pick(4)
      if (does === 3) live = null
      else if (does === 2) live = { ...live!, items: [...rows.slice(0, -1), row(rows.length - 1, `${(rows.at(-1) as { text: string }).text} more`)] }
      else live = { id: live?.id ?? `live-${++lives}`, seq: 1_000_000 + lives, initiator: 'user', items: [...rows, row(rows.length, 'said')] }
      host.syncActiveTurn(live)
    }],
    // The host holds a message while no turn runs for it, or lets go of the ones it held: a turn of its own comes and goes.
    [4, () => {
      held = held.length > 0 ? [] : [{ insert: { id: `held-${++holds}`, text: 'held by the host', sentAt: 97, delivery: { state: 'receiving' as const } }, place: null }]
      host.syncInserts(held)
    }],
    // The next answers do not come.
    [2, () => { failing += 1 + pick(4) }],
  ]
  const total = actions.reduce((sum, [weight]) => sum + weight, 0)
  const act = async () => {
    let at = rand() * total
    for (const [weight, run] of actions) if ((at -= weight) < 0) return run()
  }

  /** The line quiet and whole, the rest of the record written, one catch-up landed. */
  const settle = async () => {
    failing = 0
    if (!lineOpen) { lineOpen = true; dispatch({ kind: 'link', open: true }) }
    sink.onEntries(record.entries.slice(fed))
    fed = record.entries.length
    await macrotask()
    await drain()
    for (let round = 0; round < 3 && (follow.stream.error !== null || !ready(follow)); round++) {
      dispatch({ kind: 'start', live: true })
      await drain()
    }
    dispatch({ kind: 'catchUp' })
    await drain()
  }

  return {
    host, page, act, settle, dispatch, trace,
    follow: () => follow,
    dispose: () => host.dispose(),
  }
}

const said = (event: FollowEvent) => ('result' in event
  ? (event.result.ok ? `batch ${event.result.batch.from}..${event.result.batch.cursor.seq}` : `reset ${event.result.reset} at ${event.result.snapshot.cursor.seq}`)
  : 'snapshot' in event ? `at ${event.snapshot.cursor.seq}` : '')
/** A failed schedule names its seed and how it ended: the same seed gives the same schedule again. */
const failedAt = (seed: number, trace: readonly string[], error: unknown) =>
  Object.assign(error as Error, { message: `seed ${seed}: ${(error as Error).message}\n${trace.slice(-25).join('\n')}` })

const structure = (timeline: Pick<AgentWatchTimeline, 'turns'>) => timeline.turns.map((turn) => ({ id: turn.id, seq: turn.seq, items: turn.items.map((item) => item.id) }))

/** E1 over the turns the reader holds. `content` false compares ids and order only (a folded page leaves content out). */
function expectConverged(host: SessionTimeline, truth: TimelineSnapshot, held: AgentWatchTimeline, content: boolean) {
  expect(held.cursor).toEqual(host.getCursor())
  const from = held.turns.length === 0 ? truth.turns.length : truth.turns.findIndex((turn) => turn.id === held.turns[0]!.id)
  expect(from).toBeGreaterThanOrEqual(0)
  const same = { turns: truth.turns.slice(from) }
  if (content) expect(held.turns).toEqual(same.turns)
  else expect(structure(held)).toEqual(structure(same))
  if (held.turns.length > 0) expect(held.hasOlder).toBe(from > 0)
  expect(held.settlements).toEqual(Object.fromEntries(truth.settlements.map((settlement) => [settlement.itemId, settlementFromWire(settlement)])))
}

/** What the schedules below went through, over every record: a schedule that never leaves the easy path proves nothing. */
const coverage = { restarts: 0, freshSnapshots: 0, resets: 0, olderPages: 0, removedTurns: 0, staleDiscarded: 0, failuresSaid: 0, takeovers: 0, heldTurns: 0 }
/** Counts the paths one step went through. */
function cover(before: Follow, after: Follow, event: FollowEvent, effects: readonly Effect[]) {
  const moved = after.stream.timeline !== before.stream.timeline
  const result = event.kind === 'pushed' || event.kind === 'after' ? event.result : null
  coverage.restarts += Number(after.run > before.run)
  coverage.freshSnapshots += Number(after.fresh && !before.fresh)
  coverage.olderPages += Number(event.kind === 'older' && after.stream.timeline.turns.length > before.stream.timeline.turns.length)
  coverage.removedTurns += result?.ok && moved ? result.batch.removedTurnIds.length : 0
  coverage.resets += Number(result?.ok === false && moved)
  coverage.staleDiscarded += Number(effects.some((effect) => effect.kind === 'note' && effect.level === 'debug'))
  coverage.failuresSaid += Number(after.stream.error !== null && before.stream.error === null)
}

const SEEDS = Array.from({ length: 25 }, (_, index) => index + 1)

describe.each(HARNESS_RECORDS)('following the timeline of %s', (name) => {
  let record: HarnessRecord
  const loaded = async () => (record ??= await harnessRecord(name))

  it('reads a record this repository holds', async () => {
    expect((await loaded()).entries.length).toBeGreaterThan(0)
  })

  it.each([['whole', WHOLE], ['trimmed', TRIMMED]] as const)('E1/E4/E6: converges on the host under any schedule (%s pages)', async (_form, form) => {
    for (const seed of SEEDS) {
      const run = await world(await loaded(), form, seed)
      try {
        run.dispatch({ kind: 'start', live: true })
        for (let tick = 0; tick < 240; tick++) await run.act()
        await run.settle()
        expectConverged(run.host, run.page.snapshot((await run.host.getSnapshot({ limit: 10_000 }))), run.follow().stream.timeline, true)
      } catch (error) {
        throw failedAt(seed, run.trace, error)
      } finally {
        run.dispose()
      }
    }
  })

  it('E3: folded pages converge turn for turn, and a held turn read whole takes the place of the folded one', async () => {
    for (const seed of SEEDS) {
      const run = await world(await loaded(), FOLDED, seed)
      try {
        run.dispatch({ kind: 'start', live: true })
        for (let tick = 0; tick < 240; tick++) await run.act()
        await run.settle()
        const truth = (await run.host.getSnapshot({ limit: 10_000 }))
        const folded = run.follow().stream.timeline
        expectConverged(run.host, truth, folded, false)
        const whole = new Map(trimSnapshotForTransport(truth).turns.map((turn) => [turn.id, turn]))
        const held = folded.turns.filter(turnHeld)
        coverage.heldTurns += held.length
        run.dispatch({ kind: 'held', whole: new Map(held.map((turn) => [turn.id, whole.get(turn.id)!])) })
        expect(run.follow().stream.timeline.turns).toEqual(folded.turns.map((turn) => (turnHeld(turn) ? whole.get(turn.id) : turn)))
      } catch (error) {
        throw failedAt(seed, run.trace, error)
      } finally {
        run.dispose()
      }
    }
  })
})

it('the schedules went through every path the equations are about', () => {
  for (const [path, times] of Object.entries(coverage)) expect(times, path).toBeGreaterThan(0)
})

describe('following a timeline, step by step', () => {
  const cursor = (seq: number, epoch = 'e1'): RecordCursor => ({ epoch, seq })
  const snapshot = (seq: number, epoch = 'e1'): TimelineSnapshot => ({ cursor: cursor(seq, epoch), turns: [], settlements: [], hasOlder: false })
  const batch = (from: number, to: number, epoch = 'e1'): TimelineAfterResult => ({ ok: true, batch: { from, cursor: cursor(to, epoch), turns: [], removedTurnIds: [], settlements: [] } })
  const opened = (cached: AgentWatchTimeline | null = null) => step(initialFollow('f', streamOf(cached)), { kind: 'start', live: true })
  const run = (state: Follow, ...events: FollowEvent[]) => events.reduce((at, event) => step(at.state, event), { state, effects: [] as Effect[] })
  const following = () => run(opened({ ...emptyAgentWatchTimeline(), cursor: cursor(1) }).state, { kind: 'subscribed', run: 1, current: true }).state

  it('E5: a reader that starts from a copy it can continue subscribes from its cursor and reads no snapshot', () => {
    const { state, effects } = opened({ ...emptyAgentWatchTimeline(), cursor: cursor(4) })
    expect(effects).toEqual([{ kind: 'subscribe', run: 1, subscriptionId: 'f.1', cursor: cursor(4) }])
    expect(state.stream).toMatchObject({ phase: 'ready', link: 'connecting' })
    expect(state.synced).toBe(false)
    expect(step(state, { kind: 'subscribed', run: 1, current: false }).state).toMatchObject({ synced: false, stream: { link: 'ok' } })
    expect(step(state, { kind: 'subscribed', run: 1, current: true }).state).toMatchObject({ synced: true, stream: { link: 'ok' } })
  })

  it('a reader that holds nothing looks in the local store, then reads a snapshot and subscribes from its cursor', () => {
    const cold = opened()
    expect(cold.effects).toEqual([{ kind: 'hydrate', run: 1, budgetMs: 400 }])
    const read = step(cold.state, { kind: 'hydrated', run: 1, stored: null })
    expect(read.effects).toEqual([{ kind: 'snapshot', run: 1 }])
    const landed = step(read.state, { kind: 'snapshot', run: 1, snapshot: snapshot(2) })
    expect(landed.effects).toEqual([{ kind: 'subscribe', run: 1, subscriptionId: 'f.1', cursor: cursor(2) }])
    expect(landed.state).toMatchObject({ synced: true, stream: { phase: 'ready' } })
  })

  it('takes nothing pushed before it holds a copy to continue', () => {
    const cold = step(opened().state, { kind: 'hydrated', run: 1, stored: null }).state
    expect(step(cold, { kind: 'pushed', run: 1, result: batch(0, 3) }).state).toBe(cold)
  })

  it('a gap ends the subscription and reads a snapshot again, keeping what is shown until it lands', () => {
    const gap = step(following(), { kind: 'pushed', run: 1, result: batch(2, 3) })
    expect(gap.effects.map((effect) => effect.kind)).toEqual(['unsubscribe', 'keep', 'snapshot'])
    expect(gap.state).toMatchObject({ run: 2, fresh: true, stream: { phase: 'ready', timeline: { cursor: cursor(1) } } })
    // The line coming back meanwhile still owes the snapshot.
    expect(run(gap.state, { kind: 'link', open: true }).effects.at(-1)).toEqual({ kind: 'snapshot', run: 3 })
  })

  it('a reset to another epoch retires the one left: its late results change nothing', () => {
    const reset = step(following(), { kind: 'pushed', run: 1, result: { ok: false, reset: 'epoch_changed', snapshot: snapshot(0, 'e2') } }).state
    expect(reset.stream.timeline.cursor).toEqual(cursor(0, 'e2'))
    expect(step(reset, { kind: 'pushed', run: 1, result: batch(1, 2) }).state).toBe(reset)
  })

  it('the line back subscribes again from the cursor; an answer of the run before changes nothing', () => {
    const back = step(following(), { kind: 'link', open: true })
    expect(back.effects.filter((effect) => effect.kind !== 'keep')).toEqual([
      { kind: 'unsubscribe', run: 1, subscriptionId: 'f.1' }, { kind: 'subscribe', run: 2, subscriptionId: 'f.2', cursor: cursor(1) },
    ])
    expect(step(back.state, { kind: 'pushed', run: 1, result: batch(1, 2) }).state).toBe(back.state)
  })

  it('a first read that fails is tried again on the read-retry delays, then said', () => {
    let at = step(opened().state, { kind: 'hydrated', run: 1, stored: null })
    for (const ms of LOAD_RETRY_DELAYS_MS) {
      at = step(at.state, { kind: 'loadFailed', run: 1, failure: { message: 'no answer', code: null } })
      expect(at.effects).toEqual([{ kind: 'timer', run: 1, ms }])
      at = step(at.state, { kind: 'retry', run: 1 })
      expect(at.effects).toEqual([{ kind: 'snapshot', run: 1 }])
    }
    at = step(at.state, { kind: 'loadFailed', run: 1, failure: { message: 'no answer', code: null } })
    expect(at).toMatchObject({ effects: [], state: { stream: { phase: 'error', error: 'no answer', link: 'lost' } } })
    // A failure that will not heal is said at once.
    const gone = step(step(opened().state, { kind: 'hydrated', run: 1, stored: null }).state, { kind: 'loadFailed', run: 1, failure: { message: 'gone', code: 'session_not_found' } })
    expect(gone).toMatchObject({ effects: [], state: { stream: { phase: 'error', errorCode: 'session_not_found' } } })
  })

  it('a failed catch-up keeps what is shown and is taken back by the next result', () => {
    const asked = step(following(), { kind: 'catchUp' })
    expect(asked.effects).toEqual([{ kind: 'after', run: 1, cursor: cursor(1) }])
    expect(step(asked.state, { kind: 'catchUp' }).effects).toEqual([])
    const failed = step(asked.state, { kind: 'afterFailed', run: 1, failure: { message: 'no answer', code: 'timeout' } }).state
    expect(failed.stream).toMatchObject({ phase: 'ready', link: 'lost', error: 'no answer', errorCode: 'timeout' })
    expect(step(failed, { kind: 'pushed', run: 1, result: batch(1, 2) }).state.stream).toMatchObject({ link: 'ok', error: null, errorCode: null })
  })

  it('an answer to a catch-up asked before a push went beyond it does not take the timeline back', () => {
    const asked = step(following(), { kind: 'catchUp' }).state
    const ahead = step(asked, { kind: 'pushed', run: 1, result: batch(1, 5) }).state
    const late = step(ahead, { kind: 'after', run: 1, asked: cursor(1), result: { ok: false, reset: 'gap_too_large', snapshot: snapshot(3) } }).state
    expect(late.stream.timeline.cursor).toEqual(cursor(5))
    expect(late.reading).toBe(false)
  })

  const lost = { message: 'no network', code: 'cloud_transport_uncertain' }
  const drop = (state: Follow) => step(state, { kind: 'hostEnded', run: state.run, failure: lost })

  it.each(['record_not_found', 'record_watch_failed', 'SESSION_NOT_FOUND', 'not_granted', 'revoked'])('a subscription the host ended for good (%s) is the page\'s error and is not subscribed again', (code) => {
    const ended = step(following(), { kind: 'hostEnded', run: 1, failure: { message: 'gone', code } })
    expect(ended).toMatchObject({ effects: [], state: { attempt: 0, stream: { phase: 'error', errorCode: code } } })
  })

  it('a subscription the host dropped once is subscribed again from the cursor', () => {
    const dropped = drop(following())
    expect(dropped).toMatchObject({ effects: [{ kind: 'timer', run: 1, ms: LOAD_RETRY_DELAYS_MS[0] }], state: { stream: { phase: 'ready', link: 'lost', error: null } } })
    const again = step(dropped.state, { kind: 'retry', run: 1 })
    expect(again.effects).toMatchObject([{ kind: 'subscribe', run: 1, cursor: cursor(1) }])
    const back = run(again.state, { kind: 'subscribed', run: 1, current: false }, { kind: 'pushed', run: 1, result: batch(1, 2) }).state
    expect(back).toMatchObject({ attempt: 0, stream: { link: 'ok', error: null, timeline: { cursor: cursor(2) } } })
  })

  it('a quiet conversation whose subscription drops now and then is taken again each time, and never said to fail', () => {
    let state = following()
    for (let time = 0; time < LOAD_RETRY_DELAYS_MS.length + 2; time += 1) {
      const dropped = drop(state)
      expect(dropped.effects).toEqual([{ kind: 'timer', run: 1, ms: LOAD_RETRY_DELAYS_MS[0] }])
      const back = run(dropped.state, { kind: 'retry', run: 1 }, { kind: 'subscribed', run: 1, current: false })
      expect(back.effects).toEqual([{ kind: 'after', run: 1, cursor: cursor(1) }])
      state = step(back.state, { kind: 'after', run: 1, asked: cursor(1), result: batch(1, 1) }).state
      expect(state).toMatchObject({ attempt: 0, stream: { phase: 'ready', link: 'ok', error: null } })
    }
  })

  /** The subscription is taken again and dropped again. */
  const again = (state: Follow) => drop(run(state, { kind: 'retry', run: state.run }, { kind: 'subscribed', run: state.run, current: false }).state)
  const triesOut = () => LOAD_RETRY_DELAYS_MS.reduce((at) => again(at.state), drop(following()))
  const keepsAsking = { effects: [{ kind: 'timer', run: 1, ms: LOST_RETRY_MS, seen: true }], state: { stream: { phase: 'ready', link: 'lost', error: 'no network' } } }

  it('a subscription dropped each time it is taken is asked for at growing intervals, then said once and asked for as long as the page is looked at', () => {
    let at = drop(following())
    for (const ms of LOAD_RETRY_DELAYS_MS) {
      expect(at.effects).toEqual([{ kind: 'timer', run: 1, ms }])
      at = again(at.state)
    }
    for (let time = 0; time < 20; time += 1) {
      expect(at).toMatchObject(keepsAsking)
      // Said still while it is asked again: ❌ taken back and said anew every ten seconds.
      const asked = run(at.state, { kind: 'retry', run: 1 }, { kind: 'subscribed', run: 1, current: false })
      expect(asked.state.stream).toMatchObject({ link: 'lost', error: 'no network' })
      at = drop(asked.state)
    }
    const back = run(at.state, { kind: 'retry', run: 1 }, { kind: 'subscribed', run: 1, current: false }, { kind: 'after', run: 1, asked: cursor(1), result: batch(1, 2) })
    expect(back).toMatchObject({ effects: [], state: { attempt: 0, dropped: false, stream: { link: 'ok', error: null, errorCode: null, timeline: { cursor: cursor(2) } } } })
  })

  it('a read that fails under a subscription that stands is asked again, ❌ subscribed again, until it lands', () => {
    const taken = run(drop(following()).state, { kind: 'retry', run: 1 }, { kind: 'subscribed', run: 1, current: false }).state
    let at = step(taken, { kind: 'afterFailed', run: 1, failure: lost })
    for (let time = 0; time < 5; time += 1) {
      expect(at).toMatchObject({ effects: [{ kind: 'timer', run: 1, ms: LOST_RETRY_MS, seen: true }], state: { dropped: false, stream: { link: 'lost', error: 'no network' } } })
      const asked = step(at.state, { kind: 'retry', run: 1 })
      expect(asked.effects).toEqual([{ kind: 'after', run: 1, cursor: cursor(1) }])
      at = step(asked.state, { kind: 'afterFailed', run: 1, failure: lost })
    }
    const back = run(at.state, { kind: 'retry', run: 1 }, { kind: 'after', run: 1, asked: cursor(1), result: batch(1, 2) })
    expect(back).toMatchObject({ effects: [], state: { attempt: 0, stream: { link: 'ok', error: null, timeline: { cursor: cursor(2) } } } })
    // Nothing is owed any more: a retry still to come asks for nothing. One dropped meanwhile has its own.
    expect(step(back.state, { kind: 'retry', run: 1 }).effects).toEqual([])
    expect(step(drop(taken).state, { kind: 'afterFailed', run: 1, failure: lost }).effects).toEqual([])
  })

  it('looking again after the tries ran out subscribes at once', () => {
    const looked = step(triesOut().state, { kind: 'catchUp' })
    expect(looked.effects.at(-1)).toMatchObject({ kind: 'subscribe', run: 2, cursor: cursor(1) })
    expect(looked.state).toMatchObject({ attempt: 0, stream: { error: null } })
  })

  it('a read that lands after the last try shows what it brought, and the subscription is still asked for', () => {
    const at = triesOut()
    expect(at).toMatchObject(keepsAsking)
    const landed = step(at.state, { kind: 'after', run: 1, asked: cursor(1), result: batch(1, 2) }).state
    expect(landed).toMatchObject({ dropped: true, stream: { link: 'lost', timeline: { cursor: cursor(2) } } })
    expect(step(landed, { kind: 'retry', run: 1 }).effects).toMatchObject([{ kind: 'subscribe', run: 1, cursor: cursor(2) }])
  })

  it.each(['SESSION_NOT_FOUND', 'not_granted', 'journal_unreachable', 'ssh_sign_in_required', 'server_outdated'])('a subscribe refused for what does not mend by itself (%s) is not asked for again', (code) => {
    let at = drop(following())
    for (const _ of LOAD_RETRY_DELAYS_MS) at = step(step(at.state, { kind: 'retry', run: 1 }).state, { kind: 'loadFailed', run: 1, failure: { message: 'no', code } })
    expect(at).toMatchObject({ effects: [], state: { stream: { link: 'lost', error: 'no', errorCode: code } } })
  })

  it('a read that lands while the subscription is down keeps the tries counted, and the page not said to be connected', () => {
    const dropped = drop(step(following(), { kind: 'catchUp' }).state)
    expect(dropped.state).toMatchObject({ reading: true, dropped: true, attempt: 1 })
    const landed = step(dropped.state, { kind: 'after', run: 1, asked: cursor(1), result: batch(1, 2) }).state
    expect(landed.stream.timeline.cursor).toEqual(cursor(2))
    expect(landed.attempt).toBe(1)
    expect(landed.stream.link).toBe('lost')
  })

  it('the end of a subscription heard before the answer to it: the answer does not say that it stands, and it is asked for again', () => {
    const asked = step(drop(following()).state, { kind: 'retry', run: 1 })
    const answered = run(drop(asked.state).state, { kind: 'subscribed', run: 1, current: false }).state
    expect(answered).toMatchObject({ dropped: true, reading: false })
    expect(step(answered, { kind: 'retry', run: 1 }).effects).toMatchObject([{ kind: 'subscribe', run: 1, cursor: cursor(1) }])
  })

  it('a snapshot owed that is refused is asked for again as long as the page is looked at, and at once when it is looked at again', () => {
    const gap = step(following(), { kind: 'pushed', run: 1, result: batch(4, 5) })
    expect(gap.effects.at(-1)).toEqual({ kind: 'snapshot', run: 2 })
    const refused = step(gap.state, { kind: 'loadFailed', run: 2, failure: { message: 'not ready', code: 'host_not_ready' } })
    expect(refused.effects).toEqual([{ kind: 'timer', run: 2, ms: LOST_RETRY_MS, seen: true }])
    expect(step(refused.state, { kind: 'retry', run: 2 }).effects).toEqual([{ kind: 'snapshot', run: 2 }])
    expect(step(refused.state, { kind: 'catchUp' }).effects.at(-1)).toEqual({ kind: 'snapshot', run: 3 })
  })

  it('a read overtaken by a push still says that the machine answers, once the subscription is taken again', () => {
    const pushed = step(step(following(), { kind: 'catchUp' }).state, { kind: 'pushed', run: 1, result: batch(1, 2) }).state
    const taken = run(drop(pushed).state, { kind: 'retry', run: 1 }, { kind: 'subscribed', run: 1, current: false }).state
    expect(taken).toMatchObject({ reading: true, attempt: 1, stream: { link: 'lost' } })
    const landed = step(taken, { kind: 'after', run: 1, asked: cursor(1), result: batch(1, 1) }).state
    expect(landed).toMatchObject({ reading: false, attempt: 0, stream: { link: 'ok', error: null, timeline: { cursor: cursor(2) } } })
  })

  it('says it waits for the agent while it holds the stand-in of a record not written yet', () => {
    const waiting = run(opened().state, { kind: 'hydrated', run: 1, stored: null }, { kind: 'snapshot', run: 1, snapshot: snapshot(0, 'stand-in:S') }).state
    expect(waiting.stream.waitingForRecord).toBe(true)
    const arrived = step(waiting, { kind: 'pushed', run: 1, result: { ok: false, reset: 'epoch_changed', snapshot: snapshot(1, 'e1') } }).state
    expect(arrived.stream.waitingForRecord).toBe(false)
  })

  it('an older page asked before the timeline was reset is not put in front of the new one', () => {
    const turn = (id: string, seq: number) => ({ id, seq, initiator: 'user' as const, items: [] })
    const held = run(opened().state, { kind: 'hydrated', run: 1, stored: null },
      { kind: 'snapshot', run: 1, snapshot: { ...snapshot(2), turns: [turn('b', 2)], hasOlder: true } }).state
    const older = { epoch: 'e1', turns: [turn('a', 1)], hasOlder: false }
    expect(step(held, { kind: 'older', oldest: 'b', epoch: 'e1', page: older }).state.stream.timeline).toMatchObject({ turns: [{ id: 'a' }, { id: 'b' }], hasOlder: false })
    const reset = step(held, { kind: 'pushed', run: 1, result: { ok: false, reset: 'epoch_changed', snapshot: { ...snapshot(0, 'e2'), turns: [turn('b', 2)], hasOlder: true } } }).state
    expect(step(reset, { kind: 'older', oldest: 'b', epoch: 'e1', page: older }).state).toBe(reset)
    // The host changed epoch between the page being asked and answered: read the snapshot again.
    expect(step(held, { kind: 'older', oldest: 'b', epoch: 'e1', page: { ...older, epoch: 'e2' } }).effects.at(-1)).toEqual({ kind: 'snapshot', run: 2 })
  })

  it('shows the copy held and asks nothing while no page can reach the machine', () => {
    const offline = step(initialFollow('f', streamOf({ ...emptyAgentWatchTimeline(), cursor: cursor(4) })), { kind: 'start', live: false })
    expect(offline).toMatchObject({ effects: [], state: { stream: { link: 'lost', phase: 'ready' } } })
    expect(step(offline.state, { kind: 'start', live: true }).effects).toEqual([
      { kind: 'keep', timeline: offline.state.stream.timeline }, { kind: 'subscribe', run: 2, subscriptionId: 'f.2', cursor: cursor(4) },
    ])
  })
})
