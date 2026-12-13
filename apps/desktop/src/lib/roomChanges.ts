import type { RoomKind } from './conversationChannel'
import type { RosterSeat } from './sync/rosterSeats'

/** `seats`: a roster's whole change from the version before (@@@roster-delta), when its event carried it. */
type Listener = (viewerId: string, chatId: string, kind: RoomKind, v: number, seats?: readonly RosterSeat[]) => void
const listeners = new Set<Listener>()

/**
 * @@@room-changes — a kind of an open conversation's room information moved past the version this client read
 * (its channel's `room`, delivery contract §3): the surface that shows that kind reads it again, with its own read.
 * Only an open conversation's channel carries these; a surface shown without it opened reads when it is shown.
 * `v` is the version it moved to. The roster's is also said from the open's answer (open_chat's `room`).
 */
export function subscribeRoomChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const lines = new Map<string, number>()
const lineKey = (viewerId: string, chatId: string): string => `${viewerId}:${chatId}`
/** A line shows this conversation: each open of it says the version of its room (`announceRoomChange`), the one after a
 * break too. Until the answer is called. */
export function lineShown(viewerId: string, chatId: string): () => void {
  const key = lineKey(viewerId, chatId)
  lines.set(key, (lines.get(key) ?? 0) + 1)
  return () => { const left = lines.get(key)! - 1; if (left > 0) lines.set(key, left); else lines.delete(key) }
}
export const hasLine = (viewerId: string, chatId: string): boolean => lines.has(lineKey(viewerId, chatId))

export function announceRoomChange(viewerId: string, chatId: string, kind: RoomKind, v: number, seats?: readonly RosterSeat[]): void {
  for (const listener of listeners) listener(viewerId, chatId, kind, v, seats)
}
