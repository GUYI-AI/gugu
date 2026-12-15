import { CancelledError, QueryClient, QueryObserver, hashKey, keepPreviousData, onlineManager, replaceEqualDeep, useIsFetching, useQueries, useQuery, type Query, type QueryCacheNotifyEvent, type QueryFunctionContext, type QueryKey, type QueryOptions, type UseQueryResult } from '@tanstack/react-query'
import { useMemo, useRef, useSyncExternalStore } from 'react'
import { observeRendererSession } from './sessionPublication'
import { link } from './connection/link'
import { recordSnapshotRefusal } from './perfCounters'
import { replicaNetwork } from './replicaNetwork'
import { rendererLogger } from './log'
import { freezeInDev } from './freeze-in-dev'

/**
 * @@@replica — one replica per kind of data a surface shows (open-flicker, owner 2026-11-14).
 * @@@client-state-model — the model this implements (classes, push tiers, invariants): docs/design/client-state-model.md.
 *
 * Responsible for: reading, caching outside any component, prefetching, invalidation and background refresh, the
 * snapshot kept across restarts, and a lifecycle that follows the signed-in account (never the subscribers or the
 * mount). Not responsible for: writes (services stay where they are and hand their result to `set`), push-fed live
 * state (agent presence keeps its own store), or how a surface draws.
 *
 * A reading is `unknown`, a `value`, or an `error`. A first read that has not answered within `FIRST_READ_STALL_MS` is still
 * `unknown`, with a `stalled` retry (@@@first-read-stall). There is no default: a surface that has never read this data on
 * this device and account draws a neutral placeholder (`<Unknown/>`), never something that looks like a value — a switch
 * drawn off, a 0, an empty-list sentence, a raw id.
 *
 * Queries are key-only (the shape `attachmentQuery` introduced): the client's one queryFn takes the inputs from the key
 * and calls the reader registered at module level, so the cache never keeps a component's render closure alive.
 * Shell and task page are two entries of one build and load the same chunk, so this module (and the client) exists once
 * per document; the PR verifies that on a running Electron rather than trusting a comment.
 */

export type Reading<V> =
  /**
   * `stalled`: this entry's first read has been on its way longer than `FIRST_READ_STALL_MS` (@@@first-read-stall). Still
   * unknown, so whatever waits for the value keeps waiting (❌ an `error`, which some readers take as "cannot tell" and go
   * on with a default nobody chose); a surface that waits says so and offers this retry: the entry's `reset`.
   */
  | { state: 'unknown'; stalled?: Retry }
  /**
   * `stale`: past `fresh` (or a snapshot): a read may replace it, whether or not one is on its way.
   * `previous`: the previously asked arguments' value (`keepPrevious`), shown while these arguments' first read is on its way.
   * `error`: the last refresh (or retried one) failed.
   */
  | { state: 'value'; value: V; stale: boolean; previous?: boolean; error: Error | null; retry?: Retry }
  | { state: 'error'; error: Error; retry?: Retry }

/**
 * Read this entry again (what a surface's 「重试」 does), bound to the reading's own arguments: ❌ a closure per surface naming
 * the model and its arguments again. Every reading the replica hands out carries it (one function per entry, so it is
 * stable across renders); a reading a test or an adapter builds by hand may leave it out.
 */
export type Retry = () => Promise<void>

export const UNKNOWN: Reading<never> = { state: 'unknown' }

/**
 * The failure a surface says for a reading (with components/ui/RefreshFailed): an error reading's, or a refresh that failed
 * over a value it still shows. null = nothing to say. ❌ only `state === 'error'`: the old value would read as current.
 */
export function refreshFailure(reading: Reading<unknown>): Error | null {
  return reading.state === 'unknown' ? null : reading.error
}

/** The value a reading shows, or undefined (unknown, or an error with nothing read). */
export function valueOf<V>(reading: Reading<V>): V | undefined {
  return reading.state === 'value' ? reading.value : undefined
}

/**
 * The retry of the readings given whose first read stalled (@@@first-read-stall), for the surface that waits on them: it
 * resets every stalled one. undefined while none is stalled.
 */
export function stalledRetry(...readings: Reading<unknown>[]): (() => void) | undefined {
  const retries = readings.flatMap((reading) => (reading.state === 'unknown' && reading.stalled ? [reading.stalled] : []))
  return retries.length > 0 ? () => { for (const retry of retries) void retry() } : undefined
}

/** The reading's own retry, for a 「重试」 drawn by hand beside its failure (none before the first answer). */
export function retryOf(reading: Reading<unknown>): (() => void) | undefined {
  const retry = reading.state === 'unknown' ? undefined : reading.retry
  return retry ? () => void retry() : undefined
}

type Scope = 'account' | 'device'

/**
 * `log`: the account log (lib/account/accountLog). `events`: an event of the account's own channel that the log does not keep.
 * `head`: a group's head channel; who draws the entry hears it stand again (topicLineChanges `all`) and reads it.
 */
type Teller = 'log' | 'events' | 'head'

type Later<A extends unknown[]> = A extends unknown[] ? A : never

type Definition<A extends unknown[], V> = {
  /** Unique; part of every key and of the snapshot. Change it when the value's shape changes. */
  name: string
  /** `account`: the reader gets the account id and the cache and snapshot leave with the account. `device`: this device's data. */
  scope: Scope
  /** How long a value is fresh (ms); past it, a mount or `refresh` reads again in the background. Default 0. */
  fresh?: number
  /**
   * How long an entry nobody shows stays in memory (ms). Default: as long as the account (Infinity). A function decides per
   * entry: an entry keyed by free text (a search typed) is never asked again, so it is kept briefly while the rest stay.
   */
  keep?: number | ((...args: Later<A>) => number)
  /**
   * Keep the last value across restarts (localStorage). Display values only: never tokens or credentials. A persisting
   * model declares its limits (@@@client-state-model, persistence): an entry larger than `maxBytes` is not kept (it is
   * unknown on the next start), and only the newest `maxEntries` keys of this model are kept. A refused write is said
   * (console error and a diagnostics counter), ❌ swallowed. The two snapshot blocks (account, device) stay within
   * the sum of their models' limits.
   * `kept`: the part of a value the snapshot holds, when the first frame needs less than a read brings (a value whose size
   * grows with what the account has would otherwise outgrow `maxBytes` and leave the first frame empty). What it leaves
   * out must read as "not read yet" to every reader; the restored entry is read again at once, as any restored one.
   */
  persist?: { maxBytes: number; maxEntries: number; kept?: (value: V) => V }
  /** What tells that its entries changed (@@@told-again), where it differs, per entry. Left out: nothing tells. */
  toldBy?: Teller | ((...args: Later<A>) => Teller | undefined)
  /** `refresh` shares a read already on its way instead of cancelling it (for reads that are retried and polled). */
  refreshJoinsRead?: boolean
  /** Read again this often while a surface shows it (ms); a function (value, failure, arguments) decides per entry (false = not now). */
  refreshEvery?: number | ((value: NoInfer<V> | undefined, error: Error | null, ...args: Later<A>) => number | false)
  /**
   * `always`: read even while the link to the backend is down, and fail loud instead of waiting unknown: what this device
   * answers (main, the local library), and what a machine answers, whose line (ssh, this phone's own host) is another one.
   * A function decides per entry. Default: `always` for `device`, `online` for `account`.
   */
  networkMode?: 'online' | 'always' | ((...args: Later<A>) => 'online' | 'always')
  /**
   * A push-fed model's change feed (pair with `fresh: Infinity`): `start` runs when the first surface showing an entry of
   * a `group` (default: all of the model's, per owner) appears, its return when the last goes. Entries of the group that
   * already hold a value are read again when it starts: what changed while nobody listened.
   */
  watch?: {
    group?: (...args: Later<A>) => unknown
    start: (owner: string, ...args: Later<A>) => () => void
  }
  /** How many times a failed read is retried before the reading is an error (or, per failure and entry, whether). Default 0: fail loud. */
  retry?: number | true | ((failures: number, error: Error, ...args: Later<A>) => boolean)
  retryDelay?: (attempt: number) => number
  /** A synchronous first source on this device (the IM library's copy), shown stale until the read lands; ❌ a second `persist`. */
  local?: (owner: string, ...args: A) => V | undefined | Promise<V | undefined>
  /** How a new answer joins the shown one (keep the order rows were drawn in); default: the new answer replaces it. */
  merge?: (shown: V, next: V) => V
  /** Groups this model belongs to: `refreshTag(tag, …args)` reads every model of the group again (❌ a hand-written fan-out). */
  tags?: readonly string[]
  /**
   * What a `reset` of an entry also drops: something its read waits on that has not come yet (a connection still being
   * made) and would hold the next read the same way. A stalled first read's retry is a reset (@@@first-read-stall).
   */
  onReset?: (...args: Later<A>) => void
} & (
  | { read: (owner: string, ...args: A) => Promise<V>; networkRead?: never }
  /** Only for disposable network reads. IPC, local reads and work that must finish use read. */
  | { networkRead: (net: ReturnType<typeof replicaNetwork>, owner: string, ...args: A) => Promise<V>; read?: never }
)

