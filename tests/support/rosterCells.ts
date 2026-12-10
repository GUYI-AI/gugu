import type { GroupCollabSnapshot } from '../../packages/core/src/shared/types/chat'
import type { GroupCollabLoad } from '../../apps/desktop/src/lib/chat'
import type { DisplayIdentity } from '../../apps/desktop/src/lib/displayIdentity'
import type { RosterSeat, RosterValue } from '../../apps/desktop/src/lib/messages/chatProjectionAlgebra'
import { bindRosterCells } from '../../apps/desktop/src/lib/rosterChanges'

/** A drawn snapshot's members as the seats of a roster cell (@@@roster-cell). */
export function seatsOf(snapshot: GroupCollabSnapshot): RosterSeat[] {
  return [
    ...snapshot.humans.map((member): RosterSeat => ({ user_id: member.id, role: member.role, type: member.type, listen_mode: null })),
    ...snapshot.agents.map((member): RosterSeat => ({ user_id: member.id, role: member.role, type: 'agent', listen_mode: member.listen_mode })),
  ]
}

/**
 * Stands in for the chat projection's roster cells (@@@roster-cell-port) in surface tests: `cell` answers a room's
 * roster, or null for a room I have no seat in. Returns the unbind.
 */
export function bindTestRosters(viewerId: string, cell: (chatId: string) => RosterValue | null): () => void {
  return bindRosterCells(viewerId, async (chatId) => cell(chatId))
}

export function rosterOf(chatId: string, snapshot: GroupCollabSnapshot, v = 1): RosterValue {
  return { chat_id: chatId, v, seats: seatsOf(snapshot) }
}

/**
 * Every room answered with a roster cell, for the viewers a surface test signs in as: for tests whose getGroupCollab
 * double draws the whole room (the seats handed to it are not what they check). Returns the unbind.
 */
export function bindRoomsFor(viewerIds: readonly string[]): () => void {
  const unbind = viewerIds.map((viewerId) => bindTestRosters(viewerId, (chatId) => ({ chat_id: chatId, v: 1, seats: [] })))
  return () => { for (const stop of unbind) stop() }
}

/** What a test's getGroupCollab answers to MemberListPanelFixture: the room as drawn, and the people its roster read brought. */
export type FixtureLoad = GroupCollabLoad & { identities: DisplayIdentity[] }
export const fixtureLoad = (snapshot: GroupCollabSnapshot, identities: DisplayIdentity[]): GroupCollabLoad => ({ snapshot, identities }) as FixtureLoad
