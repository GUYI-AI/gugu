import { useMemo, useSyncExternalStore } from 'react'
import { readWindowPublication, writeWindowPublication } from '../windowPublication'
import { subscribeWindowSignal } from '../windowSignal'
import { useShellIdentity } from '../shellIdentity'

type RestoredAgent = { sessionId: string; agentUserId?: string; time: number }
type Batch = { owner: string | null; rows: RestoredAgent[]; highlight: Map<string, RestoredAgent>; reveal?: RestoredAgent }
export const RESTORE_FLASH_MS = 1500
const key = 'gugu.sidebar.restoredAgents'
const event = 'gugu:sidebar-restored-agents'
const read = () => readWindowPublication<Batch>(key)
const subscribe = (notify: () => void) => subscribeWindowSignal(event, notify)
const empty: RestoredAgent[] = []

export function useRecordRestore() {
  const owner = useShellIdentity()?.ownerId ?? null
  return ({ sessionId, agentUserId }: Pick<RestoredAgent, 'sessionId' | 'agentUserId'>) => {
    const previous = read()
    const current = previous?.owner === owner ? previous : null
    const older = current?.rows.filter(row => row.sessionId !== sessionId) ?? []
    const row = { sessionId, agentUserId, time: Date.now() }
    const highlight = new Map(current?.highlight).set(sessionId, row)
    writeWindowPublication(key, event, { owner, rows: [row, ...older], reveal: row, highlight })
    window.setTimeout(() => {
      const latest = read()
      if (latest?.highlight.get(sessionId) !== row) return
      const remaining = new Map(latest.highlight)
      remaining.delete(sessionId)
      writeWindowPublication(key, event, {
        ...latest, highlight: remaining, reveal: latest.reveal === row ? undefined : latest.reveal,
      })
    }, RESTORE_FLASH_MS)
  }
}

export function useRestoredAgents(enabled = true) {
  const owner = useShellIdentity()?.ownerId ?? null
  const batch = useSyncExternalStore(subscribe, read, () => null)
  const active = enabled && batch?.owner === owner ? batch : null
  const rows = active?.rows ?? empty
  const bySession = useMemo(() => new Map(rows.map(row => [row.sessionId, row])), [rows])
  return { bySession, highlight: active?.highlight, reveal: active?.reveal }
}
