/**
 * @@@whole-answers - what chat.my_list and chat.list_rosters answered. A conversation or room they do not list is then
 * gone for me, so only an answer that says it is whole counts: anything else (a 200 with no body, a room cut short)
 * throws, and is a failed read.
 */
import { peopleFromRows, type Identity } from '../account/displayIdentity'
import type { GroupMemberRole } from '@gugu/core/shared/types/chat'
import type { ListRow } from '@gugu/core/shared/chat-list/conversation'
import { count, decimal, list, optionalText, readListRow, record, text } from '@gugu/core/shared/chat-list/wire'

/** `peer`: my name for the direct conversation's other side; `group`: for the group. */
type Alias = { chat_id: string; peer_user_id: string | null; alias: string | null }
/** The fact a name of mine is kept under. A direct conversation's is its other side's, wherever that person is drawn. */
export const aliasKey = (alias: Pick<Alias, 'chat_id' | 'peer_user_id'>): string => alias.peer_user_id ? `alias:person:${alias.peer_user_id}` : `alias:group:${alias.chat_id}`

type MyList = { rows: ListRow[]; people: Identity[]; unnamed: string[]; aliases: Alias[]; revision: string }

/** `joined_at`: where the seat stands in the room's order (joined_at, user_id), where the server says it. `joined_seq`, `last_read_seq`: its join point (0: taken before join points were kept) and read, as open_chat's. */
export type RosterSeat = { user_id: string; role: GroupMemberRole | null; type: string; listen_mode: string | null; joined_at?: string
  joined_seq: number; last_read_seq: number }
export type Roster = { chat_id: string; v: number; seats: RosterSeat[] }
/**
 * On disk: a roster as read, or only a version of a room never read. `owed`: a newer version announced and not read yet,
 * so an open after a start still has to reach it (@@@roster-floor-kept).
 */
export type StoredRoster = (Roster & { owed?: number }) | { chat_id: string; owed: number }
/** Seats an older build stored without join points and reads leave the room known only by its version: read when looked at. */
export const seatsWhole = (seats: readonly RosterSeat[]): boolean => seats.every(seat => Number.isSafeInteger(seat.joined_seq) && Number.isSafeInteger(seat.last_read_seq))
/** Whether what is on disk is a roster this build wrote. */
export const isStoredRoster = (value: unknown): value is StoredRoster => {
  const room = value as Partial<Roster & { owed: number }> | null
  return typeof room === 'object' && typeof room?.chat_id === 'string' && (room.owed === undefined || typeof room.owed === 'number')
    && (typeof room.v === 'number' && Array.isArray(room.seats) || room.v === undefined && room.seats === undefined && typeof room.owed === 'number')
}

/**
 * @@@roster-row-merge - what a roster row on disk becomes when another is written over it, whoever writes it (each window
 * of the account writes the same database): the known version (v or owed) only goes up, and a roster is never lost to a
 * row without one. The newer roster stands; a newer version past it is owed.
 */
export function mergeStoredRoster(stored: unknown, next: StoredRoster): StoredRoster {
  if (!isStoredRoster(stored) || stored.chat_id !== next.chat_id) return next
  const known = (row: StoredRoster) => Math.max('v' in row ? row.v : -1, row.owed ?? -1)
  const rosterOf = (row: StoredRoster): Roster | null => 'seats' in row && seatsWhole(row.seats) ? { chat_id: row.chat_id, v: row.v, seats: row.seats } : null
  const old = rosterOf(stored), now = rosterOf(next)
  const room = old && (!now || old.v > now.v) ? old : now
  const owed = Math.max(known(stored), known(next))
  return room ? (owed > room.v ? { ...room, owed } : room) : { chat_id: next.chat_id, owed }
}

/** @@@unnamed - an answer's people, and whom it names without them: what names them is drawn, without their name, and they are read by id. */
export function readPeople(raw: readonly unknown[], named: readonly (string | null)[]): { people: Identity[]; unnamed: string[] } {
  const people = peopleFromRows(raw), ids = new Set<string | null>(people.map(person => person.id))
  return { people, unnamed: [...new Set(named)].filter((id): id is string => id !== null && !ids.has(id)) }
}

function wholeAnswer(data: unknown, what: string): Record<string, unknown> {
  const answer = record(data, `${what} answer`)
  if (answer.complete !== true) throw new Error(`${what} answered in part`)
  return answer
}

export function readMyList(data: unknown): MyList {
  const answer = wholeAnswer(data, 'my_list')
  const raw = list(answer, 'rows', 'my_list')
  const rows = raw.map(row => readListRow(row, 'my_list'))
  return {
    rows,
    ...readPeople(list(answer, 'people', 'my_list'), rows.map(row => row.peer_user_id)),
    aliases: rows.flatMap((row, i): Alias[] => row.chat.kind === 'topic' ? [] : [{ chat_id: row.id, peer_user_id: row.peer_user_id,
      alias: optionalText(raw[i] as Record<string, unknown>, row.chat.kind === 'dm' ? 'peer_alias' : 'alias') }]),
    revision: decimal(answer, 'personal_state_observed_revision', 'my_list'),
  }
}

export function readRosters(data: unknown): { rooms: Roster[]; people: Identity[]; unnamed: string[] } {
  const answer = wholeAnswer(data, 'list_rosters')
  const rooms = list(answer, 'rooms', 'list_rosters').map((value): Roster => {
    const room = wholeAnswer(value, 'list_rosters room')
    const chatId = text(room, 'chat_id', 'list_rosters room')
    return {
      chat_id: chatId, v: count(room, 'roster_v', `roster of ${chatId}`),
      seats: list(room, 'seats', `roster of ${chatId}`).map((seat): RosterSeat => {
        if (!Array.isArray(seat) || typeof seat[0] !== 'string' || typeof seat[2] !== 'string') throw new Error(`roster of ${chatId} has a malformed seat`)
        const [user_id, role, type, listenMode, joinedAt, joinedSeq, lastRead] = seat
        if (!Number.isSafeInteger(joinedSeq) || !Number.isSafeInteger(lastRead)) throw new Error(`roster of ${chatId} has a seat without its join point and read: ${user_id}`)
        return { user_id, role: (role ?? null) as GroupMemberRole | null, type, listen_mode: typeof listenMode === 'string' ? listenMode : null,
          ...(typeof joinedAt === 'string' ? { joined_at: joinedAt } : {}), joined_seq: joinedSeq as number, last_read_seq: lastRead as number }
      }),
    }
  })
  return { rooms, ...readPeople(list(answer, 'people', 'list_rosters'), rooms.flatMap(room => room.seats.map(seat => seat.user_id))) }
}
