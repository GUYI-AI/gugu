import type { ImRepositoryTransaction, AccountImRepository } from '../imRepository'
import { imSelectors } from '../imRepository'
import { rendererLogger } from '../log'
import { ACCOUNT_REVISION_CURSOR_KEY } from '../accountRevisionCursor'
import type { AccountRevisionOperation } from '../accountRevisionOperations'

export { ACCOUNT_REVISION_CURSOR_KEY } from '../accountRevisionCursor'
export type { AccountRevisionOperation } from '../accountRevisionOperations'
// sync_since's own cap (`revision page limit must be between 1 and 500`).
export const REVISION_PAGE_SIZE = 500
// R1 — 一页读失败(网络、服务端报错、页序号不连续)后的退避节拍。整读的重试归列表自己的钟,❌ 这里再来一个。
const DRAIN_RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 30000] as const
// @@@catch-up-once — catching up costs the same however long I was away. At a start and each time the app comes back, the
// cursor jumps to the revision the whole list read is as of, and every consumer reads what it keeps from the log again,
// once. From there the log is read one page at a time; a page that does not reach the head (or rows the server no longer
// holds) is dropped, not paged on from: the cursor jumps again.
// What the jump skips is in what is read again, because the server (gugu-supabase, supabase/migrations) promises:
// - no revision at or below the one read turns up later: each is taken under the account's head row lock and committed
//   with its log row (chat.flush_pending_user_revisions, 20261206141500_presence_leaves_account_log.sql);
// - the list's rows and that revision are one snapshot: chat.my_list and what it calls are STABLE
//   (20261209120000_list_row_values.sql).
const runtimeLog = rendererLogger('chat/account-revision-runtime')

export type AccountRevisionPage = {
  operations: AccountRevisionOperation[]
  hasMore: boolean
}

type RawRevisionPage = {
  operations?: unknown
  has_more?: unknown
}

export type AccountRevisionSource = {
  syncSince: (cursor: string, limit: number, signal: AbortSignal) => Promise<AccountRevisionPage>
  /**
   * `onWake` 收到的是广播里**服务端此刻的 head revision**(十进制字符串),
   * 拿不到时为 `null` = head 未知。head 是这条通知的全部信息量,也是它的用途:
   * head ≤ 本地 cursor 的 wake 已被本地涵盖,不得因此发 `sync_since`(realtime-catchup)。
   * 频道重新订上后的补拉不走这里:连接主人说「订上了」,accountStartBeat 唤醒一次。
   */
  subscribeWake: (
    accountId: string,
    onWake: (head?: string | null) => void,
  ) => () => void
  /**
   * The account revision a whole list read is as of (@@@whole-list). `again: false` (a start) takes the one already made
   * or on its way. It answers once a read succeeds: a failed one is the list's clock's to repeat. Rejects only on abort.
   */
  readWhole: (signal: AbortSignal, again: boolean) => Promise<string>
}

/** The server no longer holds the rows after this cursor (sync_since: `revision gap after <n>, first available <m>`). */
export function isRevisionGap(error: unknown): boolean {
  const message = error && typeof error === 'object' && 'message' in error ? error.message : null
  return typeof message === 'string' && /^revision gap after \d+, first available (?:\d+|<NULL>)$/.test(message)
}

export type AccountRevisionScheduling = {
  beforeRequest(signal: AbortSignal): Promise<void>
  beforeApply(signal: AbortSignal): Promise<void>
}

type RevisionHandler = (
  operation: AccountRevisionOperation,
  transaction: ImRepositoryTransaction,
) => void

export type AccountRevisionRuntime = {
  register: (event: string, handler: RevisionHandler) => void
  start: () => void
  stop: () => void
  wake: (head?: string | null) => void
  /** The log's channel stands again: the retry delay starts over, and one page covers what it did not say. */
  resume: () => void
  /** The app came back: jump to a whole read sent now, without waiting for the channel. */
  back: () => void
  whenIdle: () => Promise<void>
}

