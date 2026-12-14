// @@@outbox — the one outbox: every write this device asks the server (or a session host) to make goes through here,
// from the press of a button until it is confirmed. One durable table, keyed [accountId, id]; the id is the write's
// idempotency key, chosen at enqueue and never changed by a retry, a restart or another window.
//
// A kind declares only its own part: how to send (idempotently on the id), which lane orders it, how two writes of the
// same id merge. The rest is here, once:
//   · lanes run in parallel; inside a lane one write is in flight at a time, first in first out;
//   · a write that is queued, sending or backing off holds its lane; a failed one does not;
//   · merge happens at enqueue (a read position keeps the larger seq; a reaction keeps the last wish);
//   · one backoff (retries after 1 s, 4 s and 15 s, then failed) and one timeout per attempt (an AbortSignal);
//   · a write is bound to the account it was enqueued under: only that account's drain sends it, with that account's
//     credentials; another person signing in stops the drain and aborts what is in flight, the rows stay on disk;
//   · a failed write that could not reach its target is sent again on its own when the link is back (@@@link), at the
//     next start, or when its kind says its target became ready; one the backend did not take, though the link was up,
//     also once when the backend next serves any request. A refused one waits for the person.
// Drain triggers: enqueue, ack, the retry clock, those signals. Nothing polls.

import { flushSync } from 'react-dom'
import { createClock } from '../connection/clock'
import { link } from '../connection/link'
import { rendererLogger } from '../log'
import { createOutboxWriter, fitsOutboxBatch, outboxPages } from './batches'

export type OutboxState = 'queued' | 'sending' | 'waiting' | 'failed'
/**
 * unreachable: the target did not answer (sent again automatically on recovery); rejected: the target refused it;
 * needs-file: the bytes are gone and must be chosen again; dependency: a write it depends on was discarded.
 */
export type OutboxFailureReason = 'unreachable' | 'rejected' | 'needs-file' | 'dependency'
/** `unserved`: unreachable, and the target is the backend: no answer from it, or none that says it took the write. */
export type OutboxFailure = { reason: OutboxFailureReason; message: string; code?: string; unserved?: true }

export interface OutboxItem<P = unknown> {
  accountId: string
  id: string
  kind: string
  lane: string
  /** Lane order: max(now, previous + 1) at enqueue. */
  order: number
  /** Ids of other writes that must be confirmed first. */
  dependsOn: string[]
  payload: P
  state: OutboxState
  attempts: number
  retryAt?: number
  failure?: OutboxFailure
  /** Bumped by every enqueue merge or edit: a confirmation of an older payload does not remove a newer one. */
  rev: number
  /** Internal restart fence for a discarded parent while its dependent rows are being materialized. */
  discardFence?: true
}

/** Thrown by a kind's send: the target refused the write; it fails at once and waits for the person. */
export class OutboxRejected extends Error {
  constructor(message: string, readonly reason: Exclude<OutboxFailureReason, 'unreachable'> = 'rejected', readonly code?: string) { super(message) }
}

export class OutboxTimeout extends Error {
  constructor(seconds: number) { super(`No answer within ${seconds} s`) }
}

/**
 * The server answered and refused this write: the same write gets the same answer, so it is not sent again on its own.
 * Judged from what the server said, not its wording: a Postgres SQLSTATE (PostgREST passes the database's own through)
 * refuses unless its class is transient (connection 08, rollback 40, resources 53, operator 57, system 58, internal XX,
 * lock not available 55P03); an HTTP status refuses when it is a 4xx other than 401, 408, 425 or 429. No answer, a 5xx or
 * PostgREST's own PGRST codes (its connection and credential failures) may differ next time. Looks through `cause`:
 * a writer may wrap the server's error.
 */
function isServerRefusal(error: unknown): boolean {
  for (let at = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth += 1) {
    const { code, status } = at as { code?: unknown; status?: unknown }
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return !/^(08|40|53|57|58|XX)/.test(code) && code !== '55P03'
    if (typeof status === 'number' && status >= 400 && status < 500) return ![401, 408, 425, 429].includes(status)
  }
  return false
}

/** What a failed attempt says: refused (OutboxRejected, or the server's own refusal) or unreachable. */
export function failureOf(error: unknown): OutboxFailure {
  if (error instanceof OutboxRejected) return { reason: error.reason, message: error.message, ...(error.code ? { code: error.code } : {}) }
  const message = error instanceof Error ? error.message : String(error)
  return isServerRefusal(error) ? { reason: 'rejected', message } : { reason: 'unreachable', message, unserved: true }
}

