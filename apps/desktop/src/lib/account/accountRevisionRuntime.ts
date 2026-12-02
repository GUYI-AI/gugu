import type { ImRepositoryTransaction, AccountImRepository } from '../imRepository'
import { imSelectors } from '../imRepository'
import { rendererLogger } from '../log'
import { ingestMessages } from '../messageIngest'
import { messageRevisionWrites } from '../messageRevisionWrites'
import { ACCOUNT_REVISION_CURSOR_KEY } from '../accountRevisionCursor'
import type { AccountRevisionOperation } from '../accountRevisionOperations'

export { ACCOUNT_REVISION_CURSOR_KEY } from '../accountRevisionCursor'
export type { AccountRevisionOperation } from '../accountRevisionOperations'
const ACCOUNT_REVISION_SKIPPED_KEY = 'account-revision-skipped'
const DEFAULT_PAGE_SIZE = 100
// R1 — drain 失败(网络、服务端报错、页序号不连续)后从已提交游标整体重拉的退避节拍。
const DRAIN_RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 30000] as const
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
   * 订阅恢复走 `onSubscribed`,那一路 head 未知 ⇒ 照旧补拉。
   */
  subscribeWake: (
    accountId: string,
    onWake: (head?: string | null) => void,
    onSubscribed: () => void,
  ) => () => void
}

export type AccountRevisionScheduling = {
  beforeRequest(signal: AbortSignal): Promise<void>
  beforeApply(signal: AbortSignal): Promise<void>
}

type RevisionHandler = (
  operation: AccountRevisionOperation,
  transaction: ImRepositoryTransaction,
  live: boolean,
) => unknown

export type AccountRevisionRuntime = {
  register: (event: string, handler: RevisionHandler) => void
  start: () => void
  stop: () => void
  wake: (head?: string | null) => void
  whenIdle: () => Promise<void>
}

