// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readMyList, readRosters } from '../../../../../apps/desktop/src/lib/sync/listAnswers'
import { doubtOf, readHeadEvent, readUserEvent } from '../../../../../apps/desktop/src/lib/sync/listEvents'
import { createServer, ME } from './server'

const server = createServer()
const [joined] = server.add('dm', 'dm')
const group = server.add('g', 'group')[0]!
const answer = server.myList(null)

describe('an answer counts only when it is whole', () => {
  it.each<[string, unknown]>([
    ['no body', null], ['an empty object', {}], ['rows without saying it is whole', { ...answer, complete: undefined }],
    ['a group row without its head number', { ...answer, rows: answer.rows.map(row => ({ ...row, head_seq: undefined })) }],
    ['a list_v that lost its digits', { ...answer, rows: answer.rows.map(row => ({ ...row, list_v: 1 })) }],
  ])('my_list: %s is a failed read', (_name, data) => { expect(() => readMyList(data)).toThrow() })
  it.each([
    [{ calls: undefined }, /calls/],
    [{ latest_seq: undefined }, /latest_seq/],
    [{ first_unread: { message_id: 'm3', seq: null } }, /first_unread/],
  ] as const)('refuses a malformed list row: %o', (bad, field) => {
    expect(() => readMyList({ ...answer, rows: [{ ...answer.rows[0], ...bad }] })).toThrow(field)
  })
  it('my_list: reads its rows', () => { expect(readMyList(answer).rows.map(row => row.id)).toEqual(['dm', 'g']) })
  it('somebody it names without their person, or with a malformed one: the answer counts, and says who', () => {
    expect(readMyList({ ...answer, people: [] })).toMatchObject({ rows: [{ id: 'dm' }, { id: 'g' }], people: [], unnamed: ['peer-of-dm'] })
    expect(readMyList({ ...answer, people: [{ id: 'peer-of-dm', type: 'human', display_name: ' ' }] }).unnamed).toEqual(['peer-of-dm'])
    expect(readMyList(answer).unnamed).toEqual([])
  })
  it('list_rosters: a room cut short fails the read', () => {
    const room = { chat_id: 'g', complete: true, roster_v: 2, seats: [['u', 'owner', 'human', null, null, 0, 0]] }
    const people = [{ id: 'u', type: 'human', display_name: 'U' }]
    expect(readRosters({ complete: true, rooms: [room], people }).rooms[0]).toMatchObject({ chat_id: 'g', v: 2, seats: [{ user_id: 'u', role: 'owner' }] })
    expect(() => readRosters({ complete: true, rooms: [{ ...room, complete: false }], people })).toThrow()
    expect(readRosters({ complete: true, rooms: [room], people: [] })).toMatchObject({ rooms: [{ chat_id: 'g' }], unnamed: ['u'] })
  })
  // gugu-supabase #659 and the backfill: a seat's join point and read, as open_chat's reads. Every seat has both (a seat
  // taken before join points were kept has 0); one without them, or with a malformed one, fails the read.
  it('list_rosters: a seat with its join point and read; one without them fails the read', () => {
    const seats = (...seat: unknown[][]) => readRosters({ complete: true, rooms: [{ chat_id: 'g', complete: true, roster_v: 2, seats: seat }], people: [] }).rooms[0]!.seats
    expect(seats(['u', 'member', 'human', null, 'T', 7, 9])).toEqual([
      { user_id: 'u', role: 'member', type: 'human', listen_mode: null, joined_at: 'T', joined_seq: 7, last_read_seq: 9 }])
    expect(seats(['u', 'member', 'human', null, 'T', 0, 0])[0]).toMatchObject({ joined_seq: 0, last_read_seq: 0 })
    for (const bad of [['u', 'member', 'human', null, 'T'], ['u', 'member', 'human', null, 'T', null, 4], ['u', 'member', 'human', null, 'T', '7', 9], ['u', 'member', 'human', null, 'T', 7, null], ['u', 'member', 'human', null, 'T', 1.5, 9]])
      expect(() => seats(bad), 'said with the room and the seat').toThrow('roster of g has a seat without its join point and read: u')
  })
})

describe('events', () => {
  it.each(['left', 'removed', 'archived', 'closed', 'offline'])('list %s keeps its reason', kind => {
    expect(readUserEvent('list', { chat_id: 'dm', kind, list_v: '7' }, ME).changes).toEqual([{ kind: 'out', id: 'dm', list_v: '7', reason: kind }])
  })
  it('a carried row is written as it came; one left out is read', () => {
    expect(readUserEvent('list', joined!.payload, ME).changes[0]).toMatchObject({ kind: 'row', row: { id: 'dm' } })
    expect(readUserEvent('row', { chat_id: 'dm', list_v: '9', read: true }, ME).changes).toEqual([{ kind: 'sought', ids: ['dm'], list_v: '9' }])
    expect(readUserEvent('row', { chat_id: 'dm', list_v: '9' }, ME).changes).toEqual([{ kind: 'out', id: 'dm', list_v: '9', reason: 'unlisted' }])
  })
  it.each([
    [{ preview: undefined }, /preview/],
    [{ reason: undefined }, /reason/],
    [{ reason: 'vibes' }, /unknown reason/],
  ] as const)('refuses a malformed user call: %o', (bad, field) => {
    const call = server.message('dm', 'other', true)[0]!.payload
    expect(readUserEvent('call', call, ME).changes[0]).toMatchObject({ kind: 'message' })
    expect(() => readUserEvent('call', { ...call, ...bad }, ME)).toThrow(field)
  })
  it('a whisper to me is unread but never the last message shown', () => {
    const [, whisper] = [server.message('g', 'other', false), server.message('g', 'other', true, true)[0]!]
    expect(readUserEvent('call', whisper.payload, ME).changes[0]).toMatchObject({ kind: 'message', message: { whisper: true, call: 'explicit' } })
  })
  it.each<[string, () => unknown]>([
    ['an unknown list kind', () => readUserEvent('list', { chat_id: 'dm', kind: 'vanished', list_v: '1' }, ME)],
    ['a joined with neither a row nor read', () => readUserEvent('list', { chat_id: 'dm', kind: 'joined', list_v: '1' }, ME)],
    ['a row of another conversation', () => readUserEvent('row', { ...joined!.payload, chat_id: 'g' }, ME)],
    ['a head of another group', () => readHeadEvent('other', 'head', { chat_id: 'g', head_seq: 1 }, ME)],
    ['a head that does not say whom it calls', () => readHeadEvent('g', 'head', { ...server.message('g', 'other', false)[0]!.payload, calls: undefined }, ME)],
    ['an unknown event', () => readUserEvent('news', { chat_id: 'dm' }, ME)],
  ])('refuses %s', (_name, read) => { expect(read).toThrow() })
  it('a refused event puts in doubt what it names, and the whole list when it names nothing', () => {
    expect(doubtOf({ topic_id: 't' }, 'g')).toEqual({ kind: 'sought', ids: ['g', 't'] })
    expect(doubtOf(group.payload, null)).toEqual({ kind: 'sought', ids: ['g'] })
    expect(doubtOf('broken', null)).toBeNull()
  })
})
