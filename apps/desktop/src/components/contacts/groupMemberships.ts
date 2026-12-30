import { retryFailedRosters, useRosterCells } from '@/lib/rosterChanges'
import { useContactsStore } from '../../store/contactsContext'
import type { ContactGroupChat } from '@gugu/core/shared/types/contacts'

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
    retryFailed: () => retryFailedRosters(groups.filter(group => rooms[group.id] === 'error').map(group => group.id)),
    all: (id: string) => groups.filter(includes(id)),
    first: (id: string) => groups.find(includes(id)) ?? (state === 'ready' ? null : undefined),
  } as const
}
