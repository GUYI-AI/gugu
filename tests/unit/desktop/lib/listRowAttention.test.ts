// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { applyAttention, type AttentionEvent } from '../../../../apps/desktop/src/lib/listRowAttention'
import type { LineValue } from '../../../../apps/desktop/src/lib/chatProjectionAlgebra'

const news = (seq: number, extra: Partial<Extract<AttentionEvent, { kind: 'news' }>> = {}): AttentionEvent =>
  ({ kind: 'news', order: seq, seq, message_id: `m${seq}`, mine: false, to_all: false, ...extra })
const call = (seq: number, explicit = true): AttentionEvent => ({ kind: 'call', order: seq, seq, message_id: `m${seq}`, explicit })
const at = (seq: number) => ({ message_id: `m${seq}`, seq })
const unread = (fields: Partial<LineValue>) => {
  const { first_unread = null, calls = 0, first_call = null } = fields
  return { first_unread, calls, first_call }
}
const run = (start: LineValue, events: AttentionEvent[]) => events.reduce(applyAttention, start)
// A read as list_rows gives it: the three fields as of latest_seq, both marks there.
const read = (latest: number, fields: Partial<LineValue> = {}): LineValue =>
  ({ chat_id: 'c', preview: null, latest_seq: latest, first_unread: null, calls: 0, first_call: null, order: latest, news_seq: latest, call_seq: latest, origin: 'read', channel_v: 1, ...fields })
const nothing = read(4)

describe('a list row\'s unread between two reads (replayable)', () => {
  it.each<[string, LineValue, AttentionEvent[], ReturnType<typeof unread>]>([
    ['read, then a message: it is unread', nothing, [news(5)], unread({ first_unread: at(5) })],
    ['read, then a message naming me (head and call): unread, one call', nothing, [news(5), call(5)], unread({ first_unread: at(5), calls: 1, first_call: at(5) })],
    ['the call before its head: the same', nothing, [call(5), news(5)], unread({ first_unread: at(5), calls: 1, first_call: at(5) })],
    ['the same event twice: counted once', nothing, [news(5), call(5), news(5), call(5)], unread({ first_unread: at(5), calls: 1, first_call: at(5) })],
    ['my own message: not unread', nothing, [news(5, { mine: true })], unread({})],
    ['@all from someone else: unread and a call', nothing, [news(5, { to_all: true })], unread({ first_unread: at(5), calls: 1, first_call: at(5) })],
    ['@all of mine: nothing', nothing, [news(5, { to_all: true, mine: true })], unread({})],
    ['the first unread and first call stay the earliest', nothing, [news(5), call(5), news(6), call(6)], unread({ first_unread: at(5), calls: 2, first_call: at(5) })],
    // Out of order within one kind: the smaller one is dropped on purpose; the next read restores it.
    ['two calls out of order: the late smaller one is dropped (next read corrects)', nothing, [call(7), call(6)], unread({ first_unread: at(7), calls: 1, first_call: at(7) })],
    // A direct conversation: each message of the other side comes as one call (reason peer), and nothing else.
    ['a direct message, only its call: unread and counted', nothing, [call(5, false)], unread({ first_unread: at(5), calls: 1 })],
    ['a peer call is never the first call; a later explicit one is', nothing, [call(5, false), call(6)], unread({ first_unread: at(5), calls: 2, first_call: at(6) })],
  ])('%s', (_name, start, events, expected) => {
    expect(unread(run(start, events))).toEqual(expected)
  })

  it('an event the read already counted is dropped: event before read', () => {
    // The event for seq 5 arrived, then a read taken at latest_seq 5 that already counts it replaces the row.
    const afterRead = read(5, { first_unread: at(5), calls: 1, first_call: at(5) })
    expect(unread(run(afterRead, [news(5), call(5)]))).toEqual(unread({ first_unread: at(5), calls: 1, first_call: at(5) }))
  })

  it('read before event: an event past the read is applied on top of it', () => {
    const afterRead = read(4, { first_unread: at(3), calls: 1, first_call: at(3) })
    expect(unread(run(afterRead, [news(5), call(5)]))).toEqual(unread({ first_unread: at(3), calls: 2, first_call: at(3) }))
  })
  it('a value from events is as of the event\'s number; nothing new leaves the row as it was', () => {
    const after = applyAttention(nothing, news(5))
    expect(after).toMatchObject({ order: 5, origin: 'event' })
    expect(applyAttention(after, news(5))).toBe(after)
  })
})