export interface OutboxKind<P = unknown, R = unknown> {
  name: string
  lane(payload: P): string
  /** Must be idempotent on item.id: the outbox sends again whenever the outcome is unknown. */
  send(item: OutboxItem<P>, signal: AbortSignal): Promise<R>
  merge?(previous: P, next: P): P
  /** Per-attempt deadline for send; null: none. Default 20 s. */
  timeoutMs?: number | null | ((item: OutboxItem<P>) => number | null)
  /**
   * Runs before each attempt, outside its deadline ("can it start" is not "did it answer"): the item to send this time
   * (a recipient resolved, a session made ready). Throwing fails the attempt like send.
   */
  prepare?(item: OutboxItem<P>, signal: AbortSignal): Promise<OutboxItem<P>>
  /** Show a recovery in flight instead of its last failure; the durable failed row still has one try per return. */
  showRetry?: boolean
  /** What a write whose dependency failed says (default: the dependency's own words). */
  blocked?(item: OutboxItem<P>, dependency: OutboxItem): string
  /** The target cannot take writes now (its host is offline): the lane waits for kick(kind) without spending an attempt. */
  ready?(item: OutboxItem<P>): boolean
  /** Failure for an error the send threw; default: failureOf. */
  failure?(error: unknown): OutboxFailure
  /** Durable completion before the row is removed (writing the confirmed message where it is read). */
  complete?(item: OutboxItem<P>, result: R): Promise<R>
  onState?(item: OutboxItem<P>): void
  onAck?(item: OutboxItem<P>, result: R): void
  onDiscard?(item: OutboxItem<P>): void
}

export interface OutboxStorage {
  list(accountId: string): Promise<OutboxItem[]>
  write(accountId: string, puts: readonly OutboxItem[], removes: readonly string[], atomic?: boolean): Promise<void>
}

/** Who is signed in. `change` fires only when the person changes (PR-A's account boundary). */
export interface OutboxAccount {
  current(): string | null
  onChange(listener: (accountId: string | null) => void): () => void
  /** The account whose credentials a request would carry right now. */
  credential(): string | null
}

interface OutboxEnqueueOptions {
  id?: string
  dependsOn?: readonly string[]
  /** Runs synchronously after persistence succeeds and before any reader can see the row. */
  beforePublish?: () => void
}

export interface Outbox {
  register<P, R>(kind: OutboxKind<P, R>): () => void
  registered(name: string): boolean
  enqueue<P>(kind: string, payload: P, options?: OutboxEnqueueOptions): Promise<OutboxItem<P>>
  /** A queued or failed write's payload (not one in flight). */
  edit<P>(id: string, payload: P): Promise<OutboxItem<P> | null>
  /** failed → queued with a fresh attempt budget. */
  retry(id: string): Promise<void>
  discard(id: string): Promise<void>
  /** A kind fails one of its own writes (its bytes could not go up). */
  fail(id: string, failure: OutboxFailure): Promise<void>
  get<P = unknown>(id: string): OutboxItem<P> | undefined
  items(): readonly OutboxItem[]
  subscribe(listener: () => void): () => void
  /** Resolves with the confirmation; rejects when it fails or is discarded. Resolves at once when nothing is pending. */
  settled<R = unknown>(id: string): Promise<R | undefined>
  /**
   * The target's first answer: resolves when the write is confirmed (or gone), rejects at its first failed attempt. For a
   * caller that tells the person right away (send now, mark all read); the write itself keeps its retries.
   */
  answered(id: string): Promise<void>
  /**
   * A kind's target became ready: drain its lanes and send its unreachable failures again. After a failed load this loads
   * the rows again.
   */
  kick(kind?: string, matches?: (item: OutboxItem) => boolean): void
  /** The account whose rows are loaded, once they are. */
  loaded(): Promise<string | null>
  accountId(): string | null
  dispose(): void
}

const log = rendererLogger('outbox')
// Owner's rule: three automatic retries, about 1 s, 4 s and 15 s apart; then the write shows as not sent (and is still
// sent again on its own when the network or its target comes back).
const OUTBOX_BACKOFF_MS = [1_000, 4_000, 15_000] as const
const OUTBOX_MAX_ATTEMPTS = OUTBOX_BACKOFF_MS.length + 1
/** Waits before loading again after a failed load (the write retries' rhythm); then a return, a served request, a caller or `kick` does. */
const LOAD_RETRY_MS = OUTBOX_BACKOFF_MS
const DISCARDED_DEPENDENCY: OutboxFailure = { reason: 'dependency', message: 'A message it follows was discarded' }
export const OUTBOX_TIMEOUT_MS = 20_000

type Waiter = { resolve: (value: unknown) => void; reject: (error: Error) => void }

