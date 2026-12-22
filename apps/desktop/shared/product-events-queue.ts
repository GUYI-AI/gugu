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
  read: () => Promise<unknown>
  save: (pending: readonly PendingProductEvent[]) => Promise<void>
  send: (batch: readonly PendingProductEvent[], signal: AbortSignal) => Promise<void>
  stamp: () => Pick<PendingProductEvent, 'id' | 'time' | 'version' | 'system' | 'channel'>
  now: () => number
}) {
  let pending: PendingProductEvent[] = []
  let active: AbortController | null = null
  /** What `clear` ended: a read that began before it brings nothing back. */
  let cleared = 0
  let disk: Promise<unknown> = Promise.resolve()
  let saving = false
  let reading = false
  /** Disk work runs one at a time, behind whoever asked: no caller waits for it. */
  const onDisk = (work: () => Promise<void>) => { disk = disk.then(work).catch(() => undefined) }
  const save = () => {
    if (saving) return
    saving = true
    onDisk(async () => { saving = false; await deps.save(pending) })
  }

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
    cleared += 1
    active?.abort()
    // While the last run's file is being read it may still hold events: it goes too.
    if (pending.length === 0 && !reading) return
    pending = []
    save()
  }

  return {
    /** Read what the last run left, once the account and its choice are known. */
    start() {
      const scope = deps.scope()
      if (!scope || !SCOPE.test(scope)) return
      const before = cleared
      reading = true
      onDisk(async () => {
        const rows = await deps.read()
        reading = false
        if (cleared !== before || !Array.isArray(rows)) return
        // An event of this run may have reached the file first.
        const here = new Set(pending.map(row => row.id))
        const left = rows.slice(-MAX_PENDING).flatMap(row => restore(row, scope)).filter(row => !here.has(row.id))
        pending = [...left, ...pending].slice(-MAX_PENDING)
        await deps.save(pending)
      })
    },
    add(input: unknown): boolean {
      const scope = deps.scope()
      const clean = scope && SCOPE.test(scope) ? cleanProductEvent(input) : null
      if (!scope || !clean) return false
      pending = [...pending, { ...clean, scope, ...deps.stamp() }].slice(-MAX_PENDING)
      save()
      return true
    },
    /** One batch at a time. A refused or failed batch stays for the next call; nothing retries on its own. */
    async flush() {
      if (active || pending.length === 0) return
      const scope = deps.scope()
      if (!scope) return
      if (pending.some(row => row.scope !== scope)) { clear(); return }
      const batch = pending
      const controller = new AbortController()
      active = controller
      try {
        await deps.send(batch, controller.signal)
        if (controller.signal.aborted) return
        const sent = new Set(batch.map(row => row.id))
        pending = pending.filter(row => !sent.has(row.id))
        save()
      } finally { if (active === controller) active = null }
    },
    clear,
    size: () => pending.length,
    /** Once the disk holds what is waiting now. */
    saved: () => disk,
  }
}