const definitions = new Map<string, Definition<unknown[], unknown>>()

/**
 * @@@write-over-read — writes put on an entry (`set`, `at().set`: a write's answer, a push), counted per entry. A read
 * that began before a write cannot overwrite it: when it lands (answered or failed) after a write, the written value stays
 * — it is the newer one. ❌ A counter per caller (the rule is the replica's, for every model).
 */
const writes = new Map<string, number>()

/** Rereads begun per entry: of two on their way, the one begun later lands. */
const rereads = new Map<string, number>()

/** Entries whose last read failed (its failure already logged). */
const failing = new Set<string>()

/** The context of the read `definition.read` is being called for (set only while that call is synchronous). */
let readStarting: { context: QueryFunctionContext; signal?: AbortSignal } | null = null

/**
 * The signal of the read being started, for a `read` that waits on something before its request (a connection still
 * being made): aborted when that read is cancelled (a reset, nobody shows it), so it stops instead of sending a request
 * for an attempt that is gone. Call it before the read's first await. ❌ For network reads: `networkRead` has its signal.
 */
export function readAbortSignal(): AbortSignal {
  if (!readStarting) throw new Error('readAbortSignal() outside the start of a replica read')
  // Read from the context only when asked: react-query aborts (rather than lets finish) a read whose signal was taken.
  return (readStarting.signal ??= readStarting.context.signal)
}

const readFromKey = async (context: QueryFunctionContext) => {
  const { queryKey } = context
  const [name, owner, ...args] = queryKey as [string, string, ...unknown[]]
  const definition = definitions.get(name)
  if (!definition) throw new Error(`No replica named ${name}`)
  const hash = hashKey(queryKey)
  const before = writes.get(hash) ?? 0
  const overtaken = () => (writes.get(hash) ?? 0) !== before && queryClient.getQueryData(queryKey) !== undefined
  let signal: AbortSignal | undefined
  try {
    let value: unknown
    if (definition.networkRead) {
      signal = context.signal
      value = await definition.networkRead(replicaNetwork(signal), owner, ...args)
    } else {
      const starting: NonNullable<typeof readStarting> = { context }
      readStarting = starting
      let reading: Promise<unknown>
      try { reading = definition.read(owner, ...args) } finally { readStarting = null }
      signal = starting.signal
      value = await reading
    }
    failing.delete(hash)
    if (!overtaken()) return value
  } catch (error) {
    // A read stopped because nobody shows its entry any more did not fail.
    if (signal?.aborted) throw error
    // Repeated poll failures log once until the entry reads successfully.
    if (!failing.has(hash)) replicaLog.warn({ model: name, args, error }, `${name}: read failed`)
    failing.add(hash)
    if (!overtaken()) throw error
  }
  return queryClient.getQueryData(queryKey)
}

export const queryClient: QueryClient = new QueryClient({ defaultOptions: { queries: { queryFn: readFromKey, refetchOnReconnect: false, refetchOnWindowFocus: false } } })

/**
 * @@@told-again - an account's entry is current as long as what tells of its changes is not broken, and is read once when
 * that stands again: on screen at once, elsewhere when it is next shown. Coming back to the app is no reason to read.
 *   - nothing tells (the default): when the link is back. A value that never changes (`fresh: Infinity`) is not read again,
 *     only a read that failed.
 *   - `toldBy`: when that stands again, not before, or what is said in between is lost (lib/account: followAccountEvents).
 *     The log does not fall with the link: it is read on from where it was, so what it tells of is read again only when
 *     it skips a stretch (lib/account/accountLog, @@@jump), or when its read failed.
 * What this computer or another machine answers (`networkMode: 'always'`) is no matter of the backend's link: only a failure is read again.
 */
export async function readToldAgain(teller: Teller | undefined, which: (query: Query) => boolean = () => true): Promise<void> {
  const owner = account.id
  if (!owner) return
  const tellerOf = ({ toldBy }: Definition<unknown[], unknown>, query: Query) => typeof toldBy === 'function' ? toldBy(...query.queryKey.slice(2)) : toldBy
  const due = (definition: Definition<unknown[], unknown>) => (query: Query): boolean => which(query) && (query.state.status === 'error'
    || (tellerOf(definition, query) === teller && (query.options as { networkMode?: string }).networkMode !== 'always' && (teller !== undefined || definition.fresh !== Infinity)))
  const told = [...definitions.values()].filter(({ scope, toldBy }) => scope === 'account' && (toldBy === teller || (teller === undefined && typeof toldBy === 'function')))
  await Promise.all(told.map((definition) => refreshWhere(definition, { queryKey: [definition.name, owner], predicate: due(definition) })))
  const failed = told.flatMap(({ name }) => queryClient.getQueryCache().findAll({ queryKey: [name, owner], type: 'active', predicate: (query) => query.state.status === 'error' }))[0]
  if (failed) throw failed.state.error
}