export function createAccountRevisionRuntime(
  accountId: string,
  repository: AccountImRepository,
  source: AccountRevisionSource,
  pageSize = DEFAULT_PAGE_SIZE,
  scheduling?: AccountRevisionScheduling,
): AccountRevisionRuntime {
  if (!accountId) throw new Error('account revision runtime requires accountId')
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error('account revision runtime requires a positive page size')

  const handlers = new Map<string, RevisionHandler>()
  const warnedEvents = new Set<string>()
  let replayPending = false
  let started = false
  let active = false
  let generation = 0
  let wakePending = false
  // 已知 head 取最大值，未知 head 仍需补拉。
  let pendingHead: string | null = null
  let unknownHeadPending = false
  let draining = false
  let unsubscribeWake: (() => void) | null = null
  let drainPromise: Promise<void> = Promise.resolve()
  let abortController: AbortController | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let caughtUp = false

  const clearRetryTimer = () => {
    if (!retryTimer) return
    clearTimeout(retryTimer)
    retryTimer = null
  }

  // A wake says new data arrived; it does not retry a failed read. Without this retry, new messages could stay hidden indefinitely.
  // An unsuccessful drain restarts at the last committed cursor after backoff.
  const scheduleRetry = (error: unknown) => {
    const delay = DRAIN_RETRY_DELAYS_MS[Math.min(retryAttempt, DRAIN_RETRY_DELAYS_MS.length - 1)]!
    retryAttempt += 1
    runtimeLog.error({ accountId, error, attempt: retryAttempt, retryInMs: delay }, 'account revision drain failed; retrying from cursor')
    clearRetryTimer()
    retryTimer = setTimeout(() => {
      retryTimer = null
      scheduleWake()
    }, delay)
  }

  const readCursor = (): string => {
    const value = imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)(repository.snapshot())
    if (value === undefined) throw new Error('account revision cursor requires a snapshot')
    const revision = (value as { revision?: unknown }).revision
    if (!isDecimalRevision(revision, true)) throw new Error('account revision cursor is malformed')
    return revision
  }

  const readSkipped = (): Record<string, string> =>
    imSelectors.syncState(ACCOUNT_REVISION_SKIPPED_KEY)(repository.snapshot()) as Record<string, string> | undefined ?? {}

  const currentRun = (runGeneration: number) => active && generation === runGeneration

  const replaySkipped = async (runGeneration: number): Promise<void> => {
    const skipped = readSkipped()
    const events = new Set(Object.keys(skipped).filter((event) => handlers.has(event)))
    if (events.size === 0) return
    let cursor = [...events].reduce((first, event) => BigInt(skipped[event]!) < BigInt(first) ? skipped[event]! : first, readCursor())
    cursor = String(BigInt(cursor) - 1n)
    const through = BigInt(readCursor())
    const signal = abortController!.signal
    while (currentRun(runGeneration) && BigInt(cursor) < through) {
      if (scheduling) await scheduling.beforeRequest(signal)
      if (!currentRun(runGeneration)) return
      const page = await source.syncSince(cursor, pageSize, signal)
      signal.throwIfAborted()
      validatePage(page, cursor)
      if (page.operations.length === 0) throw new Error('account revision replay is empty before the committed cursor')
      const lastRevision = page.operations[page.operations.length - 1]!.revision
      if (scheduling) await scheduling.beforeApply(signal)
      if (!currentRun(runGeneration)) return
      await repository.transaction((transaction) => {
        if (!currentRun(runGeneration)) return
        for (const operation of page.operations) {
          if (BigInt(operation.revision) <= through && events.has(operation.event)) {
            handlers.get(operation.event)!(operation, transaction, false)
          }
        }
        if (BigInt(lastRevision) >= through) {
          const remaining = Object.fromEntries(Object.entries(readSkipped()).filter(([event]) => !events.has(event)))
          transaction.putSyncState(ACCOUNT_REVISION_SKIPPED_KEY, remaining)
        }
      })
      cursor = lastRevision
    }
  }

  const applyPage = async (page: AccountRevisionPage, cursor: string, runGeneration: number): Promise<string> => {
    validatePage(page, cursor)
    if (page.operations.length === 0) return cursor
    if (!currentRun(runGeneration)) return cursor

    const lastRevision = page.operations[page.operations.length - 1]!.revision
    await ingestMessages(accountId, () => messageRevisionWrites(accountId, page.operations, lastRevision))
    if (!currentRun(runGeneration)) return cursor
    const committed: Array<() => void> = []
    await repository.transaction((transaction) => {
      if (!currentRun(runGeneration)) return
      let skipped = readSkipped()
      let skippedChanged = false
      for (const operation of page.operations) {
        const handler = handlers.get(operation.event)
        if (!handler) {
          if (!Object.hasOwn(skipped, operation.event)) {
            skipped = { ...skipped, [operation.event]: operation.revision }
            skippedChanged = true
          }
          if (!warnedEvents.has(operation.event)) {
            warnedEvents.add(operation.event)
            runtimeLog.warn({ accountId, event: operation.event, revision: operation.revision }, 'skipping unknown account revision event')
          }
          continue
        }
        const afterCommit = handler(operation, transaction, caughtUp)
        if (typeof afterCommit === 'function') committed.push(afterCommit as () => void)
      }
      if (!currentRun(runGeneration)) return
      if (skippedChanged) transaction.putSyncState(ACCOUNT_REVISION_SKIPPED_KEY, skipped)
      transaction.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: lastRevision })
    })
    if (currentRun(runGeneration)) for (const afterCommit of committed) afterCommit()
    return currentRun(runGeneration) ? lastRevision : cursor
  }

  // drain 期间到达的 wake 是否还需要再拉一轮:head 未知 ⇒ 要;已知且 ≤ 本地游标 ⇒ 不要。
  const lateWakeNeedsDrain = (): boolean => {
    if (!wakePending) return false
    if (unknownHeadPending || pendingHead === null) return true
    return !isCovered(pendingHead, readCursor())
  }

  const drain = async (runGeneration: number): Promise<void> => {
    if (replayPending) {
      await replaySkipped(runGeneration)
      replayPending = false
    }
    do {
      wakePending = false
      pendingHead = null
      unknownHeadPending = false
      let cursor = readCursor()
      let hasMore = true
      while (currentRun(runGeneration) && hasMore) {
        const signal = abortController?.signal
        if (!signal) return
        if (scheduling) await scheduling.beforeRequest(signal)
        if (!currentRun(runGeneration)) return
        const page = await source.syncSince(cursor, pageSize, signal)
        if (!currentRun(runGeneration)) return
        if (scheduling) await scheduling.beforeApply(signal)
        if (!currentRun(runGeneration)) return
        cursor = await applyPage(page, cursor, runGeneration)
        hasMore = page.hasMore
        if (hasMore && page.operations.length === 0) {
          throw new Error('account revision page claims more rows but is empty')
        }
      }
    } while (currentRun(runGeneration) && lateWakeNeedsDrain())
    caughtUp = true
  }

  // @@@head-aware-wake A covered broadcast head needs no sync_since round trip (#5394 saw 15 redundant requests).
  const scheduleWake = (head: string | null = null) => {
    if (!active) return
    if (head !== null && isCovered(head, readCursor())) return
    wakePending = true
    // @@@5649 Keep the highest pending head; only pull again when uncovered or unknown.
    // Unconditional catch-up cost two ~400 ms round trips for a single read receipt.
    if (draining) {
      if (head === null) unknownHeadPending = true
      else pendingHead = pendingHead === null ? head : maxRevision(pendingHead, head)
      return
    }
    draining = true
    clearRetryTimer()
    const runGeneration = generation
    const running = drain(runGeneration)
    drainPromise = running
    void running.then(
      () => {
        draining = false
        retryAttempt = 0
        // A wake can arrive after drain returns and before this callback runs.
        if (!active) return
        const drainAgain = lateWakeNeedsDrain()
        wakePending = false
        if (drainAgain) scheduleWake(unknownHeadPending ? null : pendingHead)
      },
      (error: unknown) => {
        draining = false
        if (!currentRun(runGeneration)) return
        scheduleRetry(error)
      },
    )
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
      replayPending = Object.keys(readSkipped()).some((event) => handlers.has(event))
      unsubscribeWake = source.subscribeWake(accountId, scheduleWake, scheduleWake)
      scheduleWake()
    },
    stop() {
      if (!started) return
      active = false
      wakePending = false
      generation += 1
      clearRetryTimer()
      abortController?.abort()
      abortController = null
      unsubscribeWake?.()
      unsubscribeWake = null
    },
    wake: scheduleWake,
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
