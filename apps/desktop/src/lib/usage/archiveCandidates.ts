import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { DeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { displayName } from '../contactDisplayName'
import { isOwnedAgent } from '../ownedAgentConversation'

const DAY = 86_400_000

/** Only a current session can establish inactivity. An absent row, an offline digest,
 * a running task or a missing timestamp never nominates an agent for bulk archive. */
export function archiveCandidates(
  contacts: readonly ContactUser[], owner: string | undefined, current: ReadonlySet<string>,
  live: Readonly<Record<string, DeviceSessions>>, messages: ReadonlyMap<string, number>, now: number,
) {
  const last = new Map<string, number>()
  const uncertain = new Set<string>()
  for (const source of Object.values(live)) {
    for (const session of source.sessions) {
      const id = session.agent?.userId
      if (!id) continue
      const at = Date.parse(session.lastInteractedAt ?? '')
      if (source.cached || source.loading || source.error || source.connected === false || source.hostOnline === false
        || session.status?.status !== 'idle' || session.schedule?.count || !Number.isFinite(at) || at > now) {
        uncertain.add(id)
        continue
      }
      last.set(id, Math.max(at, last.get(id) ?? 0, messages.get(id) ?? 0))
    }
  }
  return contacts.filter(agent => current.has(agent.id) && !agent.removed_at && isOwnedAgent(agent, owner))
    .map(agent => {
      const at = last.get(agent.id)
      const days = at && !uncertain.has(agent.id) ? Math.max(0, Math.floor((now - at) / DAY)) : null
      return { id: agent.id, name: displayName(agent), days }
    }).sort((left, right) => (right.days ?? -1) - (left.days ?? -1))
}