// Whether a read may go out is the link's word, and nobody else's: the browser's own `online` is late or never comes when
// the machine does not say it, while one answered request has proved the link. In doubt a read goes: its answer settles it.
onlineManager.setEventListener((setOnline) => {
  setOnline(link.state() !== 'down')
  return link.onChange(() => { if (link.state() === 'down') setOnline(false) })
})
/** Whether a read may go out now, by the same word the replica's reads follow (the link's, above). */
export function useReadsMayGo(): boolean {
  return useSyncExternalStore(onlineManager.subscribe.bind(onlineManager), () => onlineManager.isOnline())
}
link.onReadAgain(() => {
  // Those that waited for the link go now: that is their read.
  const waited = new Set(queryClient.getQueryCache().findAll({ fetchStatus: 'paused' }))
  onlineManager.setOnline(true)
  // One already out was asked for while it was down, and is this return's read: unless it goes with the old connection.
  for (const query of queryClient.getQueryCache().findAll({ fetchStatus: 'fetching', predicate: readSinceBreak })) {
    if (query.options.networkMode !== 'always') void markReadAgain(query, true)
  }
  readToldAgain(undefined, (query) => !waited.has(query) && !readSinceBreak(query)).catch(() => undefined) // each reading says its own failure
})
queryClient.mount()

/**
 * @@@asked-for - what goes by itself waits for a link that is down. What a person asks for (a page opened, a retry, a pull)
 * is sent once all the same: without a socket nothing else would ever find the backend answering again. Answered, the
 * link is back; not answered, it waits with the others.
 */
function asked<O extends QueryOptions>(options: O): O {
  if (link.state() !== 'down' || options.networkMode !== 'online') return options
  const again = options.retry as (failures: number, error: Error) => boolean
  const delay = (options.retryDelay ?? ((failures: number) => Math.min(1_000 * 2 ** failures, 30_000))) as (failures: number, error: Error) => number
  return { ...options, networkMode: 'offlineFirst',
    retry: (failures: number, error: Error) => link.state() === 'down' || again(failures, error),
    retryDelay: (failures: number, error: Error) => link.state() === 'down' ? 0 : delay(failures, error) }
}
function ask(query: Query | undefined): void {
  if (!query || link.state() !== 'down' || query.state.fetchStatus !== 'paused') return
  void query.cancel({ silent: true }) // whoever waits for it gets the new one's answer
  query.fetch(asked(query.options)).catch(() => undefined)
}

/** At which break of the link each entry's last read began: one sent since the last is not read again for the return it proved. */
const begun = new WeakMap<Query, number>()
const readSinceBreak = (query: Query): boolean => begun.get(query) === link.breaks() && (query.state.fetchStatus !== 'idle' || query.state.status === 'success')

/**
 * The failure of a read that has no value, kept while it is read again: react-query empties `error` when the next read
 * starts, turning it back into unknown — a surface remounting on unknown would loop. An answer (or a reset) clears it.
 */
const lastFailure = new Map<string, Error>()

/**
 * First reads a refresh came during: read once more when their attempt answers; `done` settles when
 * that read does (what the refreshes await). Refreshes in one moment share it.
 */
const readAgainAfter = new Map<string, { done: Promise<void>; settle: () => void; unlessRead?: boolean }>()

/** `unlessRead`: only if that attempt fails. */
function markReadAgain(query: Query, unlessRead = false): Promise<void> {
  let marked = readAgainAfter.get(query.queryHash)
  if (!marked) {
    let settle!: () => void
    marked = { done: new Promise<void>((resolve) => { settle = resolve }), settle, unlessRead }
    readAgainAfter.set(query.queryHash, marked)
  } else if (!unlessRead) marked.unlessRead = false
  return marked.done
}

function followReadAgain(query: Query, action: string): void {
  const marked = readAgainAfter.get(query.queryHash)
  if (!marked || (action !== 'success' && action !== 'error' && action !== 'failed')) return
  readAgainAfter.delete(query.queryHash)
  if (action === 'success' && marked.unlessRead) { marked.settle(); return }
  // An attempt that failed and waits to be retried is not waited for: the read the refresh announced runs now.
  if (action === 'failed') void query.cancel({ silent: true })
  void Promise.resolve().then(() => queryClient.refetchQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false }))
    .catch(() => undefined).then(marked.settle)
}

type CacheActionType = Extract<QueryCacheNotifyEvent, { type: 'updated' }>['action']['type']
type ReplicaCacheEvent = { query: Query } & (
  | { type: 'updated'; action: { type: 'error'; error: Error } | { type: Exclude<CacheActionType, 'error'> } }
  | { type: Exclude<QueryCacheNotifyEvent['type'], 'updated'> }
)

queryClient.getQueryCache().subscribe((event: ReplicaCacheEvent) => {
  if (event.type === 'updated' && event.action.type === 'error' && event.query.state.data === undefined) lastFailure.set(event.query.queryHash, event.action.error)
  if ((event.type === 'updated' && event.action.type === 'success') || event.type === 'removed') lastFailure.delete(event.query.queryHash)
  if (event.type === 'updated' && (event.action.type === 'fetch' || event.action.type === 'continue')) begun.set(event.query, link.breaks())
  // Somebody begins to look at it; its own read is begun right after.
  if (event.type === 'observerAdded' && event.query.getObserversCount() === 1) queueMicrotask(() => ask(event.query))
  if (event.type === 'updated') followReadAgain(event.query, event.action.type)
  followStall(event)
  if (event.type === 'removed') { readAgainAfter.get(event.query.queryHash)?.settle(); readAgainAfter.delete(event.query.queryHash) }
  const name = String(event.query.queryKey[0])
  if (event.type === 'added' && definitions.has(name) && event.query.options.queryFn !== readFromKey) {
    throw new Error(`Replica query ${JSON.stringify(event.query.queryKey)} brings its own queryFn`)
  }
  if (event.type === 'added') seedFromLocal(event.query.queryKey)
  const persist = definitions.get(name)?.persist
  if (event.type === 'updated' && event.action.type === 'success' && persist && !restoring) {
    writeSnapshotEntry(event.query.queryKey, event.query.state.data, event.query.state.dataUpdatedAt, persist)
  }
  if (event.type === 'observerAdded' || event.type === 'observerRemoved') followWatch(event.query, event.type === 'observerAdded' ? 1 : -1)
})

/**
 * @@@first-read-stall - no read has a deadline of its own (an IPC port that never comes, a reply that never arrives), and a
 * refresh only marks a first read on its way (read again when it answers: never). So a first read running longer than this
 * is said: its reading stays `unknown` with a `stalled` retry, the entry's `reset`. One number for every model. Not timed:
 * a read paused for the link (the connection says why), an entry not read (`read: false`), a re-read over a value.
 */
export const FIRST_READ_STALL_MS = 15_000

/** Entries whose first read stalled, by query hash, and the timers of first reads on their way. */
const stalls = new Map<string, Retry>()
const stallTimers = new Map<string, ReturnType<typeof setTimeout>>()
const stallListeners = new Set<() => void>()
let stallVersion = 0
const subscribeStalls = (listener: () => void) => { stallListeners.add(listener); return () => { stallListeners.delete(listener) } }
const stallSnapshot = () => stallVersion

const firstReadRunning = (query: Query) => query.state.data === undefined && query.state.fetchStatus === 'fetching'

function setStalled(hash: string, retry: Retry | null): void {
  if (retry ? stalls.get(hash) === retry : !stalls.has(hash)) return
  if (retry) stalls.set(hash, retry); else stalls.delete(hash)
  stallVersion += 1
  for (const listener of stallListeners) listener()
}

