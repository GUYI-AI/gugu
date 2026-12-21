import { useRosterCells } from '@/lib/rosterChanges'
import { resolveListenModeDefault } from '@gugu/core/cloud/listenMode'
import { useContactsStore } from '../../store/contactsContext'
import { hasProfile, type ContactGroupChat, type ContactUser } from '@gugu/core/shared/types/contacts'

export type AgentRequestState = 'available' | 'requesting' | 'requested' | 'joined'

/** A match is enough to open a room. Only a complete list and all its answers prove there are none. */
export function useGroupMemberships(groups: readonly ContactGroupChat[]) {
  const { groupChatsStatus } = useContactsStore()
  const rooms = useRosterCells(groups.map(group => group.id))
  const state: 'error' | 'unknown' | 'ready' = groupChatsStatus === 'error' || groups.some(group => rooms[group.id] === 'error') ? 'error'
    : groupChatsStatus !== 'ready' || groups.some(group => rooms[group.id] === undefined) ? 'unknown' : 'ready'
  const includes = (id: string) => (group: ContactGroupChat) => {
    const room = rooms[group.id]
    return room && room !== 'error' && room.seats.some(seat => seat.user_id === id)
  }
  return {
    state,
    all: (id: string) => groups.filter(includes(id)),
    activeListeners: (chatId: string) => {
      const room = rooms[chatId]
      return room && room !== 'error'
        ? room.seats.filter(s => s.type === 'agent' && resolveListenModeDefault(s.listen_mode) === 'active').map(s => s.user_id)
        : undefined
    },
    first: (id: string) => groups.find(includes(id)) ?? (state === 'ready' ? null : undefined),
  } as const
}

export function requestStateForAgent({
  agent,
  currentUserId,
  commonGroup,
  sentRequestIds,
  requestingAgentId,
}: {
  agent: ContactUser
  currentUserId?: string | null
  commonGroup: ContactGroupChat | null | undefined
  sentRequestIds: Set<string>
  requestingAgentId: string | null
}): AgentRequestState | null {
  if (!currentUserId || !agent.owner_user_id || agent.owner_user_id === currentUserId) return null
  if (commonGroup) return 'joined'
  if (requestingAgentId === agent.id) return 'requesting'
  if (sentRequestIds.has(agent.id)) return 'requested'
  return commonGroup === null && hasProfile(agent) && agent.agent_public ? 'available' : null
}
