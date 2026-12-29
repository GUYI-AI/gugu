// @@@roster-delta - the seats a roster event carries (on `chat:<id>` and on a group's head channel alike): the whole
// change from the version before. Apart from the channels, so the list's event readers take it without them.
import { count, record } from '@gugu/core/shared/chat-list/wire'

/**
 * One seat of a roster event's delta: who sits (their read position, where they joined, role, kind, listen mode; with
 * `joined_at` and `person` when they were not in the roster before the event), or who left.
 */
type SeatFacts = { user_id: string; type: string; role: string | null; listen_mode: string | null; joined_at: string | null }
export type SittingSeat = SeatFacts & { left: false; last_read_seq: number; joined_seq: number; person: Record<string, unknown> | null }
export type RosterSeat = SittingSeat | (SeatFacts & { left: true; person: null })

export function readRosterSeats(value: unknown, what: string): RosterSeat[] {
  if (!Array.isArray(value)) throw new Error(`${what} has malformed seats`)
  const optional = (seat: Record<string, unknown>, field: string) => typeof seat[field] === 'string' ? seat[field] as string : null
  return value.map(item => {
    const seat = record(item, `${what} seat`)
    if (typeof seat.user_id !== 'string' || !seat.user_id || typeof seat.left !== 'boolean' || typeof seat.type !== 'string') throw new Error(`${what} seat requires user_id, left and type`)
    const sits = { user_id: seat.user_id, type: seat.type, role: optional(seat, 'role'), listen_mode: optional(seat, 'listen_mode'), joined_at: optional(seat, 'joined_at') }
    if (seat.left) return { ...sits, left: true, person: null }
    const person = seat.person === undefined ? null : record(seat.person, `${what} seat person`)
    return { ...sits, left: false, last_read_seq: count(seat, 'last_read_seq', `${what} seat`), joined_seq: count(seat, 'joined_seq', `${what} seat`), person }
  })
}

/**
 * Seats on a map of the members (their reads, or where they joined): one who sits takes `value` (none: not kept), one who
 * left, and I, are not in it.
 */
export function moveSeats(prev: Readonly<Record<string, number>>, seats: readonly RosterSeat[], me: string | null,
  value: (seat: RosterSeat) => number | null | undefined): Record<string, number> {
  const next = { ...prev }
  for (const seat of seats) {
    const now = seat.user_id === me ? null : value(seat)
    if (now === null || now === undefined) delete next[seat.user_id]
    else next[seat.user_id] = now
  }
  return next
}
