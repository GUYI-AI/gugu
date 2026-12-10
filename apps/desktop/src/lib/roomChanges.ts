import type { RoomKind } from './conversationChannel'

type Listener = (viewerId: string, chatId: string, kind: RoomKind, v: number) => void
const listeners = new Set<Listener>()

/**
 * @@@room-changes — a kind of an open conversation's room information moved past the version this client read
 * (its channel's `room`, delivery contract §3): the surface that shows that kind reads it again, with its own read.
 * Only an open conversation's channel carries these; a surface shown without it opened reads when it is shown.
 * `v` is the version it moved to. The roster's is also said once from the open's answer (open_chat's `room.roster`):
 * the chat projection's roster cell (@@@roster-cell) reads a room whose version it does not hold, the one roster read.
 */
export function subscribeRoomChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function announceRoomChange(viewerId: string, chatId: string, kind: RoomKind, v: number): void {
  for (const listener of listeners) listener(viewerId, chatId, kind, v)
}

const opening = new Map<string, Promise<void>>()
const openingKey = (viewerId: string, chatId: string) => `${viewerId}/${chatId}`

/**
 * @@@room-open-first — an open conversation says its room versions once its open answers (open_chat's `room`). A surface
 * that reads a kind by its version waits for that answer (`roomOpened`), so its read is as of a known version, never one
 * the open is about to move past. `settle` once the open's versions are said (or the open failed).
 */
export function roomOpening(viewerId: string, chatId: string): () => void {
  let settle!: () => void
  const answered = new Promise<void>(resolve => { settle = resolve })
  const key = openingKey(viewerId, chatId)
  opening.set(key, answered)
  return () => { if (opening.get(key) === answered) opening.delete(key); settle() }
}

/** The open of this conversation still to answer, if one is on its way. */
export function roomOpened(viewerId: string, chatId: string): Promise<void> | undefined {
  return opening.get(openingKey(viewerId, chatId))
}
