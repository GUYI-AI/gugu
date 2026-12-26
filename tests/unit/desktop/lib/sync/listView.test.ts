// @vitest-environment node
import { expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { createCellTable } from '../../../../../apps/desktop/src/lib/sync/cells'
import type { ListRow, Preview } from '@gugu/core/shared/chat-list/conversation'
import { createListView } from '../../../../../apps/desktop/src/lib/sync/listView'
import { readMyList } from '../../../../../apps/desktop/src/lib/sync/listAnswers'
import { createServer, ME } from './server'

/** The list as it is drawn from what my_list answered, each row first changed by `edit`. */
async function drawn(edit: (row: ListRow) => void = () => undefined) {
  const server = createServer(), table = createCellTable(ME), published: ChatItem[][] = []
  server.add('d', 'dm'); server.add('g', 'group'); server.add('g/t', 'topic', 'g')
  for (const id of ['d', 'g', 'g/t']) server.message(id, 'ann', false)
  const { rows } = readMyList(server.myList(null))
  rows.forEach(edit)
  const view = createListView({ table, quote: async previews => previews.map(() => null), publish: next => published.push(next), store: () => undefined, keeps: () => false })
  table.write([{ kind: 'read', asked: null, rows, sent: table.send() }])
  await Promise.resolve()
  return { table, view, published, row: (id: string) => view.rows().find(row => row.id === id)! }
}
const own = (at: string | null) => (row: ListRow): void => { row.seat = { ...row.seat, activity: { at, revision: '1' } } }

it('keeps an unread snapshot apart from later visible sends and drops it when read', async () => {
  const { table, row } = await drawn(each => { if (each.id === 'g') each.latest_seq = 4 })
  const first = { chatId: 'g', first: 1, through: 4, live: [] }
  expect(row('g').unread_span).toEqual(first)
  expect(row('d').unread_span).toBeUndefined()
  for (const seq of [5, 6, 9, 10]) {
    table.write([{ kind: 'message', id: 'g', message: { id: 'm' + seq, seq, head_seq: seq, mine: seq === 9,
      call: null, whisper: false, send_group_id: seq <= 6 ? 'pair' : null, preview: null } }])
  }
  await Promise.resolve()
  expect(row('g').unread_span).toEqual({ ...first, live: ['pair', 'pair', null] })
  table.write([{ kind: 'read-here', id: 'g', seq: 6 }])
  await Promise.resolve()
  expect(row('g').unread_span?.live).toEqual([null])
  table.write([{ kind: 'read-here', id: 'g', seq: 10 }])
  await Promise.resolve()
  expect(row('g').unread_span).toBeUndefined()
})

it('a single known unread in the snapshot needs no page read, even for a topic', async () => {
  const { row } = await drawn()
  expect(row('g/t').unread_span).toEqual({ chatId: 'g/t', first: 1, through: 0, live: [null] })
})

it('my own turn with my agent later than the last message: its time, and no words', async () => {
  const { row } = await drawn(own('2099-01-01T00:00:00.000Z'))
  expect(row('d')).toMatchObject({ last_message_at: '2099-01-01T00:00:00.000Z', native_personal_activity_at: '2099-01-01T00:00:00.000Z', last_message_preview: null, last_message_notice: null })
})

it.each([
  { later: false, preview: 'visible preview', size: 2 },
  { later: true, preview: null, size: null },
])('only strictly newer personal activity clears the words and group size (later: $later)', async ({ later, preview, size }) => {
  const at = '2026-01-01T00:00:00.001Z'
  const { row } = await drawn(each => {
    own(at)(each)
    each.preview = { ...each.preview!, created_at: later ? '2026-01-01T00:00:00.000Z' : at, preview: 'visible preview', send_group_size: 2 }
  })
  expect(row('d')).toMatchObject({ last_message_at: at, last_message_preview: preview, last_message_send_group_size: size })
})

it('personal activity supplies the time when there is no visible message', async () => {
  const at = '2026-01-01T00:00:00.000Z'
  const { row } = await drawn(each => { own(at)(each); each.preview = null; each.first_unread = null })
  expect(row('d')).toMatchObject({ last_message_at: at, last_message_preview: null, last_message_send_group_size: null })
})

it('earlier than it, or none: the last message', async () => {
  for (const at of ['2001-01-01T00:00:00.000Z', null]) {
    const { row } = await drawn(own(at))
    expect(row('d').last_message_preview).toMatch(/^m\d/)
    expect(row('d').last_message_at).not.toBe(at)
  }
})

it('no last message at all: no time, no words, and the row is still there', async () => {
  const { row } = await drawn((each) => { each.preview = null; each.first_unread = null })
  expect(row('g')).toMatchObject({ last_message_at: null, last_message_preview: null, first_unread: null, calls: 0 })
})

it('a message my agent has not taken yet is not the last one shown', async () => {
  const { row } = await drawn((each) => { each.preview = { ...each.preview!, content_type: 'system', sender_user_id: 'agent', client_message_id: `turn-failure:${each.preview!.id}:undelivered` } as unknown as Preview })
  expect(row('d')).toMatchObject({ last_message_preview: null, last_message_notice: null })
})

it.each([
  ['a sticker', { content_type: 'attachment', is_sticker: true }, true],
  ['a file that is no sticker', { content_type: 'attachment', is_sticker: false }, undefined],
  ['an answer from a backend without the marker', { content_type: 'attachment' }, undefined],
] as const)('the last message is %s: marked so (#5251)', async (_case, marker, expected) => {
  const { row } = await drawn((each) => { each.preview = { ...each.preview!, preview: 'sticker.webp', ...marker } })
  expect(row('d').last_message_preview).toBe('sticker.webp')
  expect(row('d').last_message_is_sticker).toBe(expected)
})

it('a sticker my own later turn hides is not marked; the latest call carries its own marker; the next message takes it away (#5251)', async () => {
  const later = await drawn((each) => { own('2099-01-01T00:00:00.000Z')(each); each.preview = { ...each.preview!, is_sticker: true } })
  expect(later.row('d').last_message_is_sticker).toBeUndefined()
  const { table, row } = await drawn((each) => {
    each.preview = { ...each.preview!, is_sticker: true }
    each.latest_call = { ...each.preview, preview: 'note.webp' }
  })
  expect(row('d')).toMatchObject({ last_message_is_sticker: true, latest_call: { preview: 'note.webp', is_sticker: true } })
  table.write([{ kind: 'message', id: 'd', message: { id: 'late', seq: 9, head_seq: null, mine: false, call: null, whisper: false, send_group_id: null,
    preview: { id: 'late', seq: 9, created_at: '2099-01-01T00:00:00.000Z', preview: 'words' } } }])
  await Promise.resolve()
  expect(row('d').last_message_preview).toBe('words')
  expect(row('d').last_message_is_sticker).toBeUndefined()
})

it('in the order of their last activity; a row nothing happened to stays the object it was', async () => {
  const { table, view, published, row } = await drawn()
  const before = row('g')
  table.write([{ kind: 'message', id: 'd', message: { id: 'late', seq: 2, head_seq: null, mine: false, call: 'peer', whisper: false, send_group_id: null,
    preview: { id: 'late', seq: 2, created_at: '2099-01-01T00:00:00.000Z', preview: 'late' } } }])
  await Promise.resolve()
  expect(view.rows()[0]).toMatchObject({ id: 'd', last_message_preview: 'late', calls: expect.any(Number) })
  expect(row('g')).toBe(before)
  const times = published.length
  table.write([{ kind: 'doubt', id: 'g', head_seq: 99 }])
  await Promise.resolve()
  expect(published).toHaveLength(times)
})

it('is stored as cells with my name for it; one out of my list goes from the disk, unless it is still to be asked about', async () => {
  const server = createServer(), table = createCellTable(ME), store = vi.fn()
  server.add('g', 'group'); server.add('h', 'group')
  createListView({ table, quote: async () => [], publish: () => undefined, store, keeps: id => id === 'h' })
  table.write([{ kind: 'read', asked: null, rows: readMyList(server.myList(null)).rows, sent: table.send() }, { kind: 'fact', key: 'alias:group:g', value: 'Mine' }])
  await Promise.resolve()
  expect(store.mock.lastCall![0].get('g')).toMatchObject({ value: { id: 'g' }, alias: 'Mine' })
  table.write(['g', 'h'].map(id => ({ kind: 'out', id, list_v: '99', reason: 'left' })))
  await Promise.resolve()
  expect(store.mock.lastCall![0].get('g')).toBeNull()
  expect(store.mock.lastCall![0].get('h')).toMatchObject({ value: { id: 'h' } })
})