function followStall(event: ReplicaCacheEvent): void {
  const { query } = event
  if (!definitions.has(String(query.queryKey[0]))) return
  // The time belongs to the entry's read, ❌ to a reader: another reader appearing or going, or one changing its options,
  // leaves the running read and its stall alone. Only the read's own transitions and the entry leaving count.
  if (event.type !== 'updated' && event.type !== 'removed') return
  const hash = query.queryHash
  const timer = stallTimers.get(hash)
  if (event.type === 'updated' && (event.action.type === 'fetch' || event.action.type === 'continue') && firstReadRunning(query)) {
    // A new attempt (a reset's read, a retry, the link back) starts its own time.
    if (timer) clearTimeout(timer)
    setStalled(hash, null)
    stallTimers.set(hash, setTimeout(() => {
      stallTimers.delete(hash)
      if (firstReadRunning(query) && queryClient.getQueryCache().get(hash) === query) setStalled(hash, stalledResetOf(query))
    }, FIRST_READ_STALL_MS))
    return
  }
  if (event.type === 'updated' && firstReadRunning(query)) return
  if (timer) { clearTimeout(timer); stallTimers.delete(hash) }
  setStalled(hash, null)
}

/** The feeds of `watch` models now running: one per model, owner and group, with how many surfaces hold it. */
const watches = new Map<string, { users: number; stop: () => void }>()

/** The feed each shown entry opened, released under the same group (a group can move, e.g. a project to another machine). */
const feedsOf = new WeakMap<Query, string[]>()

function followWatch(query: Query, delta: 1 | -1): void {
  const [name, owner, ...args] = query.queryKey as [string, string, ...unknown[]]
  if (!definitions.get(name)?.watch) return
  if (delta > 0) {
    const id = holdFeed(name, owner, args)
    feedsOf.set(query, [...(feedsOf.get(query) ?? []), id])
  } else {
    const id = feedsOf.get(query)?.pop()
    if (id) releaseFeed(id)
  }
}

function feedId(name: string, owner: string, args: unknown[]): string {
  const group = definitions.get(name)!.watch!.group
  return hashKey([name, owner, group ? group(...args) : null])
}

/** Start (or join) the feed of this entry's group; a group starting reads again what it already holds. */
function holdFeed(name: string, owner: string, args: unknown[]): string {
  const definition = definitions.get(name)!
  const id = feedId(name, owner, args)
  const running = watches.get(id)
  if (running) { running.users += 1; return id }
  // A feed that cannot start (that machine has no connection now) is said and left out: the entry is still read, and a
  // reconnect reads it again (❌ one unreachable machine breaking every surface that shows its entries).
  let stop: () => void
  try { stop = definition.watch!.start(owner, ...args) } catch (error) {
    replicaLog.warn({ model: name, error }, `${name}: its change feed could not start`)
    stop = () => undefined
  }
  watches.set(id, { users: 1, stop })
  const held = queryClient.getQueryCache().findAll({ queryKey: [name, owner] })
    .filter((entry) => entry.state.data !== undefined && feedId(name, owner, entry.queryKey.slice(2)) === id)
  // As `refresh`: a read already on its way began before the feed listened, so it is replaced (unless the model shares reads).
  for (const entry of held) void queryClient.invalidateQueries({ queryKey: entry.queryKey, exact: true }, { cancelRefetch: !definition.refreshJoinsRead })
  return id
}

function releaseFeed(id: string): void {
  const running = watches.get(id)
  if (!running || --running.users > 0) return
  watches.delete(id)
  running.stop()
}

/** Put a value under a key, living as long as its model keeps it (❌ react-query's five minutes for an unwatched entry). */
function putValue(key: QueryKey, value: unknown): void {
  const patch = typeof value === 'function'
  const next = patch ? (value as (old: unknown) => unknown)(queryClient.getQueryData(key)) : value
  if (next === undefined) return
  // A patch of a value still to be read again (restored, seeded) is still to be read again: only a whole answer is current.
  const pending = patch && !!queryClient.getQueryState(key)?.isInvalidated
  const hash = hashKey(key)
  writes.set(hash, (writes.get(hash) ?? 0) + 1)
  putEntry(key, next)
  if (pending) void queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' })
}

let restoring = false

/** An entry restored from the snapshot: shown at once, marked to be read again whatever `fresh` says (I5). */
function restoreEntry(key: QueryKey, value: unknown, at: number): void {
  restoring = true
  try {
    putEntry(key, value, at)
  } finally {
    restoring = false
  }
  void queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' })
}

/** How long this entry stays in memory once nobody shows it (the model's `keep`). */
function keepOf(key: QueryKey): number {
  const keep = definitions.get(String(key[0]))?.keep
  return typeof keep === 'function' ? keep(...key.slice(2)) : keep ?? Infinity
}

function putEntry(key: QueryKey, value: unknown, updatedAt?: number): void {
  queryClient.getQueryCache().build(queryClient, { queryKey: key, gcTime: keepOf(key) })
  queryClient.setQueryData(key, value, updatedAt === undefined ? undefined : { updatedAt })
}

function seedFromLocal(key: QueryKey): void {
  const [name, owner, ...args] = key as [string, string, ...unknown[]]
  const local = definitions.get(name)?.local
  if (!local || queryClient.getQueryData(key) !== undefined) return
  // Marked to be read again whatever `fresh` says (I5).
  const put = (value: unknown) => {
    if (value === undefined || queryClient.getQueryData(key) !== undefined) return
    putEntry(key, value, 0)
    void queryClient.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false })
  }
  const fail = (error: unknown) => { replicaLog.error({ model: name, error }, `${name}: the local copy could not be read`) }
  let answer: unknown
  try { answer = local(owner, ...args) } catch (error) { fail(error); return }
  if (answer instanceof Promise) answer.then(put, fail)
  else put(answer)
}

// ── account lifecycle ────────────────────────────────────────────────────────────────────────────────────────────

const SNAPSHOT_PREFIX = 'gugu.readModel.v1:'
const SNAPSHOT_MAX_AGE_MS = 30 * 24 * 3600_000

const replicaLog = rendererLogger('replica')

function refuseSnapshotWrite(name: string, reason: string): void {
  recordSnapshotRefusal()
  replicaLog.error({ model: name, reason }, `${name}: not kept across restarts — ${reason}`)
}
const LAST_ACCOUNT_KEY = 'gugu.readModel.v1.account'
const DEVICE = 'device'

const accountListeners = new Set<() => void>()
type AccountState = { id: string | null; live: boolean }
/** The account remembered before this renderer received a sign-in event. */
export const startupAccountId = readLastAccount()
let account: AccountState = { id: startupAccountId, live: false }

function readLastAccount(): string | null {
  try { return localStorage.getItem(LAST_ACCOUNT_KEY) } catch { return null }
}

const switchListeners = new Set<(id: string | null) => void>()

/**
 * Hear the account change (another person signed in, or a real sign-out), as the replica judges it: the one rule for what
 * belongs to an account (`createSelectStore(…, { scope: 'account' })`, an execution bound to the person who started it).
 * ❌ A second copy of "is this really another person".
 */
export function onAccountChange(listener: (id: string | null) => void): () => void {
  switchListeners.add(listener)
  return () => { switchListeners.delete(listener) }
}

function setAccount(next: AccountState): void {
  if (next.id === account.id && next.live === account.live) return
  const switched = next.id !== account.id
  account = next
  try {
    if (next.id) localStorage.setItem(LAST_ACCOUNT_KEY, next.id)
    else localStorage.removeItem(LAST_ACCOUNT_KEY)
  } catch { /* the pointer only speeds up the next start */ }
  accountListeners.forEach((listener) => listener())
  if (switched) switchListeners.forEach((listener) => listener(next.id))
}

