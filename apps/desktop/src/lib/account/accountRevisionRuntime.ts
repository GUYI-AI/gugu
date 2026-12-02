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

type RevisionRun = {
  accountId: string
  repository: AccountImRepository
  source: AccountRevisionSource
  pageSize: number
  scheduling: AccountRevisionScheduling | undefined
  handlers: Map<string, RevisionHandler>
  warnedEvents: Set<string>
  replayPending: boolean
  started: boolean
  active: boolean
  generation: number
  wakePending: boolean
  pendingHead: string | null
  unknownHeadPending: boolean
  draining: boolean
  unsubscribeWake: (() => void) | null
  drainPromise: Promise<void>
  abortController: AbortController | null
  retryTimer: ReturnType<typeof setTimeout> | null
  retryAttempt: number
  caughtUp: boolean
}

function clearRetryTimer(run: RevisionRun): void {
  if (!run.retryTimer) return
  clearTimeout(run.retryTimer)
  run.retryTimer = null
}

// R1 — 从前 drain 失败只把 draining 复位:不重试、不打日志,要等下一条 wake 才会再拉。wake 是
// 「有新东西」的广播,不会因为上一次失败再来 ⇒ 失败之后收到的消息一直不出现。现在失败即打日志并按
// 退避重拉;页被拒(含序号不连续)时游标没动,重拉就是从游标整体再取一遍。
function scheduleRetry(run: RevisionRun, error: unknown): void {
  const delay = DRAIN_RETRY_DELAYS_MS[Math.min(run.retryAttempt, DRAIN_RETRY_DELAYS_MS.length - 1)]!
  run.retryAttempt += 1
  runtimeLog.error({ accountId: run.accountId, error, attempt: run.retryAttempt, retryInMs: delay }, 'account revision drain failed; retrying from cursor')
  clearRetryTimer(run)
  run.retryTimer = setTimeout(() => {
    run.retryTimer = null
    scheduleWake(run)
  }, delay)
}

function readCursor(repository: AccountImRepository): string {
  const value = imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)(repository.snapshot())
  if (value === undefined) throw new Error('account revision cursor requires a snapshot')
  const revision = (value as { revision?: unknown }).revision
  if (!isDecimalRevision(revision, true)) {
    throw new Error('account revision cursor is malformed')
  }
  return revision
}

function readSkipped(repository: AccountImRepository): Record<string, string> {
  return imSelectors.syncState(ACCOUNT_REVISION_SKIPPED_KEY)(repository.snapshot()) as Record<string, string> | undefined ?? {}
}

function currentRun(run: RevisionRun, generation: number): boolean {
  return run.active && run.generation === generation
}

async function replaySkipped(run: RevisionRun, generation: number): Promise<void> {
  const { repository, source, pageSize, scheduling, handlers } = run
  const skipped = readSkipped(repository)
  const events = new Set(Object.keys(skipped).filter((event) => handlers.has(event)))
  if (events.size === 0) return
  let cursor = [...events].reduce((first, event) => BigInt(skipped[event]!) < BigInt(first) ? skipped[event]! : first, readCursor(repository))
  cursor = String(BigInt(cursor) - 1n)
  const through = BigInt(readCursor(repository))
  const signal = run.abortController!.signal
  while (currentRun(run, generation) && BigInt(cursor) < through) {
    if (scheduling) await scheduling.beforeRequest(signal)
    if (!currentRun(run, generation)) return
    const page = await source.syncSince(cursor, pageSize, signal)
    signal.throwIfAborted()
    validatePage(page, cursor)
    if (page.operations.length === 0) throw new Error('account revision replay is empty before the committed cursor')
    const lastRevision = page.operations[page.operations.length - 1]!.revision
    if (scheduling) await scheduling.beforeApply(signal)
    if (!currentRun(run, generation)) return
    await repository.transaction((transaction) => {
      if (!currentRun(run, generation)) return
      for (const operation of page.operations) {
        if (BigInt(operation.revision) <= through && events.has(operation.event)) {
          handlers.get(operation.event)!(operation, transaction, false)
        }
      }
      if (BigInt(lastRevision) >= through) {
        const remaining = Object.fromEntries(Object.entries(readSkipped(repository)).filter(([event]) => !events.has(event)))
        transaction.putSyncState(ACCOUNT_REVISION_SKIPPED_KEY, remaining)
      }
    })
    cursor = lastRevision
  }
}

