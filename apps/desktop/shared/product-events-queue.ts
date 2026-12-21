import { cleanProductEvent, type PendingProductEvent } from './product-events'

const MAX_PENDING = 200
const MAX_AGE_MS = 7 * 86_400_000
const SCOPE = /^[a-f0-9]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Events wait on disk until the receiver takes them, so the last step before a quit is not lost. `scope` answers with the
 * signed-in account while it allows sending, and undefined otherwise; what waits for any other account is dropped.
 */
export function createProductEventQueue(deps: {
  scope: () => string | undefined
  read: () => unknown
  save: (pending: readonly PendingProductEvent[]) => void
  send: (batch: readonly PendingProductEvent[], signal: AbortSignal) => Promise<void>
  stamp: () => Pick<PendingProductEvent, 'id' | 'time' | 'version' | 'system' | 'channel'>
  now: () => number
}) {
  let pending: PendingProductEvent[] = []
  let active: AbortController | null = null

  const restore = (row: unknown, scope: string): PendingProductEvent[] => {
    if (!row || typeof row !== 'object') return []
    const { id, scope: owner, time, version, system, channel, event, properties } = row as Partial<PendingProductEvent>
    const age = typeof time === 'string' ? deps.now() - Date.parse(time) : NaN
    const clean = cleanProductEvent({ ...properties, event })
    if (!clean || owner !== scope || typeof id !== 'string' || !UUID.test(id) || !(age > -60_000 && age <= MAX_AGE_MS)
      || typeof version !== 'string' || typeof system !== 'string' || typeof channel !== 'string') return []
    return [{ ...clean, id, scope, time: time as string, version, system, channel }]
  }

  const clear = () => {
    active?.abort()
    if (pending.length === 0) return
    pending = []
    deps.save(pending)
  }

  return {
    /** Read what the last run left, once the account and its choice are known. */
    start() {
      const scope = deps.scope()
      if (!scope || !SCOPE.test(scope)) return
      const disk = deps.read()
      const left = Array.isArray(disk) ? disk.slice(-MAX_PENDING).flatMap(row => restore(row, scope)) : []
      pending = [...left, ...pending].slice(-MAX_PENDING)
      deps.save(pending)
    },
    add(input: unknown): boolean {
      const scope = deps.scope()
      const clean = scope && SCOPE.test(scope) ? cleanProductEvent(input) : null
      if (!scope || !clean) return false
      pending = [...pending, { ...clean, scope, ...deps.stamp() }].slice(-MAX_PENDING)
      deps.save(pending)
      return true
    },
    /** One batch at a time. A refused or failed batch stays for the next call; nothing retries on its own. */
    async flush() {
      if (active || pending.length === 0) return
      const scope = deps.scope()
      if (!scope || pending.some(row => row.scope !== scope)) { clear(); return }
      const batch = pending
      const controller = new AbortController()
      active = controller
      try {
        await deps.send(batch, controller.signal)
        if (controller.signal.aborted) return
        const sent = new Set(batch.map(row => row.id))
        pending = pending.filter(row => !sent.has(row.id))
        deps.save(pending)
      } finally { if (active === controller) active = null }
    },
    clear,
    size: () => pending.length,
  }
}