/** Drop everything this account read: memory and snapshot. */
function forgetAccount(id: string): void {
  queryClient.removeQueries({ predicate: (query) => definitions.has(String(query.queryKey[0])) && query.queryKey[1] === id })
  try { localStorage.removeItem(SNAPSHOT_PREFIX + id) } catch { /* nothing stored */ }
}

/** The account follows the published session: only a real sign-out or another person clears; a merely absent session holds. */
let identityGeneration: string | null = null
export function followRendererSession(event: string, userId: string | null, generation?: string): void {
  if (userId) {
    if (account.id && (account.id !== userId || (generation !== undefined && identityGeneration !== null && identityGeneration !== generation))) forgetAccount(account.id)
    identityGeneration = generation ?? identityGeneration
    // The account moves first, then its kept entries are restored: `subscribe` followers hear them as this account's.
    const arriving = account.id !== userId
    setAccount({ id: userId, live: true })
    if (arriving) hydrateSnapshot(userId)
    return
  }
  if (event === 'SIGNED_OUT') {
    identityGeneration = null
    if (account.id) forgetAccount(account.id)
    setAccount({ id: null, live: false })
    return
  }
  setAccount({ id: account.id, live: false })
}

const readIdentityGeneration = (user: { app_metadata?: Record<string, unknown> }) => String(user.app_metadata?.gugu_identity_generation ?? 0)
observeRendererSession(({ event, session }) => followRendererSession(event, session?.user.id ?? null,
  session ? readIdentityGeneration(session.user) : undefined))

function subscribeAccount(listener: () => void): () => void {
  accountListeners.add(listener)
  return () => { accountListeners.delete(listener) }
}
const accountSnapshot = () => account

// ── snapshot across restarts ─────────────────────────────────────────────────────────────────────────────────────

type SnapshotEntry = { key: QueryKey; value: unknown; at: number }
type Snapshot = Partial<Record<string, SnapshotEntry | null>>
type Limits = NonNullable<Definition<unknown[], unknown>['persist']>

function dropKept(key: QueryKey): void {
  const owner = String(key[1])
  const snapshot = readSnapshot(owner)
  const hash = hashKey(key)
  if (!snapshot[hash]) return
  delete snapshot[hash]
  writeSnapshot(owner, snapshot, String(key[0]))
}

/** Store an owner's snapshot block; a refusal is said for the model that asked (❌ swallowed). */
function writeSnapshot(owner: string, snapshot: Snapshot, name: string): void {
  try {
    localStorage.setItem(SNAPSHOT_PREFIX + owner, JSON.stringify(snapshot))
  } catch (error) {
    refuseSnapshotWrite(name, `storage refused the ${owner === DEVICE ? 'device' : 'account'} block (${String(error)})`)
  }
}

function readSnapshot(owner: string): Snapshot {
  try {
    const raw = localStorage.getItem(SNAPSHOT_PREFIX + owner)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed as Snapshot : {}
  } catch {
    return {}
  }
}

function writeSnapshotEntry(key: QueryKey, value: unknown, at: number, limits: Limits): void {
  const owner = String(key[1])
  if (owner !== DEVICE && owner !== account.id) return
  const name = String(key[0])
  const snapshot = readSnapshot(owner)
  // Entries age out even before their lazy model registers.
  for (const [hash, entry] of Object.entries(snapshot)) {
    if (!entry || !(entry.at > Date.now() - SNAPSHOT_MAX_AGE_MS)) delete snapshot[hash]
  }
  let entry: SnapshotEntry
  try {
    entry = { key, value: limits.kept ? limits.kept(value) : value, at }
  } catch (error) {
    // Said like any refusal (❌ thrown into the cache's listener, where it would break the read that just succeeded).
    delete snapshot[hashKey(key)]
    refuseSnapshotWrite(name, `its kept part could not be made (${String(error)})`)
    writeSnapshot(owner, snapshot, name)
    return
  }
  const bytes = JSON.stringify(entry).length
  if (bytes > limits.maxBytes) {
    // Over its declared size: the older copy is not kept either, so the next start reads it as unknown.
    delete snapshot[hashKey(key)]
    refuseSnapshotWrite(name, `entry is ${bytes} B, its limit ${limits.maxBytes} B`)
  } else {
    snapshot[hashKey(key)] = entry
    const own = Object.entries(snapshot).flatMap(([hash, kept]) => kept?.key[0] === name ? [[hash, kept.at] as const] : [])
      .sort(([, x], [, y]) => y - x)
    for (const [hash] of own.slice(limits.maxEntries)) delete snapshot[hash]
  }
  writeSnapshot(owner, snapshot, name)
}

/** What a model as defined now admits of its kept entries (an older build's snapshot goes no further): none without `persist`, each within `maxBytes`, the newest `maxEntries`. */
function admitted(definition: Definition<unknown[], unknown>, entries: SnapshotEntry[]): SnapshotEntry[] {
  if (!definition.persist) return []
  const { maxBytes, maxEntries } = definition.persist
  return entries.filter((entry) => JSON.stringify(entry).length <= maxBytes).sort((x, y) => y.at - x.at).slice(0, maxEntries)
}

function ownEntries(snapshot: Snapshot, owner: string): Map<string, SnapshotEntry[]> {
  const byName = new Map<string, SnapshotEntry[]>()
  for (const entry of Object.values(snapshot)) {
    if (!Array.isArray(entry?.key) || entry.key[1] !== owner) continue
    const name = String(entry.key[0])
    byName.set(name, [...(byName.get(name) ?? []), entry])
  }
  return byName
}

/** Seed the cache with the last run's values, dated when read; a model not registered yet is judged when it registers. */
function hydrateSnapshot(owner: string): void {
  const snapshot = readSnapshot(owner)
  const dropped: SnapshotEntry[] = []
  for (const [name, entries] of ownEntries(snapshot, owner)) {
    const definition = definitions.get(name)
    const keep = definition ? admitted(definition, entries) : entries
    dropped.push(...entries.filter((entry) => !keep.includes(entry)))
    for (const entry of keep) {
      if (queryClient.getQueryData(entry.key) === undefined) restoreEntry(entry.key, entry.value, entry.at)
    }
  }
  dropFromSnapshot(owner, snapshot, dropped)
}

/** A model registering for the first time: its kept entries it does not admit leave the cache and the snapshot. */
function pruneSnapshot(definition: Definition<unknown[], unknown>): void {
  for (const owner of definition.scope === DEVICE ? [DEVICE] : account.id ? [account.id] : []) {
    const snapshot = readSnapshot(owner)
    const entries = ownEntries(snapshot, owner).get(definition.name) ?? []
    const keep = admitted(definition, entries)
    const dropped = entries.filter((entry) => !keep.includes(entry))
    // Seeded from the snapshot: nothing of this model was read before it was defined.
    for (const entry of dropped) queryClient.removeQueries({ queryKey: entry.key, exact: true })
    dropFromSnapshot(owner, snapshot, dropped)
  }
}

function dropFromSnapshot(owner: string, snapshot: Snapshot, dropped: SnapshotEntry[]): void {
  if (dropped.length === 0) return
  for (const entry of dropped) delete snapshot[hashKey(entry.key)]
  writeSnapshot(owner, snapshot, String(dropped[0]!.key[0]))
}