function warnAboutUnknownOperation(run: RevisionRun, operation: AccountRevisionOperation): void {
  if (!run.warnedEvents.has(operation.event)) {
    run.warnedEvents.add(operation.event)
    runtimeLog.warn({ accountId: run.accountId, event: operation.event, revision: operation.revision }, 'skipping unknown account revision event')
  }
}

function commitRevisionPage(
  run: RevisionRun,
  page: AccountRevisionPage,
  generation: number,
  lastRevision: string,
  transaction: ImRepositoryTransaction,
  committed: Array<() => void>,
): void {
  if (!currentRun(run, generation)) return
  let skipped = readSkipped(run.repository)
  let skippedChanged = false
  for (const operation of page.operations) {
    const handler = run.handlers.get(operation.event)
    if (!handler) {
      if (!Object.hasOwn(skipped, operation.event)) {
        skipped = { ...skipped, [operation.event]: operation.revision }
        skippedChanged = true
      }
      warnAboutUnknownOperation(run, operation)
      continue
    }
    const afterCommit = handler(operation, transaction, run.caughtUp)
    if (typeof afterCommit === 'function') committed.push(afterCommit as () => void)
  }
  if (!currentRun(run, generation)) return
  if (skippedChanged) transaction.putSyncState(ACCOUNT_REVISION_SKIPPED_KEY, skipped)
  transaction.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: lastRevision })
}

async function applyPage(run: RevisionRun, page: AccountRevisionPage, cursor: string, generation: number): Promise<string> {
  validatePage(page, cursor)
  if (page.operations.length === 0) return cursor
  if (!currentRun(run, generation)) return cursor

  const lastRevision = page.operations[page.operations.length - 1]!.revision
  const { accountId, repository } = run
  await ingestMessages(accountId, () => messageRevisionWrites(accountId, page.operations, lastRevision))
  if (!currentRun(run, generation)) return cursor
  const committed: Array<() => void> = []
  await repository.transaction((transaction) => commitRevisionPage(run, page, generation, lastRevision, transaction, committed))
  if (currentRun(run, generation)) for (const afterCommit of committed) afterCommit()
  return currentRun(run, generation) ? lastRevision : cursor
}

// drain 期间到达的 wake 是否还需要再拉一轮:head 未知 ⇒ 要;已知且 ≤ 本地游标 ⇒ 不要。
function lateWakeNeedsDrain(run: RevisionRun): boolean {
  if (!run.wakePending) return false
  if (run.unknownHeadPending || run.pendingHead === null) return true
  return !isCovered(run.pendingHead, readCursor(run.repository))
}

async function drain(run: RevisionRun, generation: number): Promise<void> {
  const { repository, source, pageSize, scheduling } = run
  if (run.replayPending) {
    await replaySkipped(run, generation)
    run.replayPending = false
  }
  do {
    run.wakePending = false
    run.pendingHead = null
    run.unknownHeadPending = false
    let cursor = readCursor(repository)
    let hasMore = true
    while (currentRun(run, generation) && hasMore) {
      const signal = run.abortController?.signal
      if (!signal) return
      if (scheduling) await scheduling.beforeRequest(signal)
      if (!currentRun(run, generation)) return
      const page = await source.syncSince(cursor, pageSize, signal)
      if (!currentRun(run, generation)) return
      if (scheduling) await scheduling.beforeApply(signal)
      if (!currentRun(run, generation)) return
      cursor = await applyPage(run, page, cursor, generation)
      hasMore = page.hasMore
      if (hasMore && page.operations.length === 0) {
        throw new Error('account revision page claims more rows but is empty')
      }
    }
  } while (currentRun(run, generation) && lateWakeNeedsDrain(run))
  run.caughtUp = true
}

