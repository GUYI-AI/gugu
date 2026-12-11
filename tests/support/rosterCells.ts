import type { GroupCollabSnapshot } from '../../packages/core/src/shared/types/chat'
import type { GroupCollabLoad } from '../../apps/desktop/src/lib/chat'
import type { DisplayIdentity } from '../../apps/desktop/src/lib/displayIdentity'
import type { Roster, RosterSeat } from '../../apps/desktop/src/lib/sync/listAnswers'
import { announceRosterCells, bindRosters } from '../../apps/desktop/src/lib/rosterChanges'

/** A drawn snapshot's members as the seats of a roster cell (@@@roster-cell). */
export function seatsOf(snapshot: GroupCollabSnapshot): RosterSeat[] {
  return [
    ...snapshot.humans.map((member): RosterSeat => ({ user_id: member.id, role: member.role, type: member.type, listen_mode: null })),
    ...snapshot.agents.map((member): RosterSeat => ({ user_id: member.id, role: member.role, type: 'agent', listen_mode: member.listen_mode })),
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
  bindTestRosters(viewerId, id => rooms[id] ? { chat_id: id, v: 1, seats: rooms[id].map(user_id => ({ user_id, role: null, type: 'human', listen_mode: null })) } : null, true)

export function rosterOf(chatId: string, snapshot: GroupCollabSnapshot, v = 1): Roster {
  return { chat_id: chatId, v, seats: seatsOf(snapshot) }
}

/**
 * Every room answered with a roster cell, for the viewer a surface test signs in as: for tests whose getGroupCollab
 * double draws the whole room (the seats handed to it are not what they check). Returns the unbind.
 */
export const bindRoomsFor = (viewerId: string): () => void => bindTestRosters(viewerId, (chatId) => ({ chat_id: chatId, v: 1, seats: [] }), true)

/** What a test's getGroupCollab answers to MemberListPanelFixture: the room as drawn, and the people its roster read brought. */
export type FixtureLoad = GroupCollabLoad & { identities: DisplayIdentity[] }
export const fixtureLoad = (snapshot: GroupCollabSnapshot, identities: DisplayIdentity[]): GroupCollabLoad => ({ snapshot, identities }) as unknown as FixtureLoad