hydrateSnapshot(DEVICE)
if (account.id) hydrateSnapshot(account.id)

// ── models ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type Replica<A extends unknown[], V> = {
  readonly name: string
  /** The key for these arguments, or null while there is no account to read for. */
  key(...args: A): QueryKey | null
  /** What a surface opening now would show, synchronously. */
  peek(...args: A): Reading<V>
  /**
   * Only the value held now for these arguments (undefined when none), without judging its staleness or building a
   * reading: for a hot read that keeps its own result and checks it against this value on every read.
   */
  peekValue(...args: A): V | undefined
  /** Read now unless fresh; never throws (the error lands in the reading). */
  prefetch(...args: A): Promise<void>
  /** Read now unless fresh, and return the value. */
  fetch(...args: A): Promise<V>
  /** Put a value a write returned (synchronously, for the account signed in now). */
  set(args: A, value: V | ((old: V | undefined) => V | undefined)): void
  /** The entry for these arguments, bound to the account signed in now: for a value that arrives after an await. */
  at(...args: A): { set(value: V | ((old: V | undefined) => V | undefined)): void }
  /** Mark stale and read again where shown; without arguments, every entry of this model. */
  refresh(...args: Partial<A>): Promise<void>
  /** Read again now, shown or not (`refresh` only marks an entry nobody shows), and return the new value: never the answer of a read begun before this call. */
  reread(...args: A): Promise<V>
  /** Hear when an entry changes, for code outside React (React: `useReplica`). Arguments left out match any; only the current account's entries. */
  subscribe(args: Partial<A>, listener: (entry: Entry<A, V>) => void): () => void
  /** The entries of this model now held for the account signed in (arguments left out match any): a one-moment look. */
  entries(...args: Partial<A>): Entry<A, V>[]
  /** Whether a read of this entry is on its way now (a one-moment decision, e.g. whether a change predates it). */
  isFetching(...args: A): boolean
  /** Whether a surface that reads this entry shows it now (a read that fails for nobody needs no more work to say why). */
  isShown(...args: A): boolean
  /** Drop what is shown for these arguments (unknown again) and read again where it is shown; never throws. */
  reset(...args: A): Promise<void>
  /** Observe this entry as a surface would (read, kept current by refresh, its `watch` feed running), for a reader that peeks without showing. Returns the release. */
  hold(...args: A): () => void
  /** @internal */ options(key: QueryKey): object
}

export type Entry<A extends unknown[], V> = { args: A; reading: Reading<V>; fetching: boolean }

/** An argument left out matches any value in its place (❌ dropped, which would shift the ones after it left). */
const argsMatch = (queryKey: QueryKey, args: readonly unknown[]) =>
  args.every((arg, index) => arg === undefined || hashKey([queryKey[index + 2]]) === hashKey([arg]))

/** The entries of a model for an owner whose arguments match. */
const matching = (definition: Definition<unknown[], unknown>, owner: string, args: readonly unknown[]) =>
  ({ queryKey: [definition.name, owner], predicate: (query: { queryKey: QueryKey }) => argsMatch(query.queryKey, args) })

/** Mark stale and read again where shown. */
async function refreshWhere(definition: Definition<unknown[], unknown>, filters: { queryKey: QueryKey; exact?: boolean; predicate?: (query: Query) => boolean }): Promise<void> {
  // A first read on its way is not restarted: marked, and read once more when its attempt answers (`readAgainAfter`);
  // refreshes in one moment are that one read. A later read is cancelled and read again.
  const firstReads = queryClient.getQueryCache().findAll(filters)
    .filter((query) => query.state.fetchStatus !== 'idle' && query.state.data === undefined)
  // One waiting out a retry, or for the link, has no attempt on its way: read now (its awaiters get the new read's answer).
  const backingOff = definition.refreshJoinsRead ? [] : firstReads.filter((query) => query.state.fetchFailureCount > 0 || query.state.fetchStatus === 'paused')
  const marked = firstReads.filter((query) => !backingOff.includes(query)).map((query) => markReadAgain(query))
  const restarted = backingOff.map((query) => {
    void query.cancel({ silent: true })
    return query.fetch().catch(() => undefined)
  })
  await queryClient.invalidateQueries(filters, { cancelRefetch: !definition.refreshJoinsRead })
  await Promise.all([...restarted, ...marked])
}

/** The same, asked for by a person or by what one did (@@@asked-for). */
function refreshAsked(...[definition, filters]: Parameters<typeof refreshWhere>): Promise<void> {
  const done = refreshWhere(definition, filters)
  for (const query of queryClient.getQueryCache().findAll({ ...filters, type: 'active' })) ask(query)
  return done
}

/** One function per entry: a reading's `retry` keeps its identity across renders (a memoised child is not redrawn for it). */
const retries = new Map<string, Retry>()
function retryOfKey(key: QueryKey): Retry {
  const hash = hashKey(key)
  let retry = retries.get(hash)
  if (!retry) {
    retry = () => refreshAsked(definitions.get(String(key[0]))!, { queryKey: key, exact: true })
    retries.set(hash, retry)
  }
  return retry
}

/**
 * A stalled read's retry, bound to that query: kept by whoever drew it, it does nothing once the entry left the cache
 * (removed, rebuilt) or the account it was read for is no longer signed in, ❌ an `onReset` for an entry that is gone.
 */
function stalledResetOf(query: Query): Retry {
  const definition = definitions.get(String(query.queryKey[0]))!
  return async () => {
    if (queryClient.getQueryCache().get(query.queryHash) !== query || query.queryKey[1] !== ownerOf(definition.scope)) return
    await resetKey(query.queryKey)
  }
}

async function resetKey(key: QueryKey): Promise<void> {
  definitions.get(String(key[0]))?.onReset?.(...key.slice(2))
  // The kept copy goes too: a reset whose read never lands must not come back at the next start.
  dropKept(key)
  lastFailure.delete(hashKey(key))
  // Cancels a read on its way (its answer is not written) and reads again where the entry is shown.
  await queryClient.resetQueries({ queryKey: key, exact: true }).catch(() => undefined)
}

/**
 * Read again every model of a group (`tags`), for the owner each is scoped to; arguments as `refresh` (left out = any).
 * The one fan-out: ❌ a function per feature that lists the models to refresh.
 */
export async function refreshTag(tag: string, ...args: unknown[]): Promise<void> {
  // Each through its own `refresh` (one path: what a model's refresh does, a tag does).
  await Promise.all([...models.values()].filter((model) => definitions.get(model.name)?.tags?.includes(tag)).map((model) => model.refresh(...args)))
}

/** The models defined, by name (the latest definition of a name serves, as `definitions`). */
const models = new Map<string, Replica<unknown[], unknown>>()

/** `refreshTag` each time `subscribe` fires (an event, a push); returns its stop. For a `watch.start` or a module's wiring. */
export function refreshTagOn(tag: string, subscribe: (fire: () => void) => () => void, ...args: unknown[]): () => void {
  return subscribe(() => { void refreshTag(tag, ...args) })
}

function ownerOf(scope: Scope): string | null {
  return scope === DEVICE ? DEVICE : account.id
}

