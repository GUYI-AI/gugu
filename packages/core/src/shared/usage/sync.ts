import type { LocalUsageRequest, LocalUsageSnapshot, UsageWriteScope } from './dailyUsage'
import { snapshotToRows, type UsageDailyRow } from './rows'

export const USAGE_FIRST_DELAY_MS = 30_000
export const USAGE_SYNC_INTERVAL_MS = 30 * 60_000
const MIN_INTERVAL_MS = 10 * 60_000
const ROW_SHAPE_VERSION = 2
export type UsageSyncState = { fullAt?: number; lastAt?: number; shape?: number; retryDays?: Record<string, string> }
type UsageSyncIdentity = { userId: string; deviceId: string }
export type UsageSyncResult = 'unsupported' | 'throttled' | 'synced' | 'partial'
export interface UsageSyncDependencies {
  identity(): Promise<UsageSyncIdentity | null>
  readState(key: string): UsageSyncState | Promise<UsageSyncState>
  writeState(key: string, state: UsageSyncState): void | Promise<void>
  snapshot(request: LocalUsageRequest): Promise<LocalUsageSnapshot>
  replaceRows(rows: UsageDailyRow[], deviceId: string, from: string, to: string, scope?: UsageWriteScope): Promise<void>
  now?: () => number
}
function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
function fromDay(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number)
  return localDay(new Date(y, m - 1, d - days + 1, 12))
}

// 每个引擎独立记下首次未完成的日期。
function recoveryDays(state: UsageSyncState, regularFrom: string, to: string) {
  const earliest = fromDay(to, 400)
  const pending = new Map<string, string>()
  for (const [engine, day] of Object.entries(state.retryDays ?? {})) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day >= regularFrom) continue
    pending.set(engine, day < earliest ? earliest : day)
  }
  return pending
}

async function readUsage(deps: UsageSyncDependencies, state: UsageSyncState, regularFrom: string, to: string) {
  let snapshot = await deps.snapshot({ from: regularFrom, to })
  const pending = recoveryDays(state, regularFrom, to)
  const incomplete = new Set(snapshot.incompleteEngines)
  const scope: UsageWriteScope = {}
  // 未恢复的引擎只看常规窗口。额外读出的日期仅允许对应引擎补写和删行。
  const fromByEngine = new Map([...pending].filter(([engine]) => !incomplete.has(engine)))
  const from = [regularFrom, ...fromByEngine.values()].sort()[0]
  if (from < regularFrom) {
    scope.replay = { before: regularFrom, fromByEngine }
    snapshot = await deps.snapshot({ from, to })
    for (const engine of snapshot.incompleteEngines ?? []) incomplete.add(engine)
  }
  const retryDays = Object.fromEntries([...incomplete].map(engine => [engine, pending.get(engine) ?? regularFrom]))
  if (incomplete.size) scope.incompleteEngines = [...incomplete]
  return { snapshot, scope, from, retryDays }
}

/** One device owns its rows; successful full syncs survive process restarts. */
export function createUsageSync(deps: UsageSyncDependencies): (options?: { force?: boolean }) => Promise<UsageSyncResult> {
  let inFlight: Promise<UsageSyncResult> | null = null
  async function run({ force = false }: { force?: boolean }): Promise<UsageSyncResult> {
    const identity = await deps.identity()
    if (!identity) return 'unsupported'
    const { userId, deviceId } = identity
    const key = `gugu.usage.sync.${userId}.${deviceId}`
    const state = await deps.readState(key)
    const now = deps.now?.() ?? Date.now()
    if (!force && state.lastAt && now - state.lastAt < MIN_INTERVAL_MS) return 'throttled'
    const to = localDay(new Date(now))
    const full = !state.fullAt || state.shape !== ROW_SHAPE_VERSION
    const regularFrom = fromDay(to, full ? 400 : 8)
    const { snapshot, scope, from, retryDays } = await readUsage(deps, state, regularFrom, to)
    const current = await deps.identity()
    if (current?.userId !== userId || current.deviceId !== deviceId) throw new Error('Usage sync owner changed')
    const rows = snapshotToRows(snapshot, userId, deviceId)
    const checkpoint = { fullAt: full ? now : state.fullAt, lastAt: now, shape: ROW_SHAPE_VERSION }
    if (scope.replay || scope.incompleteEngines) await deps.replaceRows(rows, deviceId, from, to, scope)
    else await deps.replaceRows(rows, deviceId, from, to)
    if (scope.incompleteEngines) {
      await deps.writeState(key, { ...checkpoint, retryDays })
      return 'partial'
    }
    await deps.writeState(key, checkpoint)
    return 'synced'
  }
  return (options = {}) => {
    inFlight ??= run(options).finally(() => { inFlight = null })
    return inFlight
  }
}
