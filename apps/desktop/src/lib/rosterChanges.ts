import { rendererLogger } from './log'
import type { RosterValue } from './messages/chatProjectionAlgebra'

/** One seat of a room that came, left, or changed role or listen mode. */
export type RosterChange = { chatId: string; memberId: string; left: boolean }
type Listener = (viewerId: string, changes: readonly RosterChange[]) => void

const log = rendererLogger('chat/rosters')
const listeners = new Set<Listener>()

/**
 * @@@roster-changes — who sits in a room changed, said where it is known: the chat projection, when a room's roster cell
 * (@@@roster-cell) is read again and its seats differ from the ones held. That cell moves on the group's head `roster`
 * and a topic's `row`; a room's first read says nothing (nothing was held to differ from). The one source of this fact:
 * the account log's `chat_members_changed` is not read for it.
 */
export function subscribeRosterChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function announceRosterChanges(viewerId: string, changes: readonly RosterChange[]): void {
  if (!changes.length) return
  for (const listener of listeners) {
    try { listener(viewerId, changes) } catch (error) { log.error({ error: String(error) }, 'roster change listener failed') }
  }
}

/** A room's roster cell: its seats, or `null` — the room was asked and not answered (I have no seat in it). */
export type RosterCell = RosterValue | null
const cellPorts = new Map<string, (chatId: string) => Promise<RosterCell>>()
const cellListeners = new Set<(viewerId: string, chatIds: readonly string[]) => void>()

/**
 * @@@roster-cell-port — the surfaces that show a room's seats (groupRoster) take them from the chat projection's roster
 * cell (@@@roster-cell), the one reader and writer of seats: a cell held is answered at once; one not held is read
 * through the projection (list_rosters by id), where the open's roster version (@@@room-changes) reads it too — the
 * same key in the same planner, one read. A failed read rejects and stays on the projection's clock.
 */
export function bindRosterCells(viewerId: string, read: (chatId: string) => Promise<RosterCell>): () => void {
  cellPorts.set(viewerId, read)
  return () => { if (cellPorts.get(viewerId) === read) cellPorts.delete(viewerId) }
}

export function rosterCell(viewerId: string, chatId: string): Promise<RosterCell> {
  const read = cellPorts.get(viewerId)
  if (!read) return Promise.reject(new Error(`No chat projection holds rosters for ${viewerId}`))
  return read(chatId)
}

/** Roster cells set or emptied (a first read included), said once the rows they belong to are published. */
export function onRosterCells(listener: (viewerId: string, chatIds: readonly string[]) => void): () => void {
  cellListeners.add(listener)
  return () => { cellListeners.delete(listener) }
}

export function announceRosterCells(viewerId: string, chatIds: readonly string[]): void {
  if (!chatIds.length) return
  for (const listener of cellListeners) {
    try { listener(viewerId, chatIds) } catch (error) { log.error({ error: String(error) }, 'roster cell listener failed') }
  }
}

/** The seats of one room that differ between two whole reads of its roster. */
export function rosterChanges(chatId: string, before: readonly RosterSeatLike[], after: readonly RosterSeatLike[]): RosterChange[] {
  const held = new Map(before.map(seat => [seat.user_id, seat]))
  const changes: RosterChange[] = []
  for (const seat of after) {
    const old = held.get(seat.user_id)
    held.delete(seat.user_id)
    if (!old || old.role !== seat.role || old.type !== seat.type || old.listen_mode !== seat.listen_mode) changes.push({ chatId, memberId: seat.user_id, left: false })
  }
  for (const memberId of held.keys()) changes.push({ chatId, memberId, left: true })
  return changes
}
type RosterSeatLike = { user_id: string; role: unknown; type: unknown; listen_mode: unknown }