export function createAccountRevisionRuntime(
  accountId: string,
  repository: AccountImRepository,
  source: AccountRevisionSource,
  pageSize = REVISION_PAGE_SIZE,
  scheduling?: AccountRevisionScheduling,
  /** The cursor jumped over operations nobody was handed. */
  onJump: () => void = () => {},
): AccountRevisionRuntime {
  if (!accountId) throw new Error('account revision runtime requires accountId')
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error('account revision runtime requires a positive page size')

  const handlers = new Map<string, RevisionHandler>()
  const warnedEvents = new Set<string>()
  let started = false
  let active = false
  let generation = 0
  // What the next round of the drain is for: a jump, a page whatever the head is, or a page up to a known head.
  let behind = false
  let headUnknown = false
  let pendingHead: string | null = null
  // The whole read the jump takes, from when it was asked for: a second return while it is on its way is the same one.
  let whole: Promise<string> | null = null
  let jumped = false
  let draining = false
  let unsubscribeWake: (() => void) | null = null
  let drainPromise: Promise<void> = Promise.resolve()
  let abortController: AbortController | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0

  const clearRetryTimer = () => {
    if (!retryTimer) return
    clearTimeout(retryTimer)
    retryTimer = null
  }

  // A wake says new data arrived; it does not retry a failed read. Without this retry, new messages could stay hidden indefinitely.
  const scheduleRetry = (error: unknown) => {
    const delay = DRAIN_RETRY_DELAYS_MS[Math.min(retryAttempt, DRAIN_RETRY_DELAYS_MS.length - 1)]!
    retryAttempt += 1
    runtimeLog.error({ accountId, error, attempt: retryAttempt, retryInMs: delay }, 'account revision drain failed; retrying')
    clearRetryTimer()
    retryTimer = setTimeout(() => {
      retryTimer = null
      run()
    }, delay)
  }

  // null: no cursor yet, the first jump sets it.
  const readCursor = (): string | null => {
    const value = imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)(repository.snapshot())
    if (value === undefined) return null
    const revision = (value as { revision?: unknown }).revision
    if (!isDecimalRevision(revision, true)) throw new Error('account revision cursor is malformed')
    return revision
  }

  const currentRun = (runGeneration: number) => active && generation === runGeneration

  const askWhole = (signal: AbortSignal, again: boolean): Promise<string> => {
    if (!whole) {
      whole = source.readWhole(signal, again)
      whole.catch(() => undefined) // the drain that takes it reports it
    }
    return whole
  }

  const jump = async (cursor: string | null, signal: AbortSignal, runGeneration: number): Promise<void> => {
    const revision = await askWhole(signal, jumped).finally(() => { whole = null })
    if (!currentRun(runGeneration)) return
    if (!isDecimalRevision(revision, true)) throw new Error('whole list revision is malformed')
    behind = false
    jumped = true
    if (cursor !== null && isCovered(revision, cursor)) return
    await repository.transaction((transaction) => transaction.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision }))
    runtimeLog.info({ accountId, from: cursor, revision }, 'account revision cursor moved to the whole list read')
    // The account's first whole read jumps over nothing: each consumer reads its own surfaces when it mounts.
    if (cursor !== null && currentRun(runGeneration)) onJump()
  }

  const applyPage = async (page: AccountRevisionPage, runGeneration: number): Promise<void> => {
    if (page.operations.length === 0) return
    const lastRevision = page.operations[page.operations.length - 1]!.revision
    await repository.transaction((transaction) => {
      if (!currentRun(runGeneration)) return
      for (const operation of page.operations) {
        const handler = handlers.get(operation.event)
        if (handler) handler(operation, transaction)
        else if (!warnedEvents.has(operation.event)) {
          warnedEvents.add(operation.event)
          runtimeLog.warn({ accountId, event: operation.event, revision: operation.revision }, 'skipping unknown account revision event')
        }
      }
      transaction.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: lastRevision })
    })
  }

  const drain = async (signal: AbortSignal, runGeneration: number): Promise<void> => {
    let overflowed = false
    while (currentRun(runGeneration)) {
      const cursor = readCursor()
      if (behind || cursor === null) {
        await jump(cursor, signal, runGeneration)
        continue
      }
      // @@@head-aware-wake A covered broadcast head needs no sync_since round trip (#5394 saw 15 redundant requests).
      if (pendingHead !== null && isCovered(pendingHead, cursor)) pendingHead = null
      if (!headUnknown && pendingHead === null) return
      // Spent when the page is sent: a wake that comes while it is on its way asks for its own.
      headUnknown = false
      pendingHead = null
      if (scheduling) await scheduling.beforeRequest(signal)
      if (!currentRun(runGeneration)) return
      const page = await source.syncSince(cursor, pageSize, signal).catch((error: unknown) => {
        if (isRevisionGap(error)) return null
        throw error
      })
      if (!currentRun(runGeneration)) return
      if (page === null || page.hasMore) {
        // One jump per drain answers this; the page after it falling short again is for the backoff, not a loop of whole reads.
        if (overflowed) throw new Error('account revision page falls short again right after a whole list read')
        overflowed = true
        behind = true
        pendingHead ??= String(BigInt(cursor) + 1n) // the log goes past the cursor: a whole read that does not is no answer
        continue
      }
      validatePage(page, cursor)
      if (scheduling) await scheduling.beforeApply(signal)
      if (!currentRun(runGeneration)) return
      await applyPage(page, runGeneration)
    }
  }

  const run = () => {
    if (!active || draining || retryTimer !== null) return
    draining = true
    const runGeneration = generation
    const running = drain(abortController!.signal, runGeneration)
    drainPromise = running
    void running.then(
      () => {
        draining = false
        retryAttempt = 0
        // A wake can arrive after drain returns and before this callback runs.
        if (active && (behind || headUnknown || pendingHead !== null)) run()
      },
      (error: unknown) => {
        draining = false
        if (!currentRun(runGeneration)) return
        headUnknown = true // the page that failed is still to be read
        scheduleRetry(error)
      },
    )
  }

  // @@@5649 Keep the highest pending head; only pull again when uncovered or unknown.
  // Unconditional catch-up cost two ~400 ms round trips for a single read receipt.
  const scheduleWake = (head: string | null = null) => {
    if (!active) return
    if (head === null) headUnknown = true
    else {
      const cursor = readCursor()
      if (cursor !== null && isCovered(head, cursor)) return
      pendingHead = pendingHead === null ? head : maxRevision(pendingHead, head)
    }
    run()
  }

  const startOver = () => {
    clearRetryTimer()
    retryAttempt = 0
  }

  return {
    register(event, handler) {
      if (!event) throw new Error('account revision handler requires an event')
      if (handlers.has(event)) throw new Error(`duplicate account revision handler: ${event}`)
      handlers.set(event, handler)
    },
    start() {
      if (started) throw new Error(`account revision runtime already started for ${accountId}`)
      started = true
      active = true
      generation += 1
      abortController = new AbortController()
      behind = true
      unsubscribeWake = source.subscribeWake(accountId, scheduleWake)
      // What happened between the whole read and this channel's first word is on one page.
      scheduleWake()
    },
    stop() {
      if (!started) return
      active = false
      generation += 1
      clearRetryTimer()
      abortController?.abort()
      abortController = null
      unsubscribeWake?.()
      unsubscribeWake = null
    },
    wake: scheduleWake,
    resume() {
      startOver()
      scheduleWake()
    },
    back() {
      if (!active) return
      startOver()
      behind = true
      void askWhole(abortController!.signal, true)
      run()
    },
    whenIdle() {
      return drainPromise
    },
  }
}