function completeDrain(run: RevisionRun): void {
  run.draining = false
  run.retryAttempt = 0
  // drain 的 do-while 已把「需要再拉」的情况留在循环里;走到这里通常 wakePending 已被涵盖,清掉即可。
  // 极窄的窗口(drain 收尾到本回调之间又来一条 wake)仍按 head 判断,不丢。
  if (!run.active) return
  if (lateWakeNeedsDrain(run)) {
    const lateHead = run.unknownHeadPending ? null : run.pendingHead
    run.wakePending = false
    scheduleWake(run, lateHead)
  } else {
    run.wakePending = false
  }
}

// @@@head-aware-wake — 广播带 head ⇒ 已被本地涵盖的通知**零往返**。从前每条通知都要花一次
// `sync_since` 去重新发现自己可能已经知道的事(#5394 的 15 发就是这么来的)。
function scheduleWake(run: RevisionRun, head: string | null = null): void {
  if (!run.active) return
  if (head !== null && isCovered(head, readCursor(run.repository))) return
  run.wakePending = true
  if (run.draining) {
    if (head === null) run.unknownHeadPending = true
    else run.pendingHead = run.pendingHead === null ? head : maxRevision(run.pendingHead, head)
    return
  }
  run.draining = true
  clearRetryTimer(run)
  const generation = run.generation
  const running = drain(run, generation)
  run.drainPromise = running
  void running.then(
    () => completeDrain(run),
    (error: unknown) => {
      run.draining = false
      if (!currentRun(run, generation)) return
      scheduleRetry(run, error)
    },
  )
}

function startRevisionRun(run: RevisionRun, wake: AccountRevisionRuntime['wake']): void {
  const { accountId, repository, source, handlers } = run
  if (run.started) throw new Error(`account revision runtime already started for ${accountId}`)
  run.started = true
  run.active = true
  run.generation += 1
  run.abortController = new AbortController()
  run.replayPending = Object.keys(readSkipped(repository)).some((event) => handlers.has(event))
  run.unsubscribeWake = source.subscribeWake(accountId, wake, wake)
  scheduleWake(run)
}

function stopRevisionRun(run: RevisionRun): void {
  if (!run.started) return
  run.active = false
  run.wakePending = false
  run.generation += 1
  clearRetryTimer(run)
  run.abortController?.abort()
  run.abortController = null
  const unsubscribeWake = run.unsubscribeWake
  unsubscribeWake?.()
  run.unsubscribeWake = null
}

export function createAccountRevisionRuntime(
  accountId: string,
  repository: AccountImRepository,
  source: AccountRevisionSource,
  pageSize = DEFAULT_PAGE_SIZE,
  scheduling?: AccountRevisionScheduling,
): AccountRevisionRuntime {
  if (!accountId) throw new Error('account revision runtime requires accountId')
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new Error('account revision runtime requires a positive page size')
  }

  const run: RevisionRun = {
    accountId,
    repository,
    source,
    pageSize,
    scheduling,
    handlers: new Map(),
    warnedEvents: new Set(),
    replayPending: false,
    started: false,
    active: false,
    generation: 0,
    wakePending: false,
    // @@@5649 drain 进行中到达的 wake 只记它的 head(取最大);drain 结束后按这个 head 判是否已被本地游标涵盖,
    // 涵盖就不再发一次注定为空的 sync_since。从前这里无条件补拉一轮,一条已读回执要花两个往返(实测各 ~400 ms)。
    // head 未知(null)的 wake 无法判断 ⇒ 仍无条件补拉。
    pendingHead: null,
    unknownHeadPending: false,
    draining: false,
    unsubscribeWake: null,
    drainPromise: Promise.resolve(),
    abortController: null,
    retryTimer: null,
    retryAttempt: 0,
    caughtUp: false,
  }
  const wake: AccountRevisionRuntime['wake'] = (head = null) => scheduleWake(run, head)
  return {
    register(event, handler) {
      if (!event) throw new Error('account revision handler requires an event')
      if (run.handlers.has(event)) throw new Error(`duplicate account revision handler: ${event}`)
      run.handlers.set(event, handler)
    },
    start: () => startRevisionRun(run, wake),
    stop: () => stopRevisionRun(run),
    wake,
    whenIdle: () => run.drainPromise,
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
