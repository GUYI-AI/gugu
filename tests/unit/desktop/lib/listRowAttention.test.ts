// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { applyAttention, CALL_STOPS_MAX, callStops, type AttentionEvent } from '../../../../apps/desktop/src/lib/listRowAttention'
import type { LineValue } from '../../../../apps/desktop/src/lib/chatProjectionAlgebra'

// One event per message per person: a head (whom it calls in `calls`), or in a direct conversation a call or a head.
const message = (seq: number, extra: Partial<AttentionEvent> = {}): AttentionEvent =>
  ({ order: seq, seq, message_id: `m${seq}`, mine: false, call: null, ...extra })
const at = (seq: number) => ({ message_id: `m${seq}`, seq })
// The first call, with the @ stops after it (first_call.seqs).
const call = (seq: number, ...later: number[]) => ({ ...at(seq), seqs: [seq, ...later] })
const unread = (fields: Partial<LineValue>) => {
  const { first_unread = null, calls = 0, first_call = null } = fields
  return { first_unread, calls, first_call }
}
const run = (start: LineValue, events: AttentionEvent[]) => events.reduce(applyAttention, start)
// A read as list_rows gives it: the three fields as of latest_seq, the mark there.
const read = (latest: number, fields: Partial<LineValue> = {}): LineValue =>
  ({ chat_id: 'c', preview: null, latest_seq: latest, first_unread: null, calls: 0, first_call: null, order: latest, seen_seq: latest, origin: 'read', ...fields })
const nothing = read(4)

describe('a list row\'s unread between two reads (replayable)', () => {
  it.each<[string, LineValue, AttentionEvent[], ReturnType<typeof unread>]>([
    ['read, then a message: it is unread', nothing, [message(5)], unread({ first_unread: at(5) })],
    ['a message naming me: unread, one call, the first call', nothing, [message(5, { call: 'explicit' })], unread({ first_unread: at(5), calls: 1, first_call: call(5) })],
    ['the same message twice: counted once', nothing, [message(5, { call: 'explicit' }), message(5, { call: 'explicit' })], unread({ first_unread: at(5), calls: 1, first_call: call(5) })],
    ['my own message: not unread', nothing, [message(5, { mine: true })], unread({})],
    ['a message of mine that calls everyone: nothing', nothing, [message(5, { mine: true, call: 'explicit' })], unread({})],
    ['the first unread and first call stay the earliest; the later call is its next stop', nothing, [message(5, { call: 'explicit' }), message(6, { call: 'explicit' })], unread({ first_unread: at(5), calls: 2, first_call: call(5, 6) })],
    // A direct conversation: each message of the other side comes as one call by peer, and nothing else.
    ['a direct message, only its call: unread and counted', nothing, [message(5, { call: 'peer' })], unread({ first_unread: at(5), calls: 1 })],
    ['a peer call is never the first call; a later explicit one is', nothing, [message(5, { call: 'peer' }), message(6, { call: 'explicit' })], unread({ first_unread: at(5), calls: 2, first_call: call(6) })],
    // Out of order: the smaller one is dropped on purpose; the next read restores it.
    ['two messages out of order: the late smaller one is dropped (next read corrects)', nothing, [message(7, { call: 'explicit' }), message(6, { call: 'explicit' })], unread({ first_unread: at(7), calls: 1, first_call: call(7) })],
  ])('%s', (_name, start, events, expected) => {
    expect(unread(run(start, events))).toEqual(expected)
  })

  it('an event the read already counted is dropped: event before read', () => {
    const afterRead = read(5, { first_unread: at(5), calls: 1, first_call: at(5) })
    expect(unread(run(afterRead, [message(5, { call: 'explicit' })]))).toEqual(unread({ first_unread: at(5), calls: 1, first_call: at(5) }))
  })

  it('read before event: an event past the read is applied on top of it', () => {
    const afterRead = read(4, { first_unread: at(3), calls: 1, first_call: at(3) })
    expect(unread(run(afterRead, [message(5, { call: 'explicit' })]))).toEqual(unread({ first_unread: at(3), calls: 2, first_call: call(3, 5) }))
  })

  it('a value from events is as of the event\'s number; nothing new leaves the row as it was', () => {
    const after = applyAttention(nothing, message(5))
    expect(after).toMatchObject({ order: 5, seen_seq: 5, origin: 'event' })
    expect(applyAttention(after, message(5))).toBe(after)
  })

  it('a live explicit call joins the read\'s stops in order; a peer call does not, and a repeat is not a second stop', () => {
    const afterRead = read(10, { first_unread: at(3), calls: 2, first_call: call(3, 8) })
    const after = run(afterRead, [message(11, { call: 'peer' }), message(12, { call: 'explicit' }), message(12, { call: 'explicit' }), message(14, { call: 'explicit' })])
    expect(after.first_call).toEqual(call(3, 8, 12, 14))
    expect(after.calls).toBe(5)
  })

  it('stops stay at the cap of 99 while calls keeps counting', () => {
    const full = Array.from({ length: CALL_STOPS_MAX }, (_, i) => i + 1)
    const afterRead = read(200, { first_unread: at(1), calls: 105, first_call: { ...at(1), seqs: full } })
    const after = applyAttention(afterRead, message(201, { call: 'explicit' }))
    expect(after.first_call?.seqs).toEqual(full)
    expect(after.calls).toBe(106)
  })

  it('a row without seqs (an older backend or cache) stops at its first call', () => {
    expect(callStops(at(4))).toEqual([4])
    expect(callStops(null)).toEqual([])
  })
})