export function validatePage(page: AccountRevisionPage, cursor: string): void {
  if (!Array.isArray(page.operations) || typeof page.hasMore !== 'boolean') {
    throw new Error('account revision page is malformed')
  }
  let expected = BigInt(cursor) + 1n
  for (const operation of page.operations) {
    if (
      !isDecimalRevision(operation.revision, false)
      || BigInt(operation.revision) !== expected
      || typeof operation.event !== 'string'
      || !operation.event
    ) {
      throw new Error(`account revision sequence is invalid at ${operation.revision}; expected ${expected}`)
    }
    expected += 1n
  }
}

export function parseRevisionPage(value: unknown): AccountRevisionPage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('sync_since returned a malformed page')
  }
  const raw = value as RawRevisionPage
  if (!Array.isArray(raw.operations) || typeof raw.has_more !== 'boolean') {
    throw new Error('sync_since returned a malformed page')
  }
  return { operations: raw.operations.map(parseOperation), hasMore: raw.has_more }
}

function parseOperation(value: unknown): AccountRevisionOperation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('sync_since returned a malformed operation')
  }
  const raw = value as { revision?: unknown; event?: unknown; payload?: unknown }
  if (typeof raw.revision !== 'string' || !/^[1-9]\d*$/.test(raw.revision) || typeof raw.event !== 'string' || !raw.event) {
    throw new Error('sync_since returned a malformed operation')
  }
  return { revision: raw.revision, event: raw.event, payload: raw.payload }
}

function maxRevision(a: string, b: string): string {
  return BigInt(a) >= BigInt(b) ? a : b
}

/** head ≤ cursor ⇒ 这条 wake 不带新信息。两侧都是十进制字符串,用 BigInt 比,❌ 不用 number。 */
function isCovered(head: string, cursor: string): boolean {
  if (!isDecimalRevision(head, true)) throw new Error('account revision wake head is malformed')
  return BigInt(head) <= BigInt(cursor)
}

function isDecimalRevision(value: unknown, allowZero: boolean): value is string {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return false
  return allowZero ? true : value !== '0'
}
