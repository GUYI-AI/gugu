import { workRecords } from '../asset-handoff/records'
import { boundAgentSessions, sessionOwnedBy } from '../session/main/core/sessionpage/sessionpage-session-agent'
import { withTimeline } from '../session/main/core/session-timeline/timeline-entries'

/** Return only the consenting owner's filtered records. Recheck the binding after the snapshot. */
export async function readAgentHandoffRecords(accountId: string, agentId: string) {
  const localSession = async () => {
    const selected = (await boundAgentSessions(accountId, process.env)).get(agentId)
    return selected && await sessionOwnedBy(selected, process.env, accountId) ? selected : null
  }
  const session = await localSession()
  if (!session) return { ok: false, reason: 'stale' } as const
  const selected = await withTimeline(session, async timeline =>
    workRecords(await timeline.getSnapshot({ limit: 8192 })), { once: true })
  if (!selected.ok) return { ok: false, reason: 'failed' } as const
  if (selected.value.ok && await localSession() !== session) return { ok: false, reason: 'stale' } as const
  return selected.value
}
