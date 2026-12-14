import { vi } from 'vitest'
import type { GroupCollabSnapshot } from '../../packages/core/src/shared/types/chat'
import type { DisplayIdentity } from '../../apps/desktop/src/lib/displayIdentity'
import type { Roster, RosterSeat } from '../../apps/desktop/src/lib/sync/listAnswers'
import { announceRosterCells, bindRosters } from '../../apps/desktop/src/lib/rosterChanges'

/** A drawn snapshot's members as the seats of a roster cell (@@@roster-cell). */
function seatsOf(snapshot: GroupCollabSnapshot): RosterSeat[] {
  return [
    ...snapshot.humans.map((member): RosterSeat => ({ user_id: member.id, role: member.role, type: member.type, listen_mode: null, joined_seq: 0, last_read_seq: 0 })),
    ...snapshot.agents.map((member): RosterSeat => ({ user_id: member.id, role: member.role, type: 'agent', listen_mode: member.listen_mode, joined_seq: 0, last_read_seq: 0 })),
  ]
}

/**
 * Stands in for the account's rosters (lib/sync/rosters.ts) in surface tests: `cell` answers a room's roster, or null
 * for a room I have no seat in. `held`: they were read before the surface is drawn. Returns the unbind.
 */
export function bindTestRosters(viewerId: string, cell: (chatId: string) => Roster | null, held = false): () => void {
  const read = new Map<string, Roster | null>()
  const take = (id: string): Roster | null => { const room = cell(id); read.set(id, room); return room }
  // As the product: the same object until it is read again, so nobody draws twice for one room.
  const known = (id: string): Roster | null => read.has(id) ? read.get(id)! : take(id)
  return bindRosters(viewerId, {
    failed: () => false,
    get: id => held ? known(id) : read.get(id),
    look: (ids) => {
      if (!held) queueMicrotask(() => { ids.forEach(take); announceRosterCells(viewerId, ids) })
      return () => undefined
    },
    read: async id => take(id), stop: () => undefined,
  })
}

/** Rooms by who sits in them, already read. */
export const bindMembers = (viewerId: string, rooms: Readonly<Record<string, readonly string[]>>): () => void =>
  bindMembersOf(viewerId, id => rooms[id])
const bindMembersOf = (viewerId: string, members: (chatId: string) => readonly string[] | undefined): () => void =>
  bindTestRosters(viewerId, (id) => {
    const seated = members(id)
    return seated ? { chat_id: id, v: 1, seats: seated.map(user_id => ({ user_id, role: null, type: 'human', listen_mode: null, joined_seq: 0, last_read_seq: 0 })) } : null
  }, true)

export function rosterOf(chatId: string, snapshot: GroupCollabSnapshot, v = 1): Roster {
  return { chat_id: chatId, v, seats: seatsOf(snapshot) }
}

/** Every room seats the viewer a surface test signs in as, and `others`. Returns the unbind. */
export const bindRoomsFor = (viewerId: string, others: readonly string[] = []): () => void => bindMembersOf(viewerId, () => [viewerId, ...others])

/** The room MemberListPanelFixture draws, read as the conversation would: as drawn, and the people its roster read brought. */
type DrawnRoom = { snapshot: GroupCollabSnapshot; identities: DisplayIdentity[] }
export const readRoom = vi.fn<(chatId: string) => Promise<DrawnRoom>>()