export function replica<A extends unknown[], V>(definition: Definition<A, V>): Replica<A, V> {
  // A module evaluated again (hot reload, a test's module reset) defines its model again: the latest reader serves.
  const first = !definitions.has(definition.name)
  definitions.set(definition.name, definition as Definition<unknown[], unknown>)
  if (first) pruneSnapshot(definition as Definition<unknown[], unknown>)
  // Writes reuse equal values; reads can also merge. Freeze development values so readers safely compare identities.
  const written = (shown: unknown, next: unknown) => freezeInDev(replaceEqualDeep(shown, next))
  const read = definition.merge
    ? (shown: unknown, next: unknown) => freezeInDev(shown === undefined ? next : definition.merge!(shown as V, next as V))
    : written
  // A per-entry keep has no model-wide default: every entry is built with its own (react-query keeps the longest it was given).
  queryClient.setQueryDefaults([definition.name], {
    ...(typeof definition.keep === 'function' ? {} : { gcTime: definition.keep ?? Infinity }),
    structuralSharing: written,
  })
  const options = (key: QueryKey) => ({
    queryKey: key,
    staleTime: definition.fresh ?? 0,
    gcTime: keepOf(key),
    retry: mayTryAgain(definition, key),
    ...(definition.retryDelay ? { retryDelay: definition.retryDelay } : {}),
    ...(definition.refreshEvery ? { refetchInterval: refetchIntervalOf(definition.refreshEvery, key) } : {}),
    networkMode: networkModeOf(definition, key),
    structuralSharing: read,
  })
  const key = (...args: A): QueryKey | null => {
    const owner = ownerOf(definition.scope)
    return owner ? [definition.name, owner, ...args] : null
  }
  const matches = (queryKey: QueryKey, args: Partial<A>) => {
    const owner = ownerOf(definition.scope)
    return queryKey[0] === definition.name && !!owner && queryKey[1] === owner && argsMatch(queryKey, args)
  }
  const entryOf = (query: Query): Entry<A, V> => ({
    args: query.queryKey.slice(2) as A,
    reading: readingOfState(query.state, query.isStaleByTime(definition.fresh ?? 0), query.queryKey) as Reading<V>,
    fetching: query.state.fetchStatus === 'fetching',
  })
  const requireKey = (args: A): QueryKey => {
    const k = key(...args)
    if (!k) throw new Error(`${definition.name}: no signed-in account to read for`)
    return k
  }
  const model: Replica<A, V> = {
    name: definition.name,
    key,
    options,
    peek: (...args) => {
      const k = key(...args)
      // Judged by `fresh`, not by react-query's observers: a value nobody shows is not fresh because nobody watches it.
      return k ? readingOfState(queryClient.getQueryState(k), queryClient.getQueryCache().find({ queryKey: k, exact: true })?.isStaleByTime(definition.fresh ?? 0) ?? true, k) : UNKNOWN
    },
    peekValue: (...args) => {
      const k = key(...args)
      return k ? queryClient.getQueryCache().get(hashKey(k))?.state.data as V | undefined : undefined
    },
    prefetch: (...args) => {
      const k = key(...args)
      return k ? queryClient.prefetchQuery(options(k)) : Promise.resolve()
    },
    // Async throughout: no signed-in account is a rejected read (a caller's `.catch` hears it), ❌ a throw before the promise.
    fetch: async (...args) => {
      const k = requireKey(args), entry = () => queryClient.getQueryCache().get(hashKey(k))
      ask(entry())
      for (;;) {
        try { return await queryClient.fetchQuery(asked(options(k))) as V } catch (error) {
          // Begun anew meanwhile (a refresh, somebody who looks at it): its answer is this one's.
          if (!(error instanceof CancelledError) || !error.silent || (entry()?.state.fetchStatus ?? 'idle') === 'idle') throw error
        }
      }
    },
    set: (args, value) => { putValue(requireKey(args), value) },
    at: (...args) => {
      // Bound now: a write that answers after the account changed lands in the account that asked, ❌ in the next one.
      const k = requireKey(args)
      return { set: (value) => { if (k[1] === ownerOf(definition.scope)) putValue(k, value) } }
    },
    subscribe: (args, listener) => queryClient.getQueryCache().subscribe((event: ReplicaCacheEvent) => {
      if (event.type !== 'updated' && event.type !== 'removed') return
      if (!matches(event.query.queryKey, args)) return
      listener(event.type === 'removed'
        ? { args: event.query.queryKey.slice(2) as A, reading: UNKNOWN, fetching: false }
        : entryOf(event.query))
    }),
    entries: (...args) => queryClient.getQueryCache().findAll({ queryKey: [definition.name] })
      .filter((query) => matches(query.queryKey, args)).map(entryOf),
    isFetching: (...args) => {
      const k = key(...args)
      return !!k && queryClient.getQueryState(k)?.fetchStatus === 'fetching'
    },
    isShown: (...args) => {
      const k = key(...args)
      return !!k && (queryClient.getQueryCache().find({ queryKey: k, exact: true })?.isActive() ?? false)
    },
    // Hold with an observer so both feed updates and refresh reads reach the held entry.
    hold: (...args) => {
      const k = key(...args)
      if (!k) return () => undefined
      const stop = new QueryObserver(queryClient, options(k)).subscribe(() => undefined)
      let held = true
      return () => { if (held) { held = false; stop() } }
    },
    reset: async (...args) => {
      const k = key(...args)
      if (k) await resetKey(k)
    },
    refresh: async (...args) => {
      const owner = ownerOf(definition.scope)
      if (owner) await refreshAsked(definition as Definition<unknown[], unknown>, matching(definition as Definition<unknown[], unknown>, owner, args))
    },
    reread: async (...args) => {
      const k = requireKey(args)
      if (model.isShown(...args)) {
        await model.refresh(...args)
        const state = queryClient.getQueryState(k)
        // Use the refresh result even at fresh:0, where it is already stale; reading again doubles the request.
        if (state?.data !== undefined && !state.isInvalidated) return state.data as V
      }
      // @@@write-over-read Start afresh; an earlier read cannot overwrite this result, and the latest reread wins.
      const hash = hashKey(k)
      const mine = (rereads.get(hash) ?? 0) + 1
      rereads.set(hash, mine)
      const latest = () => rereads.get(hash) === mine && k[1] === ownerOf(definition.scope)
      let value: V
      try {
        value = await readFromKey({ queryKey: k } as QueryFunctionContext) as V
      } catch (error) {
        // The failure is the reading's (a surface shown later says it), ❌ the earlier answer left standing as now.
        if (latest()) {
          const query = queryClient.getQueryCache().build(queryClient, { queryKey: k, gcTime: keepOf(k) })
          query.setState({ ...query.state, status: 'error', error: error as Error, errorUpdatedAt: Date.now() })
        }
        throw error
      }
      if (latest()) {
        const shown = queryClient.getQueryData(k) as V | undefined
        putValue(k, shown !== undefined && definition.merge ? definition.merge(shown, value) : value)
      }
      return value
    },
  }
  models.set(definition.name, model as unknown as Replica<unknown[], unknown>)
  return model
}

