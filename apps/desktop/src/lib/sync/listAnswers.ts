/**
 * @@@whole-answers - what chat.my_list and chat.list_rosters answered. A conversation or room they do not list is then
 * gone for me, so only an answer that says it is whole counts: anything else (a 200 with no body, a room cut short)
 * throws, and is a failed read.
 */
import { identityFromRow, type Identity } from '../account/displayIdentity'
import type { GroupMemberRole } from '@gugu/core/shared/types/chat'
import type { ListRow } from './conversation'
import { count, decimal, list, optionalText, readListRow, record, text } from './wire'

/** `peer`: my name for the direct conversation's other side; `group`: for the group. */
type Alias = { chat_id: string; peer_user_id: string | null; alias: string | null }
export type MyList = { rows: ListRow[]; people: Identity[]; aliases: Alias[]; revision: string }

export type RosterSeat = { user_id: string; role: GroupMemberRole | null; type: string; listen_mode: string | null }
export type Roster = { chat_id: string; v: number; seats: RosterSeat[] }

/** An answer's people. Everyone it names must be among them. */
export function readPeople(raw: unknown[], named: Iterable<string>, what: string): Identity[] {
  const people = raw.map(person => identityFromRow(person))
  const ids = new Set(people.map(person => person.id))
  for (const id of named) if (!ids.has(id)) throw new Error(`${what} answered without the person ${id}`)
  return people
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
    people: readPeople(list(answer, 'people', 'my_list'), rows.flatMap(row => row.peer_user_id ?? []), 'my_list'),
    aliases: rows.flatMap((row, i): Alias[] => row.chat.kind === 'topic' ? [] : [{ chat_id: row.id, peer_user_id: row.peer_user_id,
      alias: optionalText(raw[i] as Record<string, unknown>, row.chat.kind === 'dm' ? 'peer_alias' : 'alias') }]),
    revision: decimal(answer, 'personal_state_observed_revision', 'my_list'),
  }
}

export function readRosters(data: unknown): { rooms: Roster[]; people: Identity[] } {
  const answer = wholeAnswer(data, 'list_rosters')
  const rooms = list(answer, 'rooms', 'list_rosters').map((value): Roster => {
    const room = wholeAnswer(value, 'list_rosters room')
    const chatId = text(room, 'chat_id', 'list_rosters room')
    return {
      chat_id: chatId, v: count(room, 'roster_v', `roster of ${chatId}`),
      seats: list(room, 'seats', `roster of ${chatId}`).map((seat): RosterSeat => {
        if (!Array.isArray(seat) || typeof seat[0] !== 'string' || typeof seat[2] !== 'string') throw new Error(`roster of ${chatId} has a malformed seat`)
        const [user_id, role, type, listenMode] = seat
        return { user_id, role: (role ?? null) as GroupMemberRole | null, type, listen_mode: typeof listenMode === 'string' ? listenMode : null }
      }),
    }
  })
  return { rooms, people: readPeople(list(answer, 'people', 'list_rosters'), rooms.flatMap(room => room.seats.map(seat => seat.user_id)), 'list_rosters') }
}