export function createOutbox(deps: {
  storage: OutboxStorage
  account: OutboxAccount
  now?: () => number
}): Outbox {
  const now = deps.now ?? (() => Date.now())
  const kinds = new Map<string, OutboxKind>()
  const items = new Map<string, OutboxItem>()
  const inflight = new Map<string, AbortController>()
  // Rows whose discard is on its way to disk: nothing else may change, send or rewrite them meanwhile.
  const discarding = new Set<string>()
  const activeDiscards = new Map<string, Promise<boolean>>()
  const discardDecisions = new Map<string, Set<Promise<boolean>>>()
  // Enqueue writes still on their way to disk, by account: that account's next load reads the disk after them.
  const enqueueWrites = new Map<string, Set<Promise<unknown>>>()
  const discardFences = new Set<string>()
  let discardWork: Promise<unknown> = Promise.resolve()
  const busy = new Set<string>()
  const draining = new Set<Promise<void>>()
  // Runs while the link is down too: a write that cannot go must show as not sent, not wait unseen.
  const backoff = createClock(() => true, OUTBOX_BACKOFF_MS)
  const waiters = new Map<string, Set<Waiter>>()
  // An enqueue reads its id's row before its disk write and stores the merge after it: enqueues of one id take turns, or
  // the later of two concurrent ones overwrites the earlier with the same rev and an ack of the older payload removes both.
  const enqueuing = new Map<string, Promise<unknown>>()
  /** Failed writes that had their one try on the backend serving something, since the link was last back. */
  const served = new Set<string>()
  const listeners = new Set<() => void>()
  let account: string | null = null
  let generation = 0
  let lastOrder = 0
  let loading: Promise<string | null> = Promise.resolve(null)
  let loadFailed = false
  let loadAttempt = 0
  const writer = createOutboxWriter(deps.storage)
  let snapshot: readonly OutboxItem[] = []
  let disposed = false

  const publish = () => {
    snapshot = [...items.values()].sort((a, b) => a.order - b.order)
    for (const listener of [...listeners]) listener()
  }
  const settle = (id: string, outcome: { ok: true; value: unknown } | { ok: false; error: Error }) => {
    for (const waiter of waiters.get(id) ?? []) outcome.ok ? waiter.resolve(outcome.value) : waiter.reject(outcome.error)
    waiters.delete(id)
  }
  /** Writes keep their order on disk; a write that fails is logged loudly and reported to whoever awaits it. */
  const persist = (owner: string, puts: readonly OutboxItem[], removes: readonly string[] = [], atomic = false) => {
    const written = writer.submit(owner, puts, removes, atomic)
    void written.catch((error: unknown) => log.error({ error: String(error) }, 'outbox write failed'))
    return written
  }
  const current = (gen: number) => !disposed && gen === generation
  const kindOf = (item: OutboxItem) => kinds.get(item.kind)
  const notify = (item: OutboxItem) => {
    try { kindOf(item)?.onState?.(item) } catch (error) { log.error({ error: String(error), kind: item.kind }, 'outbox onState failed') }
  }
  /** Replace one row in memory and on disk, then tell its kind and the readers. */
  const put = (item: OutboxItem): Promise<void> => {
    if (discarding.has(item.id)) return Promise.resolve()
    items.set(item.id, item)
    publish()
    notify(item)
    return persist(item.accountId, [item])
  }

  async function persistPages(owner: string, rows: readonly OutboxItem[], stale: () => boolean): Promise<void> {
    for (const page of outboxPages(rows)) {
      if (stale()) return
      await persist(owner, page)
    }
  }

  function withDiscardedDependency(row: OutboxItem): OutboxItem {
    return { ...row, state: 'failed', failure: DISCARDED_DEPENDENCY, retryAt: undefined }
  }

  function restoredRow(row: OutboxItem, fences: ReadonlySet<string>): OutboxItem {
    if (fences.size && row.dependsOn?.some(id => fences.has(id))) return withDiscardedDependency(row)
    // In-flight writes are safe to replay by id. A queue this build no longer has now belongs to the host.
    if (row.state === 'sending' || (row.state as string) === 'held') return { ...row, state: 'queued' }
    // A start is itself a sign the target may be back.
    if ((row.state === 'waiting' || row.state === 'failed' && row.failure?.reason === 'unreachable') && row.retryAt !== 0) {
      return { ...row, retryAt: 0 }
    }
    return row
  }

  // A load stages what it read and publishes it once, after its write-back is on disk and only if it is still the current
  // attempt of the current account: a failed or unconfirmed write-back publishes nothing, and the next load reads the disk.
  async function load(next: string | null, gen: number, attempt: number): Promise<string | null> {
    if (!next) return null
    const stale = () => !current(gen) || attempt !== loadAttempt
    // A sign-out/back into the same account must not publish a parent while its discard is committing.
    const discards = discardDecisions.get(next)
    if (discards?.size) await Promise.all(discards)
    // Switched away and back while an enqueue was being written: read the disk once it is there (or failed).
    const writes = enqueueWrites.get(next)
    if (writes?.size) await Promise.allSettled([...writes])
    if (stale()) return account
    const rows = await deps.storage.list(next)
    if (stale()) return account
    const fences = new Set(rows.filter(row => row.discardFence).map(row => row.id))
    const staged: OutboxItem[] = []
    const restarted: OutboxItem[] = []
    for (const row of rows) {
      if (row.discardFence) continue
      const item = restoredRow(row, fences)
      if (item !== row) restarted.push(item)
      staged.push({ ...item, rev: item.rev ?? 0 })
    }
    await persistPages(next, restarted, stale)
    // The fence outlives every dependent write, even if this load is interrupted between batches.
    for (const id of fences) {
      if (stale()) return account
      await persist(next, [], [id])
    }
    if (stale()) return account
    for (const item of staged) {
      lastOrder = Math.max(lastOrder, item.order)
      items.set(item.id, item)
    }
    publish()
    for (const item of items.values()) notify(item)
    pump()
    return next
  }

  function switchAccount(next: string | null): void {
    if (next === account && !disposed) return
    generation += 1
    loadRetries = 0
    for (const controller of inflight.values()) controller.abort(new Error('account changed'))
    inflight.clear()
    discarding.clear()
    activeDiscards.clear()
    discardFences.clear()
    busy.clear()
    backoff.clear()
    served.clear()
    for (const id of [...waiters.keys()]) settle(id, { ok: false, error: new Error('account changed') })
    items.clear()
    lastOrder = 0
    account = next
    // The new account's load is in place before anyone hears of the change: a reader it wakes waits on that load.
    startLoad(next, generation)
    publish()
  }

  // A load that failed (its database was gone) fails the callers waiting on it, once; the next caller loads again, and
  // so does a bounded retry: rows already accepted on disk must not wait for someone to call.
  let loadRetry: ReturnType<typeof setTimeout> | undefined
  let loadRetries = 0
  function startLoad(next: string | null, gen: number): void {
    clearTimeout(loadRetry)
    loadFailed = false
    loadAttempt += 1
    const attempt: Promise<string | null> = load(next, gen, loadAttempt).then((loadedAccount) => {
      if (loading === attempt) loadRetries = 0
      return loadedAccount
    }, (error: unknown) => {
      log.error({ error: String(error) }, 'outbox rows could not be loaded')
      if (loading === attempt) {
        loadFailed = true
        const delay = LOAD_RETRY_MS[loadRetries++]
        if (delay !== undefined) loadRetry = setTimeout(() => { if (loadFailed && current(gen)) void currentLoad().catch(() => undefined) }, delay)
      }
      throw error
    })
    // Logged above; a switch that nobody awaits leaves no unhandled rejection, and callers awaiting `loading` still see it.
    attempt.catch(() => undefined)
    loading = attempt
  }
  const currentLoad = () => {
    if (loadFailed && !disposed) startLoad(account, generation)
    return loading
  }

  // ── drain ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  function pump(): void {
    if (disposed || !account) return
    const lanes = new Set<string>()
    for (const item of items.values()) lanes.add(item.lane)
    for (const lane of lanes) if (!busy.has(lane)) {
      const drain = runLane(lane, generation)
      draining.add(drain)
      void drain.then(() => { draining.delete(drain) })
    }
  }

  /** The write that goes next in this lane, or why nothing can go now. */
  function head(lane: string): OutboxItem | null {
    const rows = [...items.values()].filter((item) => item.lane === lane).sort((a, b) => a.order - b.order)
    for (const item of rows) {
      if (discarding.has(item.id)) continue
      if (item.state === 'failed') {
        // Unreachable failures go again only when something says the target is back (retryAt cleared by a trigger).
        if (item.failure?.reason === 'unreachable' && item.retryAt === 0) return item
        continue
      }
      if (item.state === 'waiting' && item.retryAt !== 0) return null // its turn on the clock pumps
      return item
    }
    return null
  }

  async function runLane(lane: string, gen: number): Promise<void> {
    busy.add(lane)
    try {
      for (;;) {
        if (!current(gen)) return
        const item = head(lane)
        if (!item) return
        const kind = kindOf(item)
        if (!kind) return // registered later; register() pumps
        const blocker = item.dependsOn.map((id) => items.get(id)).find(Boolean)
        if (blocker) {
          if (item.state === 'failed') {
            // Sent again only after what it follows: back to not due, the dependency's confirmation pumps it.
            items.set(item.id, { ...item, retryAt: undefined })
            continue
          }
          if (blocker.state === 'failed') {
            await fail(item, { reason: blocker.failure?.reason === 'unreachable' || blocker.failure?.reason === 'dependency' ? blocker.failure.reason : 'rejected',
              message: kind.blocked?.(item, blocker) ?? blocker.failure?.message ?? 'A message it follows was not sent' }, gen)
            continue
          }
          return // the dependency's confirmation pumps again
        }
        if (kind.ready && !kind.ready(item)) return
        if (deps.account.credential() !== item.accountId) return
        await attempt(item, kind, gen)
      }
    } catch (error) {
      // Its own disk write failed (the storage connection was lost): the lane goes again on the clock, not only when
      // something else happens to pump it. The row keeps its id, so a write the target already took is not taken twice.
      log.error({ error: String(error), lane }, 'outbox lane stopped')
      if (current(gen)) backoff.failed(`lane:${lane}`, pump)
    } finally {
      if (current(gen)) busy.delete(lane)
    }
  }

  async function fail(item: OutboxItem, failure: OutboxFailure, gen: number): Promise<void> {
    if (!current(gen) || !items.has(item.id) || discarding.has(item.id)) return
    const failed: OutboxItem = { ...item, state: 'failed', failure, retryAt: undefined }
    // Failed is what it is, written down or not: whoever waits on it hears so either way.
    try { await put(failed) } finally { settle(item.id, { ok: false, error: new Error(failure.message) }) }
  }

  async function attempt(item: OutboxItem, kind: OutboxKind, gen: number): Promise<void> {
    const background = item.state === 'failed'
    // Do not start a new on-disk retry budget for one recovery event.
    const sending: OutboxItem = { ...item, state: background && !kind.showRetry ? 'failed' : 'sending', retryAt: undefined }
    if (background) { items.set(item.id, sending); publish(); if (kind.showRetry) notify(sending) } else await put(sending)
    if (!current(gen) || discarding.has(item.id) || !items.has(item.id)) return
    const controller = new AbortController(), begunAt = returns
    inflight.set(item.id, controller)
    const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }))
    aborted.catch(() => undefined)
    let timer: ReturnType<typeof setTimeout> | undefined, result: unknown, error: unknown, ok = false
    try {
      const prepared = kind.prepare ? await Promise.race([kind.prepare(sending, controller.signal), aborted]) : sending
      const timeoutMs = typeof kind.timeoutMs === 'function' ? kind.timeoutMs(prepared) : kind.timeoutMs === undefined ? OUTBOX_TIMEOUT_MS : kind.timeoutMs
      if (timeoutMs !== null) timer = setTimeout(() => controller.abort(new OutboxTimeout(timeoutMs / 1000)), timeoutMs)
      result = await Promise.race([Promise.resolve().then(() => kind.send(prepared, controller.signal)), aborted])
      if (kind.complete && current(gen) && items.get(item.id)?.rev === sending.rev) result = await Promise.race([kind.complete(sending, result), aborted])
      ok = true
    } catch (thrown) {
      error = thrown
    } finally {
      clearTimeout(timer)
      if (inflight.get(item.id) === controller) inflight.delete(item.id)
    }
    if (!current(gen) || discarding.has(item.id)) return
    const live = items.get(item.id)
    if (!live) return // discarded while in flight
    if (ok) {
      if (live.rev !== sending.rev) {
        // A newer payload merged in meanwhile: it is the one that must be confirmed now.
        await put({ ...live, state: 'queued', attempts: 0, failure: undefined, retryAt: undefined })
        return
      }
      items.delete(item.id)
      backoff.done(item.id)
      publish()
      // The target took it: that is settled whether or not its row could be taken off the disk yet. A removal that could
      // not be written goes again on the clock; until it lands, a reload sends the row again under its own id, which the
      // target takes once.
      settle(item.id, { ok: true, value: result })
      try { kind.onAck?.(sending, result) } catch (ackError) { log.error({ error: String(ackError), kind: item.kind }, 'outbox onAck failed') }
      removeConfirmed(item.accountId, item.id, gen)
      pump() // what waited for it, in other lanes
      return
    }
    const failure = kind.failure ? kind.failure(error) : failureOf(error)
    const attempts = live.attempts + 1
    log.warn({ kind: item.kind, id: item.id, attempts, reason: failure.reason, error: failure.message }, 'outbox write not confirmed')
    // The link came back while it was out: it went with the old connection, and what goes on a return goes now. No try counted.
    if (failure.reason === 'unreachable' && begunAt !== returns) {
      backoff.done(item.id)
      await put({ ...live, retryAt: 0, failure, state: background ? 'failed' : 'waiting' })
      return
    }
    if (failure.reason !== 'unreachable' || background || attempts >= OUTBOX_MAX_ATTEMPTS) {
      await fail({ ...live, attempts }, failure, gen)
      pump() // what waited for it fails with it
      return
    }
    if (attempts === 1) { backoff.done(item.id); served.delete(item.id) } // a first try (of a newer payload, too) starts over
    // Its turn is set before the write: a write that fails (the storage was gone) leaves it waiting in memory, and its
    // turn still comes.
    backoff.failed(item.id, () => {
      const waiting = items.get(item.id)
      if (waiting?.state !== 'waiting') return
      items.set(item.id, { ...waiting, retryAt: 0 })
      pump()
    })
    await put({ ...live, state: 'waiting', attempts, failure, retryAt: undefined })
  }

  /**
   * Take a confirmed write's row off the disk. Ids come back (a stream's read, a reaction taken back and given again): a
   * newer write under the same id owns its row once it is queued, so the removal goes only while none is (one being
   * enqueued is waited for), and in the one order of disk writes (persist).
   */
  function removeConfirmed(owner: string, id: string, gen: number): void {
    const key = `removed:${id}`
    // An enqueue of the id is out: whether its row replaced this one is known only once it settles (a refused one did not).
    const turn = enqueuing.get(id)
    if (turn) { void turn.catch(() => undefined).then(() => removeConfirmed(owner, id, gen)); return }
    if (!current(gen) || items.has(id)) { backoff.done(key); return }
    persist(owner, [], [id]).then(() => backoff.done(key), () => {
      if (current(gen)) backoff.failed(key, () => removeConfirmed(owner, id, gen))
    })
  }

  /** How often the link has come back. */
  let returns = 0

  /** Recovery: everything waiting goes now, every unreachable failure goes again. */
  function recover(kind?: string, matches?: (item: OutboxItem) => boolean): void {
    if (!account) return
    // Rows that never loaded (the storage was gone): load them first; a load that succeeds pumps them.
    if (loadFailed) { void currentLoad().catch(() => undefined); return }
    const due: OutboxItem[] = []
    for (const item of items.values()) {
      if (kind && item.kind !== kind || matches && !matches(item)) continue
      if (item.state === 'waiting' || item.state === 'failed' && item.failure?.reason === 'unreachable' && item.retryAt !== 0) {
        backoff.done(item.id)
        served.delete(item.id)
        due.push({ ...item, retryAt: 0 })
      }
    }
    for (const item of due) items.set(item.id, item)
    if (due.length) publish()
    pump()
  }

  /**
   * The backend served a request: what it did not take before may go now. Once for each write: where only its own endpoint
   * fails, everything else keeps being served, and a try for each answer would never end.
   */
  function backendServed(): void {
    let due = false
    for (const item of items.values()) {
      if (item.state !== 'failed' || !item.failure?.unserved || item.retryAt === 0 || inflight.has(item.id) || served.has(item.id)) continue
      served.add(item.id)
      items.set(item.id, { ...item, retryAt: 0 })
      due = true
    }
    if (due) pump()
  }

  // ── public ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  const requireLoaded = async (): Promise<{ owner: string; gen: number }> => {
    const gen = generation
    const owner = await currentLoad()
    if (!owner || !current(gen) || owner !== account) throw new Error('No account is signed in for the outbox')
    return { owner, gen }
  }

  async function enqueueInTurn(name: string, payload: unknown, id: string, options: OutboxEnqueueOptions, discardedDependency = false): Promise<OutboxItem<never>> {
    const kind = kinds.get(name)
    if (!kind) throw new Error(`Outbox kind ${name} is not registered`)
    const { owner, gen } = await requireLoaded()
    // Returning from requireLoaded takes turns of its own: an account switched away and back in them has a load that did
    // not see this write coming. Check again, and register the write below without waiting on anything first.
    if (!current(gen) || owner !== account) throw new Error('The account changed before the write was queued')
    const previous = items.get(id)
    if (discardFences.has(id)) throw new Error('The previous discard is still being saved')
    let item: OutboxItem
    if (previous) {
      if (previous.kind !== name) throw new Error(`Outbox id ${id} belongs to ${previous.kind}`)
      if (!kind.merge) throw new Error(`Outbox id ${id} is already queued`)
      const merged = kind.merge(previous.payload, payload)
      item = { ...previous, payload: merged, lane: kind.lane(merged), rev: previous.rev + 1,
        ...(previous.state === 'failed' || previous.state === 'waiting' ? { state: 'queued' as const, attempts: 0, failure: undefined, retryAt: undefined } : {}) }
    } else {
      lastOrder = Math.max(now(), lastOrder + 1)
      item = { accountId: owner, id, kind: name, lane: kind.lane(payload), order: lastOrder, dependsOn: [...options.dependsOn ?? []],
        payload, state: 'queued', attempts: 0, rev: 0 }
    }
    if (discardedDependency || item.dependsOn.some(parent => discardFences.has(parent))) item = withDiscardedDependency(item)
    // Durable first: a write the disk did not take is not accepted, and nothing in memory says otherwise.
    const written = persist(owner, [item])
    const writes = enqueueWrites.get(owner) ?? new Set<Promise<unknown>>()
    enqueueWrites.set(owner, writes)
    writes.add(written)
    try { await written } finally {
      writes.delete(written)
      if (!writes.size && enqueueWrites.get(owner) === writes) enqueueWrites.delete(owner)
    }
    const accepted = () => {
      // A UI update cannot undo a durable enqueue.
      try { options.beforePublish?.() } catch (error) {
        log.error({ error: String(error), kind: item.kind }, 'outbox beforePublish failed')
      }
    }
    // On disk under its own account the write is accepted, even if the account changed meanwhile: refusing it would have
    // the caller write it again. That account's load waits for this write (`enqueueWrites`), so it lists and sends it.
    if (!current(gen)) {
      accepted()
      return item as OutboxItem<never>
    }
    const publishItem = () => {
      accepted()
      items.set(id, item)
      publish()
      notify(item)
    }
    // Commit the submitting editor and the pending row together.
    if (options.beforePublish) flushSync(publishItem)
    else publishItem()
    link.acted()
    pump()
    return item as OutboxItem<never>
  }

  const stopAccount = deps.account.onChange((next) => switchAccount(next))
  // Only once its retries are spent, the last one run and failed too (`loadRetries` counts each failure, so it passes the
  // length only then; before that the timer has it), a failed load runs again when the person comes back, the link does (`recover`) or any request is
  // served: once for the current account, merged with any caller or kick, never on a timer.
  const loadAgainIfFailed = () => {
    if (loadFailed && loadRetries > LOAD_RETRY_MS.length && account && !disposed) void currentLoad().catch(() => undefined)
  }
  const stopServed = link.onServed(() => { loadAgainIfFailed(); backendServed() })
  const stopReturn = link.onReturn(loadAgainIfFailed)
  const stopBack = link.onBack(() => {
    returns += 1
    recover()
    if (busy.size > 0) link.first(Promise.all(draining)) // sends under way; the reads follow them (@@@writes-first)
  })
  const stopWaiting = link.waitsWhile(() => [...items.values()].some((item) => item.state !== 'failed' || item.failure?.reason === 'unreachable'))
  switchAccount(deps.account.current())

  return {
    register(kind) {
      if (kinds.has(kind.name)) throw new Error(`Outbox kind ${kind.name} is already registered`)
      kinds.set(kind.name, kind as OutboxKind) // stored erased: a kind only ever receives its own items
      for (const item of items.values()) if (item.kind === kind.name) notify(item)
      pump()
      return () => { if (kinds.get(kind.name) === kind) kinds.delete(kind.name) }
    },
    enqueue(name, payload, options = {}) {
      const id = options.id ?? crypto.randomUUID()
      const before = enqueuing.get(id)
      const discardsAtSubmit = activeDiscards.size ? new Map(activeDiscards) : null
      const gen = generation
      const turn = (async () => {
        if (before) await before.catch(() => undefined)
        if (!current(gen)) throw new Error('The account changed before the write was queued')
        const sameDiscard = discardsAtSubmit?.get(id)
        if (sameDiscard) await sameDiscard
        const parents = discardsAtSubmit ? [...options.dependsOn ?? [], ...items.get(id)?.dependsOn ?? []] : []
        const depsClosing = parents.flatMap(parent => discardsAtSubmit?.get(parent) ?? [])
        const discarded = depsClosing.length !== 0 && (await Promise.all(depsClosing)).some(Boolean)
        if (!current(gen)) throw new Error('The account changed before the write was queued')
        return enqueueInTurn(name, payload, id, options, discarded)
      })()
      enqueuing.set(id, turn)
      void turn.catch(() => undefined).then(() => { if (enqueuing.get(id) === turn) enqueuing.delete(id) })
      return turn
    },
    async edit(id, payload) {
      const item = items.get(id)
      if (!item || item.state === 'sending' || inflight.has(id) || discarding.has(id)) return null
      const edited: OutboxItem = { ...item, payload, lane: kindOf(item)?.lane(payload) ?? item.lane, rev: item.rev + 1 }
      await put(edited)
      pump()
      return edited as OutboxItem<never>
    },
    async retry(id) {
      const item = items.get(id)
      if (!item || item.state !== 'failed' || discarding.has(id) || item.dependsOn.some(parent => discardFences.has(parent))) return
      await put({ ...item, state: 'queued', attempts: 0, failure: kindOf(item)?.showRetry ? item.failure : undefined, retryAt: undefined })
      link.acted()
      pump()
    },
    discard(id) {
      const item = items.get(id)
      if (!item || discarding.has(id)) return Promise.resolve()
      const gen = generation
      const stale = () => !current(gen)
      // Snapshot already submitted enqueues. Later dependents wait for this discard's durable decision.
      const submitted = [...enqueuing.values()]
      const preceding = discardWork
      let decide!: (committed: boolean) => void
      const decision = new Promise<boolean>(resolve => { decide = resolve })
      activeDiscards.set(id, decision)
      const ownerDiscards = discardDecisions.get(item.accountId) ?? new Set<Promise<boolean>>()
      ownerDiscards.add(decision)
      discardDecisions.set(item.accountId, ownerDiscards)
      discarding.add(id)
      inflight.get(id)?.abort(new Error('discarded'))
      const action = (async () => {
        let committed = false
        let failed: OutboxItem[] = []
        const lockedChildren: string[] = []
        try {
          await preceding
          await Promise.allSettled(submitted)
          if (stale()) return
          failed = [...items.values()].filter(row => row.id !== id && row.dependsOn.includes(id)).map(withDiscardedDependency)
          for (const row of failed) if (!discarding.has(row.id)) { discarding.add(row.id); lockedChildren.push(row.id) }
          if (fitsOutboxBatch(item.accountId, failed, [id])) {
            await persist(item.accountId, failed, [id], true)
            committed = true
          } else {
            // A small durable replacement at the parent's key prevents a restart sending children after a partial sweep.
            await persist(item.accountId, [{ ...withDiscardedDependency(item), kind: 'discard-fence', lane: '',
              dependsOn: [], payload: null, discardFence: true }])
            committed = true
            if (stale()) return
            discardFences.add(id)
            try {
              await persistPages(item.accountId, failed, stale)
              if (!stale()) {
                await persist(item.accountId, [], [id])
                if (!stale()) discardFences.delete(id)
              }
            } catch {
              // The discard is already durable. Keep the fence for the next successful load instead of replaying the parent.
            }
          }
          if (stale()) return
          items.delete(id)
          for (const row of failed) items.set(row.id, row)
          publish()
          settle(id, { ok: false, error: new Error('discarded') })
          for (const row of failed) { notify(row); settle(row.id, { ok: false, error: new Error(DISCARDED_DEPENDENCY.message) }) }
          try { kindOf(item)?.onDiscard?.(item) } catch (error) { log.error({ error: String(error), kind: item.kind }, 'outbox onDiscard failed') }
        } finally {
          ownerDiscards.delete(decision)
          if (!ownerDiscards.size) discardDecisions.delete(item.accountId)
          decide(committed)
          if (!stale()) {
            activeDiscards.delete(id)
            discarding.delete(id)
            for (const child of lockedChildren) discarding.delete(child)
            pump()
          }
        }
      })()
      discardWork = action.catch(() => undefined)
      return action
    },
    async fail(id, failure) {
      const item = items.get(id)
      if (item) await fail(item, failure, generation)
      pump()
    },
    registered: (name) => kinds.has(name),
    get: (id) => items.get(id) as OutboxItem<never> | undefined,
    items: () => snapshot,
    subscribe: (listener) => (listeners.add(listener), () => { listeners.delete(listener) }),
    settled(id) {
      const item = items.get(id)
      if (!item) return Promise.resolve(undefined)
      if (item.state === 'failed') return Promise.reject(new Error(item.failure?.message ?? 'not sent'))
      return new Promise((resolve, reject) => {
        waiters.set(id, (waiters.get(id) ?? new Set()).add({ resolve: resolve as (value: unknown) => void, reject }))
      })
    },
    answered(id) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const item = items.get(id)
          if (item && !item.failure) return
          stop()
          if (item) reject(new Error(item.failure!.message)); else resolve()
        }
        const stop = (listeners.add(check), () => { listeners.delete(check) })
        check()
      })
    },
    kick: recover,
    loaded: currentLoad,
    accountId: () => account,
    dispose() {
      if (disposed) return
      switchAccount(null)
      disposed = true
      clearTimeout(loadRetry)
      stopAccount(); stopBack(); stopServed(); stopReturn(); stopWaiting()
    },
  }
}