/** react-query asks the interval and the retry of the query; a definition asks them of the value shown, the failure and its arguments. */
function refetchIntervalOf<A extends unknown[], V>(every: number | ((value: V | undefined, error: Error | null, ...args: A) => number | false), key: QueryKey) {
  return typeof every === 'number' ? every
    : (query: { state: { data: unknown; error: Error | null } }) => every(query.state.data as V | undefined, query.state.error, ...(key.slice(2) as A))
}
const networkModeOf = <A extends unknown[], V>({ networkMode, scope }: Definition<A, V>, key: QueryKey): 'online' | 'always' =>
  typeof networkMode === 'function' ? networkMode(...(key.slice(2) as Later<A>)) : networkMode ?? (scope === DEVICE ? 'always' : 'online')

/** The read that finds the link down is no failure of what it read, where it shows: it waits for the link with the others (@@@asked-for). */
function mayTryAgain<A extends unknown[], V>(definition: Definition<A, V>, key: QueryKey) {
  const { retry = false } = definition
  const policy = typeof retry === 'function' ? (failures: number, error: Error) => retry(failures, error, ...(key.slice(2) as Later<A>)) : retry
  if (networkModeOf(definition, key) === 'always') return policy
  return (failures: number, error: Error) => (link.state() === 'down' && !!queryClient.getQueryCache().get(hashKey(key))?.isActive())
    || (typeof policy === 'function' ? policy(failures, error) : policy === true || failures < Number(policy))
}

function readingOfState(state: { data: unknown; error: Error | null } | undefined, stale: boolean, key: QueryKey, previous = false): Reading<never> {
  if (!state) return UNKNOWN
  // A failed refresh being retried is not said yet: a transient failure recovers silently; it is said once the retries are spent.
  if (state.data !== undefined) return { state: 'value', value: state.data as never, stale, previous, error: state.error, retry: retryOfKey(key) }
  const error = state.error ?? lastFailure.get(hashKey(key))
  if (error) return { state: 'error', error, retry: retryOfKey(key) }
  const stalled = stalls.get(hashKey(key))
  return stalled ? { state: 'unknown', stalled } : UNKNOWN
}

const readingOf = <V>(result: UseQueryResult<V>, key: QueryKey): Reading<V> => readingOfState(result, result.isStale, key, result.isPlaceholderData)

/** No subject: asks nothing, and nothing of the model is asked about it (its functions of the arguments have none to go by). */
const IDLE: { queryKey: QueryKey } = { queryKey: ['read-model:idle'] }

/**
 * The reading for these arguments; `null` = no subject (`unknown`, nothing requested). Account models read only while the session is live.
 * `keepPrevious`: while the new arguments' first read is on its way, show the previous arguments' value, `previous` (a search typed on).
 */
export function useReplica<A extends unknown[], V>(model: Replica<A, V>, args: A | null, options: { read?: boolean; keepPrevious?: boolean } = {}): Reading<V> {
  const current = useSyncExternalStore(subscribeAccount, accountSnapshot)
  useSyncExternalStore(subscribeStalls, stallSnapshot)
  const definition = definitions.get(model.name)!
  const k = args ? model.key(...args) : null
  // `read: false`: show what is there (a snapshot, another reader's value) without asking yet.
  const canRead = !!k && options.read !== false && (definition.scope === DEVICE || current.live)
  const hash = k ? hashKey(k) : null
  // @@@stable-query-options - one options object per entry: react-query compares them shallowly on every render, and a
  // new key array or retry closure each render notifies the whole cache once per redraw of every reader (gugu-dev#2315).
  // Everything in them is a function of the key, the model, or the entry's own state read when called.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key's hash names the entry
  const query = useMemo(() => ({ ...(k ? model.options(k) as { queryKey: QueryKey } : IDLE), enabled: canRead, ...(options.keepPrevious ? { placeholderData: keepPreviousData } : {}) }), [model, hash, canRead, options.keepPrevious])
  const result = useQuery(query, queryClient) as UseQueryResult<V>
  // The same reading while nothing in it changed: a render that memoizes on it (a catalog built from it) is not redone
  // on every redraw of its component.
  const held = useRef<Reading<V>>(UNKNOWN)
  const reading = k ? readingOf(result, k) : UNKNOWN
  if (!sameReading(held.current, reading)) held.current = reading
  return held.current
}

const sameReading = (a: Reading<unknown>, b: Reading<unknown>): boolean => {
  if (a === b) return true
  const fields = Object.keys(a) as (keyof typeof a)[]
  return fields.length === Object.keys(b).length && fields.every((field) => Object.is(a[field], (b as typeof a)[field]))
}

/**
 * The entry for these arguments, bound to the account this render drew: a write that answers after an await lands there,
 * ❌ in the account signed in when it answers. null without a subject or an account.
 */
export function useEntry<A extends unknown[], V>(model: Replica<A, V>, args: A | null): ReturnType<Replica<A, V>['at']> | null {
  useSyncExternalStore(subscribeAccount, accountSnapshot)
  const k = args ? model.key(...args) : null
  const hash = k ? hashKey(k) : null
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key's hash names the entry and its account
  return useMemo(() => (args && k ? model.at(...args) : null), [hash])
}

/** One reading per subject (rows of a list), in the order given. */
export function useReplicas<A extends unknown[], V>(model: Replica<A, V>, argsList: readonly A[]): Reading<V>[] {
  const current = useSyncExternalStore(subscribeAccount, accountSnapshot)
  useSyncExternalStore(subscribeStalls, stallSnapshot)
  const definition = definitions.get(model.name)!
  const canRead = definition.scope === DEVICE || current.live
  const keys = argsList.map((args) => model.key(...args))
  const hashes = keys.map((k) => (k ? hashKey(k) : '')).join('\n')
  // @@@stable-query-options, per row.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the keys' hashes name the entries
  const queries = useMemo(() => keys.map((k) => ({ ...(k ? model.options(k) as { queryKey: QueryKey } : IDLE), enabled: !!k && canRead })), [model, hashes, canRead])
  const results = useQueries({ queries }, queryClient) as UseQueryResult<V>[]
  return results.map((result, index) => (keys[index] ? readingOf(result, keys[index]!) : UNKNOWN))
}

let readsOnce = 0
/**
 * One read that is not kept (a file's bytes for one preview, a one-off check), retried as a model's reads are: ❌ a hand
 * loop with timers. Nothing is cached: the next call reads again. It goes whatever the link says: somebody waits for it now,
 * and what this device keeps needs no network.
 */
export function readOnce<V>(read: () => Promise<V>, options: Pick<Definition<[], V>, 'retry' | 'retryDelay'> = {}): Promise<V> {
  return queryClient.fetchQuery({
    queryKey: ['read-model:once', ++readsOnce],
    queryFn: read,
    gcTime: 0,
    retry: options.retry ?? 0,
    networkMode: 'always',
    ...(options.retryDelay ? { retryDelay: options.retryDelay } : {}),
  })
}

/** The account the replica follows now: the outbox binds its writes to it; an action that awaited asks whether the person who started it is still signed in. */
export function replicaAccount(): AccountState { return account }

/** Whether a read of this model's entry (arguments left out match any) is on its way now: e.g. a check running. */
export function useReplicaFetching<A extends unknown[], V>(model: Replica<A, V>, args: Partial<A> | null): boolean {
  useSyncExternalStore(subscribeAccount, accountSnapshot)
  const owner = model.key(...([] as unknown as A))?.[1] ?? null
  return useIsFetching({
    queryKey: [model.name],
    predicate: (query) => args !== null && owner !== null && query.queryKey[1] === owner && argsMatch(query.queryKey, args),
  }, queryClient) > 0
}
