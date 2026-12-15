// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { BEHIND_GRACE_MS, COPY_REREADS, SEND_HOLD_MS, attachConversationChannel, attachMyCopies, conversationBehind, conversationOpened, conversationRoster, heldConversationEv, readConversationEvent, readMyCopy } = await import('../../../../apps/desktop/src/lib/conversationChannel')
const { createClock } = await import('../../../../apps/desktop/src/lib/connection/clock')
type Connection = Parameters<typeof attachConversationChannel>[2]
type Ports = Parameters<typeof attachConversationChannel>[3]

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const CHAT = 'chat-1'
// Rows as chat.message_row gives them (aa5b596 channel samples).
const row = (seq: number, ev: number, extra: Record<string, unknown> = {}) => ({
  ev, id: `m-${seq}`, seq, chat_id: CHAT, content: `message ${seq}`, via_app: null, edited_at: null, reactions: [],
  created_at: '2026-11-29T10:27:54.280742+00:00', deleted_at: null, deliveries: [], is_whisper: false, annotations: null,
  to_user_ids: ['*'], via_webhook: null, agent_sender: null, content_type: 'text', file_blob_id: null, file_item_id: null, retracted_at: null, file_metadata: null, send_group_id: null, sent_by_agent: false, is_thread_root: false,
  sender_user_id: A, thread_root_id: null, delivery_blocks: [], send_group_size: null, reply_to_content: null, via_webhook_name: null,
  client_message_id: null, reply_to_message_id: null, reply_to_sender_user_id: null, forwarded_from_message_id: null, ...extra,
})
const message = (seq: number, ev: number, extra: Record<string, unknown> = {}) => ({ ev, id: `rt-${ev}`, row: row(seq, ev, extra) })
const ROOM = { roster: 3, settings: 1, tasks: 1, announcements: 0 }

/** The channels as a conversation meets them: what it listens to, whether a channel stands, and a wave of joins answered. */
function topicBus() {
  type Listening = { topic: string; event: string; onEvent: (payload: unknown, event: string) => void; onState?: (state: 'stood' | 'fell') => void }
  const listening = new Set<Listening>(), standing = new Set<string>(), waves = new Set<(topics: readonly string[]) => void>()
  const listen = (topic: string, event: string, onEvent: Listening['onEvent'], onState?: Listening['onState']) => {
    const one = { topic, event, onEvent, onState }
    listening.add(one)
    return () => { listening.delete(one) }
  }
  const on = (topic: string) => [...listening].filter(one => one.topic === topic)
  return {
    listen: listen as Connection['listen'],
    stands: (topic: string) => standing.has(topic),
    onSettled: (listener: (topics: readonly string[]) => void) => { waves.add(listener); return () => { waves.delete(listener) } },
    emit: (topic: string, event: string, payload: unknown) => { for (const one of on(topic)) if (one.event === '*' || one.event === event) one.onEvent(payload, event) },
    /** The channel's join is answered, alone: after a fall, when it stood. */
    stood: (topic: string) => {
      if (standing.delete(topic)) for (const { onState } of on(topic)) onState?.('fell')
      standing.add(topic)
      for (const { onState } of on(topic)) onState?.('stood')
    },
    /** The last join of a wave is answered. */
    settled: (topic: string) => { for (const wave of waves) wave([topic]) },
    topics: () => [...listening].map(one => `${one.topic}|${one.event}`), waves,
  }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

/** `down`: opened while the link is down, so its first read is not answered and the next waits for a return or the wave holding its channel. */
function rig(opened = { ev: 5, room: ROOM }, since: Ports['eventsSince'] = async () => ({ events: [], truncated: false }), { down = false } = {}) {
  const bus = topicBus(), topic = `chat:${CHAT}`
  const landed: Array<{ from: number; to: number; evs: number[] }> = []
  const wakes = new Set<() => void>()
  const ports = {
    open: vi.fn(async () => { if (down && ports.open.mock.calls.length === 1) throw new Error('offline'); return opened }),
    land: vi.fn(async (span: Parameters<Ports['land']>[0]) => { landed.push({ from: span.from, to: span.to, evs: span.events.map(event => event.ev) }) }),
    eventsSince: vi.fn(since),
    read: vi.fn(), room: vi.fn(), failed: vi.fn(), current: vi.fn(),
  }
  const link = { breaks: () => 0, onLook: (listener: () => void) => { wakes.add(listener); return () => { wakes.delete(listener) } } }
  const { stop, reopen } = attachConversationChannel(CHAT, B, { ...bus, link, clock: createClock(() => !down) }, ports)
  return { bus, ports, landed, stop, reopen, wakes, wake: () => { for (const listener of wakes) listener() },
    join: () => bus.stood(topic), answer: bus.settled, subscribed: () => { bus.stood(topic); bus.settled(topic) },
    emit: (event: string, payload: unknown) => bus.emit(topic, event, payload) }
}

describe('roster deltas (@@@roster-delta)', () => {
  const came = (id: string, read = 0, joined: number | null = 9) => ({ user_id: id, type: 'human', left: false, role: 'member', listen_mode: 'active', last_read_seq: read, joined_seq: joined })
  const left = (id: string) => ({ user_id: id, type: 'human', left: true })

  it('reads a seat that came (its read, where it joined) and one that left', () => {
    expect(readConversationEvent(CHAT, 'room', { kind: 'roster', v: 4, seats: [{ ...came(A, 2, 7), joined_at: 'T', person: { display_name: 'Ann' } }, left(B)] }, B)).toEqual({ kind: 'room', room: 'roster', v: 4,
      seats: [{ user_id: A, left: false, last_read_seq: 2, joined_seq: 7, type: 'human', role: 'member', listen_mode: 'active', joined_at: 'T', person: { display_name: 'Ann' } },
        { user_id: B, left: true, last_read_seq: 0, joined_seq: null, type: 'human', role: null, listen_mode: null, joined_at: null, person: null }] })
    expect(readConversationEvent(CHAT, 'room', { kind: 'roster', v: 4, seats: [came(A, 0, null)] }, B)).toMatchObject({ seats: [{ joined_seq: null }] })
    expect(readConversationEvent(CHAT, 'room', { kind: 'roster', v: 4 }, B)).toEqual({ kind: 'room', room: 'roster', v: 4 })
    expect(() => readConversationEvent(CHAT, 'room', { kind: 'roster', v: 4, seats: [{ user_id: A }] }, B)).toThrow('seat')
  })

  it('the next version with its seats is applied as it comes, with no read; an older one is dropped', async () => {
    const r = rig()
    r.subscribed(); await settle()
    r.emit('room', { kind: 'roster', v: 4, seats: [came(A)] })
    r.emit('room', { kind: 'roster', v: 4, seats: [came(A)] })
    r.emit('room', { kind: 'roster', v: 5, seats: [] })
    r.emit('room', { kind: 'roster', v: 3, seats: [left(A)] })
    await settle()
    expect(r.ports.room.mock.calls).toEqual([['roster', 4, [expect.objectContaining({ user_id: A, left: false, last_read_seq: 0, joined_seq: 9 })]], ['roster', 5, []]])
    expect(r.ports.open).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a skipped version', { kind: 'roster', v: 5, seats: [] }],
    ['no seats (too many to carry)', { kind: 'roster', v: 4 }],
  ])('%s is read once, and the answer is the next base', async (_case, event) => {
    let roster = 3
    const r = rig()
    r.ports.open.mockImplementation(async () => ({ ev: 5, room: { ...ROOM, roster } }))
    r.subscribed(); await settle()
    roster = event.v
    r.emit('room', event); await settle()
    expect(r.ports.room.mock.calls).toEqual([['roster', event.v, undefined]])
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    r.emit('room', { kind: 'roster', v: event.v + 1, seats: [left(A)] }); await settle()
    expect(r.ports.room.mock.calls.at(-1)).toEqual(['roster', event.v + 1, [expect.objectContaining({ user_id: A, left: true })]])
    expect(r.ports.open).toHaveBeenCalledTimes(2)
  })

  it('a return finds what moved while the link was down from the versions events_since answers', async () => {
    const answers = [{ events: [], truncated: false, room: ROOM }, { events: [], truncated: false, room: { ...ROOM, roster: 4, tasks: 2 } }]
    const r = rig(undefined, async () => answers.shift()!)
    r.subscribed(); await settle()
    r.wake(); await settle()
    expect(r.ports.eventsSince).toHaveBeenCalledTimes(1)
    expect(r.ports.room).not.toHaveBeenCalled()
    expect(r.ports.open).toHaveBeenCalledTimes(1)
    r.ports.open.mockResolvedValue({ ev: 5, room: { ...ROOM, roster: 4 } }) // the repair answers at the roster it was asked for
    r.wake(); await settle()
    expect(r.ports.room.mock.calls).toEqual([['roster', 4, undefined], ['tasks', 2, undefined]])
    expect(r.ports.open).toHaveBeenCalledTimes(2)
  })
})

// A roster its answer cannot carry on from (no seats, a skipped version) is a barrier: what came after it, reads too, waits
// in order for the next answer (Q1283).
describe('falling behind again while an answer replays (@@@roster-delta)', () => {
  const came = (id: string) => ({ user_id: id, type: 'human', left: false, role: 'member', listen_mode: 'active', last_read_seq: 0, joined_seq: 9 })
  /** A rig whose opens answer only when told, at the roster version given then. */
  function held() {
    const answers: Array<{ resolve: (roster: number) => void; reject: (error: Error) => void }> = []
    const r = rig()
    r.ports.open.mockImplementation(() => new Promise((resolve, reject) => answers.push({ resolve: roster => resolve({ ev: 5, room: { ...ROOM, roster } }), reject })))
    return { r, answer: async (roster: number) => { answers.shift()!.resolve(roster); await settle(); await settle() },
      fail: async () => { answers.shift()!.reject(new Error('down')); await settle(); await settle() } }
  }

  it.each([
    ['without seats', { kind: 'roster', v: 4 }],
    ['skipped', { kind: 'roster', v: 5, seats: [came(A)] }],
  ])('a roster %s met while replaying stops the replay: the reads after it wait for the next answer', async (_case, event) => {
    const { r, answer } = held()
    r.subscribed(); await settle()
    r.emit('room', event)
    r.emit('read', { user_id: A, last_read_seq: 7 })
    await answer(3)
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    expect(r.ports.read).not.toHaveBeenCalled()
    await answer(event.v)
    expect(r.ports.read.mock.calls).toEqual([[A, 7]])
  })

  it('two rosters without seats in a row: what came waits until an answer reaches the newest known (@@@caught-up)', async () => {
    const { r, answer } = held()
    r.subscribed(); await settle()
    r.emit('room', { kind: 'roster', v: 4 })
    r.emit('read', { user_id: A, last_read_seq: 7 })
    await answer(3)
    r.emit('room', { kind: 'roster', v: 5 })
    r.emit('read', { user_id: A, last_read_seq: 8 })
    await answer(4)
    expect(r.ports.read).not.toHaveBeenCalled() // v5 is known by then: v4's answer lets nothing go
    expect(r.ports.open).toHaveBeenCalledTimes(3)
    await answer(5)
    expect(r.ports.read.mock.calls).toEqual([[A, 7], [A, 8]])
  })

  it('a repair whose answer fails keeps what came for the retry', async () => {
    const { r, answer, fail } = held()
    r.subscribed(); await settle()
    r.emit('room', { kind: 'roster', v: 4 })
    r.emit('read', { user_id: A, last_read_seq: 7 })
    await answer(3)
    await fail()
    expect(r.ports.read).not.toHaveBeenCalled()
    await new Promise(resolve => setTimeout(resolve, 1_100)) // the retry clock's first step
    await answer(4)
    expect(r.ports.read.mock.calls).toEqual([[A, 7]])
  })

  it('a repair answered from before the roster that asked for it is not taken: read again on the clock, nothing replayed', async () => {
    const { r, answer } = held()
    r.subscribed(); await settle()
    await answer(3)
    r.emit('room', { kind: 'roster', v: 5 })
    r.emit('read', { user_id: A, last_read_seq: 8 })
    await settle()
    expect(r.ports.open.mock.calls.at(-1)).toEqual([5])
    await answer(3) // a replica behind: v3 < v5
    expect(r.ports.read).not.toHaveBeenCalled()
    expect(r.ports.failed).not.toHaveBeenCalled()
    await new Promise(resolve => setTimeout(resolve, 1_100)) // the retry clock's first step
    expect(r.ports.open).toHaveBeenCalledTimes(3)
    await answer(5)
    expect(r.ports.read.mock.calls).toEqual([[A, 8]])
  })

  it('any open asks for at least the roster already applied: a view change answered from before it is not taken (Q1304)', async () => {
    const { r, answer } = held()
    r.subscribed(); await settle()
    await answer(3)
    r.emit('room', { kind: 'roster', v: 4, seats: [came(A)] })
    r.reopen(); await settle()
    r.emit('read', { user_id: A, last_read_seq: 8 })
    expect(r.ports.open.mock.calls.at(-1)).toEqual([4])
    await answer(3)
    expect(r.ports.read).not.toHaveBeenCalled()
    await new Promise(resolve => setTimeout(resolve, 1_100))
    await answer(4)
    expect(r.ports.read.mock.calls).toEqual([[A, 8]])
  })

  // @@@caught-up (Q1317): what came is let go only once nothing newer is known than the answer and the seats after it.
  it('the account learns a newer roster while the open is out: the answer stands, what came stays kept, read again', async () => {
    const { r, answer } = held()
    let account = 3
    ;(r.ports as { floor?: () => number }).floor = () => account
    r.subscribed(); await settle()
    await answer(3)
    r.reopen(); await settle()
    account = 4 // the head channel said v4 while the open was out; the line's own event is late
    r.emit('read', { user_id: A, last_read_seq: 8 })
    await answer(3)
    expect(r.ports.read).not.toHaveBeenCalled()
    expect(r.ports.failed).not.toHaveBeenCalled()
    await new Promise(resolve => setTimeout(resolve, 1_100))
    await answer(4)
    expect(r.ports.read.mock.calls).toEqual([[A, 8]])
  })

  it('an answer and the seats after it in order reach what is known: let go at once, with no read', async () => {
    const { r, answer } = held()
    r.subscribed(); await settle()
    r.emit('room', { kind: 'roster', v: 4, seats: [came(A)] })
    r.emit('read', { user_id: A, last_read_seq: 8 })
    await answer(3)
    expect(r.ports.read.mock.calls).toEqual([[A, 8]])
    expect(r.ports.open).toHaveBeenCalledTimes(1)
  })

  it('a truncated events_since keeps the version it says: the reopen\'s older answer is not taken', async () => {
    const since = vi.fn(async () => ({ events: [], truncated: true, room: { ...ROOM, roster: 6 } }))
    const answers: Array<(roster: number) => void> = []
    const r = rig(undefined, since)
    r.ports.open.mockImplementation(() => new Promise(resolve => answers.push(roster => resolve({ ev: 5, room: { ...ROOM, roster } }))))
    r.subscribed(); await settle()
    answers.shift()!(3); await settle(); await settle()
    r.wake(); await settle(); await settle()
    expect(r.ports.room.mock.calls).toContainEqual(['roster', 6, undefined])
    expect(r.ports.open.mock.calls.at(-1)).toEqual([6])
    r.emit('read', { user_id: A, last_read_seq: 8 })
    answers.shift()!(4); await settle(); await settle()
    expect(r.ports.read).not.toHaveBeenCalled()
  })

  it('more than it keeps while an open is out: none of it is replayed, the conversation is read again', async () => {
    const { r, answer } = held()
    r.subscribed(); await settle()
    for (let seq = 1; seq <= 1_001; seq++) r.emit('read', { user_id: A, last_read_seq: seq })
    await answer(3)
    expect(r.ports.read).not.toHaveBeenCalled()
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    await answer(3)
    r.emit('read', { user_id: A, last_read_seq: 1_002 })
    expect(r.ports.read.mock.calls).toEqual([[A, 1_002]])
  })

  // Q1320 round 3: what a closed window's seed is labelled with. An answer not taken (past the bound) must not relabel it.
  it('the roster the members drawn are as of moves only with an answer taken or seats applied', async () => {
    const { r, answer } = held()
    r.subscribed(); await settle()
    await answer(3)
    expect(conversationRoster(B, CHAT)).toBe(3)
    r.emit('room', { kind: 'roster', v: 4, seats: [came(A)] }); await settle()
    expect(conversationRoster(B, CHAT)).toBe(4)
    r.reopen(); await settle()
    for (let seq = 1; seq <= 1_001; seq++) r.emit('read', { user_id: A, last_read_seq: seq })
    await answer(6)
    expect(conversationRoster(B, CHAT)).toBe(4)
    await answer(6)
    expect(conversationRoster(B, CHAT)).toBe(6)
  })

  it('a numbered gap filled by events_since also learns the roster moved', async () => {
    const r = rig(undefined, async () => ({ events: [6, 7].map(n => readConversationEvent(CHAT, 'message', message(n, n), B)) as never[], truncated: false, room: { ...ROOM, roster: 4 } }))
    r.subscribed(); await settle()
    r.emit('message', message(8, 8)); await settle(); await settle()
    expect(r.ports.room.mock.calls).toEqual([['roster', 4, undefined]])
    expect(r.ports.open).toHaveBeenCalledTimes(2)
  })
})

describe('a conversation\'s channel', () => {
  it('opened while the link is down: asks once, then reads once the wave holding its channel is answered, and lands each next event with no read', async () => {
    const r = rig(undefined, undefined, { down: true })
    expect(r.bus.topics()).toEqual([`chat:${CHAT}|*`])
    r.emit('message', message(6, 5))
    await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(1)
    expect(r.ports.failed).toHaveBeenCalledTimes(1)
    await new Promise(resolve => setTimeout(resolve, 1_100)) // the clock's first step: not while it is down
    expect(r.ports.open).toHaveBeenCalledTimes(1)
    r.emit('message', message(6, 5))
    r.subscribed()
    await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    // The event that arrived before the read is in it (ev 5 <= 5).
    expect(r.landed).toEqual([])
    r.emit('message', message(6, 6))
    r.emit('hidden', { ev: 7, seq: 7, id: 'x' })
    await settle()
    // Events that arrive together land as one span.
    expect(r.landed).toEqual([{ from: 5, to: 7, evs: [6, 7] }])
    expect(r.ports.eventsSince).not.toHaveBeenCalled()
    expect(r.ports.failed).toHaveBeenCalledTimes(1)
  })

  // gugu#4903 A send's rows are one transaction but one event each: landed one by one, the reader drew the first file
  // alone and redrew the album as the rest came. Its members wait for the rest of the send, briefly.
  it('lands a send of several files as one span, its first members waiting for the rest', async () => {
    const r = rig()
    r.subscribed(); await settle()
    const ofSend = { content_type: 'attachment', send_group_id: 'send-1', send_group_size: 3 }
    r.emit('message', message(6, 6))
    r.emit('message', message(7, 7, ofSend))
    await settle()
    // What came before the send lands; the send's first file waits.
    expect(r.landed).toEqual([{ from: 5, to: 6, evs: [6] }])
    expect(heldConversationEv(B, CHAT)).toBe(6)
    r.emit('message', message(8, 8, ofSend))
    await settle()
    expect(r.landed).toHaveLength(1)
    r.emit('message', message(9, 9, ofSend))
    await settle()
    expect(r.landed).toEqual([{ from: 5, to: 6, evs: [6] }, { from: 6, to: 9, evs: [7, 8, 9] }])
    r.stop()
  })

  it('a send written in parts, or a change to one of its rows, waits no longer than the hold', async () => {
    vi.useFakeTimers()
    try {
      const r = rig()
      r.subscribed(); await vi.advanceTimersByTimeAsync(0)
      r.emit('message', message(6, 6, { content_type: 'attachment', send_group_id: 'send-1', send_group_size: 3 }))
      await vi.advanceTimersByTimeAsync(SEND_HOLD_MS - 1)
      expect(r.landed).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(r.landed).toEqual([{ from: 5, to: 6, evs: [6] }])
      // A message of no send lands at once again.
      r.emit('message', message(7, 7))
      await vi.advanceTimersByTimeAsync(0)
      expect(r.landed.at(-1)).toEqual({ from: 6, to: 7, evs: [7] })
      r.stop()
    } finally { vi.useRealTimers() }
  })

  it('fills a gap in the numbers with events_since, then lands them in order', async () => {
    const numbered = [readConversationEvent(CHAT, 'hidden', { ev: 6, seq: 1 }, B), readConversationEvent(CHAT, 'message', message(2, 7), B)]
    const r = rig(undefined, async ev => ({ truncated: false, events: numbered.filter(event => 'ev' in event && event.ev > ev) as never }), { down: true })
    await settle()
    r.subscribed(); await settle()
    r.emit('message', message(3, 8))
    await settle()
    expect(r.ports.eventsSince).toHaveBeenCalledWith(5)
    expect(r.landed).toEqual([{ from: 5, to: 8, evs: [6, 7, 8] }])
  })

  it('past the limit of events_since, opens the conversation again', async () => {
    const opens = [{ ev: 5, room: ROOM }, { ev: 40, room: ROOM }]
    const r = rig(undefined, async () => ({ events: [], truncated: true }))
    r.ports.open.mockImplementation(async () => opens.shift()!)
    r.subscribed(); await settle()
    r.emit('message', message(30, 30))
    await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    expect(r.landed).toEqual([])
    r.emit('message', message(41, 41))
    await settle()
    expect(r.landed).toEqual([{ from: 40, to: 41, evs: [41] }])
  })

  it('after a reconnect, reads what it missed from the number it holds', async () => {
    const r = rig(undefined, async ev => ({ truncated: false, events: ev === 6
      ? [readConversationEvent(CHAT, 'message', message(7, 7), B) as never] : [] }))
    r.subscribed(); await settle()
    r.emit('message', message(6, 6)); await settle()
    r.subscribed(); await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(1)
    expect(r.ports.eventsSince).toHaveBeenCalledWith(6)
    expect(r.landed.map(span => span.evs)).toEqual([[6], [7]])
  })

  // SPEC §2.2: opening it is a read a person asked for: at once, not behind any join; the wave holding its channel then
  // reads what came between.
  it('opened with the link not down: reads at once, before any join is answered, then again at its wave', async () => {
    const r = rig()
    await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(1)
    expect(heldConversationEv(B, CHAT)).toBe(5)
    r.subscribed(); await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(1)
    expect(r.ports.eventsSince).toHaveBeenCalledWith(5)
    r.stop()
  })

  // The list's two moments, not triggers of its own: a join answer alone reads nothing; the wave holding it does.
  it('reads at the wave holding its channel and at coming back, not at its own join answer', async () => {
    const r = rig(undefined, undefined, { down: true })
    await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(1) // asked for, not answered
    r.join(); await settle()
    r.answer('chat:other'); await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(1)
    r.answer(`chat:${CHAT}`); await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    r.stop()
  })

  it('when the app wakes, reads what it missed without waiting for its channel to stand again', async () => {
    const r = rig(undefined, async ev => ({ truncated: false, events: ev === 5
      ? [readConversationEvent(CHAT, 'message', message(6, 6), B) as never] : [] }))
    r.subscribed(); await settle()
    r.wake(); await settle()
    expect(r.ports.eventsSince).toHaveBeenCalledWith(5)
    expect(r.landed.map(span => span.evs)).toEqual([[6]])
    // The channel standing again reads once more from the number now held, and finds nothing new.
    r.subscribed(); await settle()
    expect(r.ports.eventsSince).toHaveBeenLastCalledWith(6)
    expect(r.landed.map(span => span.evs)).toEqual([[6]])
    r.stop()
    expect(r.wakes.size).toBe(0)
    expect(r.bus.waves.size).toBe(0)
    expect(r.ports.failed).not.toHaveBeenCalled()
  })

  it('when the app wakes holding no number, opens the conversation without waiting for its channel', async () => {
    const opens = [{ ev: 5, room: ROOM }, { ev: 9, room: ROOM }]
    const r = rig(undefined, async ev => { if (ev === 5) throw new Error('offline'); return { truncated: false, events: [] } }, { down: true })
    await settle()
    r.ports.open.mockImplementation(async () => opens.shift()!)
    // Its first read was not answered: the wake opens it, and the channel standing later reads only what came between.
    r.wake(); await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    r.subscribed(); await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    expect(r.ports.eventsSince).toHaveBeenLastCalledWith(5)
    // That read failed while offline and dropped the number: the next wake opens again, with the channel still down.
    expect(r.ports.failed).toHaveBeenCalledTimes(2)
    r.wake(); await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(3)
    r.emit('message', message(10, 10)); await settle()
    expect(r.landed).toEqual([{ from: 9, to: 10, evs: [10] }])
  })

  it('reads and room versions carry no number: another member\'s read lands, mine does not; a room kind is read past the open', async () => {
    const r = rig()
    r.ports.open.mockResolvedValueOnce({ ev: 5, room: ROOM }).mockResolvedValue({ ev: 5, room: { ...ROOM, roster: 4 } })
    r.emit('room', { kind: 'roster', v: 3 })
    r.emit('room', { kind: 'roster', v: 4 })
    r.subscribed(); await settle()
    // Said while the first open was out, replayed on its answer: v3 it covers, v4 without seats is read again.
    expect(r.ports.room.mock.calls).toEqual([['roster', 4, undefined]])
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    r.emit('room', { kind: 'settings', v: 2 })
    r.emit('room', { kind: 'settings', v: 2 })
    expect(r.ports.room.mock.calls).toEqual([['roster', 4, undefined], ['settings', 2, undefined]])
    r.emit('read', { user_id: A, last_read_seq: 4, version: 2 })
    r.emit('read', { user_id: B, last_read_seq: 4, version: 3 })
    expect(r.ports.read.mock.calls).toEqual([[A, 4]])
  })

  // @@@refused-event
  it('a payload outside the contract is rejected loudly, lands nothing, and the conversation is opened again on its clock', async () => {
    const r = rig()
    r.subscribed(); await settle()
    r.emit('message', { ev: 6, row: { ...row(6, 6), chat_id: 'elsewhere' } })
    r.emit('room', { kind: 'weather', v: 1 })
    await settle()
    expect(r.landed).toEqual([])
    expect(r.ports.room).not.toHaveBeenCalled()
    expect(r.ports.failed).toHaveBeenCalled()
    expect(heldConversationEv(B, CHAT)).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 1_100)) // the clock's first step
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    expect(heldConversationEv(B, CHAT)).toBe(5)
    r.stop()
  })

  it('opens again when what I see of it changed beyond its events (view_v), then lands from the new number', async () => {
    const opens = [{ ev: 5, room: ROOM }, { ev: 9, room: ROOM }]
    const r = rig()
    r.ports.open.mockImplementation(async () => opens.shift()!)
    r.subscribed(); await settle()
    r.reopen(); await settle()
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    r.emit('message', message(10, 10)); await settle()
    expect(r.landed).toEqual([{ from: 9, to: 10, evs: [10] }])
  })

  it('a page read of a conversation still opening waits for its open (the stored ranges it confirms)', async () => {
    const r = rig()
    let answer = () => {}
    r.ports.open.mockImplementation(() => new Promise(resolve => { answer = () => resolve({ ev: 5, room: ROOM }) }))
    let waited = false
    const page = conversationOpened(B, CHAT).then(() => { waited = true; return heldConversationEv(B, CHAT) })
    await settle()
    expect(waited).toBe(false)
    answer()
    expect(await page).toBe(5)
    r.stop()
    await expect(conversationOpened(B, CHAT)).resolves.toBeUndefined()
  })

  it('stops listening when the conversation closes', async () => {
    const r = rig()
    r.stop()
    expect(r.bus.topics()).toEqual([])
  })
})

// @@@behind - the list hears of a message on another channel (a group's head, my user channel). An open conversation that
// lost it on its own channel, with nothing after it to show the gap, reads from the number it holds once the grace passed.
describe('a message its list knows of and its own channel lost (@@@behind)', () => {
  const run = async (body: (r: ReturnType<typeof rig>) => Promise<void>) => {
    vi.useFakeTimers()
    try {
      const r = rig({ ev: 5, room: ROOM, latestSeq: 3 } as never, async () => ({ events: [readConversationEvent(CHAT, 'message', message(4, 6), B)] as never[], truncated: false }))
      r.subscribed(); await vi.advanceTimersByTimeAsync(0)
      try { await body(r) } finally { r.stop() }
    } finally { vi.useRealTimers() }
  }

  it('is read from the number held once the grace passed, and not asked again', () => run(async (r) => {
    expect(r.ports.eventsSince).not.toHaveBeenCalled()
    conversationBehind(B, CHAT, 4)
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS - 1)
    expect(r.ports.eventsSince).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.ports.eventsSince.mock.calls).toEqual([[5]])
    expect(r.landed.at(-1)).toEqual({ from: 5, to: 6, evs: [6] })
    conversationBehind(B, CHAT, 4)
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS)
    expect(r.ports.eventsSince).toHaveBeenCalledTimes(1)
  }))

  it('its own channel brings it within the grace: nothing more is read', () => run(async (r) => {
    conversationBehind(B, CHAT, 4)
    await vi.advanceTimersByTimeAsync(200)
    r.emit('message', message(4, 6))
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS)
    expect(r.landed.at(-1)).toEqual({ from: 5, to: 6, evs: [6] })
    expect(r.ports.eventsSince).not.toHaveBeenCalled()
  }))

  it('after one its own channel brought within the grace, a later lost one is still read', () => run(async (r) => {
    conversationBehind(B, CHAT, 4)
    await vi.advanceTimersByTimeAsync(200)
    r.emit('message', message(4, 6))
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS)
    conversationBehind(B, CHAT, 5)
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS)
    expect(r.ports.eventsSince.mock.calls).toEqual([[6]])
  }))

  it('two messages its own channel brings 200 ms after the list, 900 ms apart: the first landing retires its wait, nothing is read', () => run(async (r) => {
    conversationBehind(B, CHAT, 4)
    await vi.advanceTimersByTimeAsync(200)
    r.emit('message', message(4, 6))
    await vi.advanceTimersByTimeAsync(700)
    conversationBehind(B, CHAT, 5)
    await vi.advanceTimersByTimeAsync(200)
    r.emit('message', message(5, 7))
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS)
    expect(r.landed.at(-1)).toEqual({ from: 6, to: 7, evs: [7] })
    expect(r.ports.eventsSince).not.toHaveBeenCalled()
  }))

  it('hints every 900 ms on a silent channel: the first hint\'s deadline still holds, and one read asks for the newest', () => run(async (r) => {
    conversationBehind(B, CHAT, 4)
    await vi.advanceTimersByTimeAsync(900)
    conversationBehind(B, CHAT, 5)
    await vi.advanceTimersByTimeAsync(99)
    expect(r.ports.eventsSince).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.ports.eventsSince.mock.calls).toEqual([[5]])
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS)
    expect(r.ports.eventsSince).toHaveBeenCalledTimes(1)
  }))

  it('a hint newer than what the read that makes it current brings is compared once it is current, and read', () => run(async (r) => {
    r.join() // fell and stood again: not current
    conversationBehind(B, CHAT, 5)
    r.answer(`chat:${CHAT}`); await vi.advanceTimersByTimeAsync(0) // its read brings seq 4 and it is current
    expect(r.ports.eventsSince.mock.calls).toEqual([[5]])
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS)
    expect(r.ports.eventsSince.mock.calls).toEqual([[5], [6]])
  }))

  it('not current (its channel fell and stands again unread): left to the read already owed, not asked twice', () => run(async (r) => {
    r.join() // fell and stood again: not current until its wave is answered and it is read
    conversationBehind(B, CHAT, 4)
    await vi.advanceTimersByTimeAsync(BEHIND_GRACE_MS)
    expect(r.ports.eventsSince).not.toHaveBeenCalled()
  }))
})

describe('what reaches only me on user:', () => {
  it('a whisper to me and a whisper I sent are stored from their rows; a public message is the conversation channel\'s', () => {
    const whisper = row(3, 4, { is_whisper: true, to_user_ids: [B], content: 'just between us' })
    expect(readMyCopy('call', { chat_id: CHAT, ev: 4, row: whisper, reason: 'named', preview: {} }, B))
      .toEqual([{ type: 'put', message: expect.objectContaining({ id: 'm-3', content: 'just between us', is_whisper: true }) }])
    expect(readMyCopy('sent', { chat_id: CHAT, ev: 4, row: whisper }, A))
      .toEqual([{ type: 'put', message: expect.objectContaining({ id: 'm-3', is_mine: true }) }])
    expect(readMyCopy('call', { chat_id: CHAT, ev: 1, row: row(1, 1), reason: 'peer', preview: {} }, B)).toEqual([])
  })

  it('my agent\'s message for me gives the store only my agent\'s name (sample step 18)', () => {
    expect(readMyCopy('sent', { seq: 4, chat_id: 'd-1', preview: { content_type: 'text', preview: 'sent by my agent' },
      message_id: 'm-18', agent_sender: { id: null, name: 'Sample Agent' } }, A))
      .toEqual([{ type: 'agentSender', chatId: 'd-1', id: 'm-18', agent_sender: { id: null, name: 'Sample Agent' } }])
  })

  // @@@refused-event
  it('a copy outside the contract leaves the open conversation it names not current: opened again on its clock', async () => {
    const r = rig()
    r.subscribed(); await settle()
    const bus = topicBus()
    const ingest = vi.fn(async () => [])
    const stop = attachMyCopies(B, bus.listen, ingest)
    bus.emit(`user:${B}`, 'call', { chat_id: CHAT, ev: 4, row: 'not a row', reason: 'named', preview: {} })
    await settle()
    expect(ingest).not.toHaveBeenCalled()
    expect(heldConversationEv(B, CHAT)).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 1_100)) // the clock's first step
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    stop()
    r.stop()
  })

  it('a copy the store could not take leaves the open conversation it names not current: opened again on its clock', async () => {
    const r = rig()
    r.subscribed(); await settle()
    const bus = topicBus()
    const ingest = vi.fn(async () => { throw new Error('Connection to Indexed Database server lost. Refresh the page to try again') })
    const stop = attachMyCopies(B, bus.listen, ingest)
    bus.emit(`user:${B}`, 'call', { chat_id: CHAT, ev: 4, row: row(3, 4, { is_whisper: true, to_user_ids: [B] }), reason: 'named', preview: {} })
    await settle()
    expect(ingest).toHaveBeenCalledTimes(1)
    expect(heldConversationEv(B, CHAT)).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 1_100)) // the clock's first step
    expect(r.ports.open).toHaveBeenCalledTimes(2)
    stop()
    r.stop()
  })

  it('a copy the store could not take re-reads its conversation at most COPY_REREADS times while its opens keep failing', async () => {
    vi.useFakeTimers()
    try {
      const r = rig()
      r.subscribed(); await vi.advanceTimersByTimeAsync(0)
      const bus = topicBus()
      const lost = () => new Error('Connection to Indexed Database server lost. Refresh the page to try again')
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      const stop = attachMyCopies(B, bus.listen, async () => { throw lost() })
      const before = r.ports.open.mock.calls.length
      r.ports.open.mockImplementation(async () => { throw lost() }) // the store is gone: every open fails too
      for (let ev = 4; ev < 8; ev++) {
        bus.emit(`user:${B}`, 'call', { chat_id: CHAT, ev, row: row(3, ev, { is_whisper: true, to_user_ids: [B] }), reason: 'named', preview: {} })
        await vi.advanceTimersByTimeAsync(60_000)
      }
      await vi.advanceTimersByTimeAsync(600_000)
      expect(r.ports.open.mock.calls.length - before).toBe(COPY_REREADS)
      expect(errors.mock.calls.flat().join(' ')).toContain('re-reads given up')
      stop()
      r.stop()
    } finally { vi.useRealTimers() }
  })

  it('a conversation given up on is read again when a copy of its own is stored, not when another conversation\'s is', async () => {
    vi.useFakeTimers()
    try {
      const r = rig()
      r.subscribed(); await vi.advanceTimersByTimeAsync(0)
      const bus = topicBus()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      let refuse = true
      const stop = attachMyCopies(B, bus.listen, async () => { if (refuse) throw new Error('Connection to Indexed Database server lost. Refresh the page to try again') })
      const copy = (chatId: string, ev: number) => bus.emit(`user:${B}`, 'call', { chat_id: chatId, ev, row: { ...row(3, ev, { is_whisper: true, to_user_ids: [B] }), chat_id: chatId }, reason: 'named', preview: {} })
      const opens = r.ports.open.getMockImplementation()!
      r.ports.open.mockImplementation(async () => { throw new Error('Connection to Indexed Database server lost. Refresh the page to try again') })
      copy(CHAT, 4)
      await vi.advanceTimersByTimeAsync(600_000)
      const given = r.ports.open.mock.calls.length
      r.ports.open.mockImplementation(opens) // the store is back
      refuse = false
      copy('other-chat', 5)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(r.ports.open.mock.calls.length).toBe(given)
      copy(CHAT, 6)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(r.ports.open.mock.calls.length).toBe(given + 1)
      stop()
      r.stop()
    } finally { vi.useRealTimers() }
  })

  it('a conversation given up on recovers on its own traffic once the store is back, one open at a time and not on the clock', async () => {
    vi.useFakeTimers()
    try {
      // The server replays what came after the open's answer (its events while the store was gone were not kept).
      const numbered = [6, 7, 8, 9, 10, 11].map(n => readConversationEvent(CHAT, 'message', message(n + 1, n), B))
      const r = rig(undefined, async ev => ({ truncated: false, events: numbered.filter(event => 'ev' in event && event.ev > ev) as never }))
      r.subscribed(); await vi.advanceTimersByTimeAsync(0)
      const bus = topicBus()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const lost = () => new Error('Connection to Indexed Database server lost. Refresh the page to try again')
      const stop = attachMyCopies(B, bus.listen, async () => { throw lost() })
      const opens = r.ports.open.getMockImplementation()!
      r.ports.open.mockImplementation(async () => { throw lost() })
      bus.emit(`user:${B}`, 'call', { chat_id: CHAT, ev: 4, row: row(3, 4, { is_whisper: true, to_user_ids: [B] }), reason: 'named', preview: {} })
      await vi.advanceTimersByTimeAsync(600_000)
      const given = r.ports.open.mock.calls.length
      // Still gone: its traffic tries an open, at most one per 30 s, and nothing runs on the clock in between.
      for (let seq = 7; seq < 12; seq++) { r.emit('message', message(seq, seq - 1)); await vi.advanceTimersByTimeAsync(1_000) }
      expect(r.ports.open.mock.calls.length).toBe(given + 1)
      await vi.advanceTimersByTimeAsync(600_000)
      expect(r.ports.open.mock.calls.length).toBe(given + 1)
      // Back: the next message it hears opens it, what it missed is replayed, and it is current again.
      r.ports.open.mockImplementation(opens)
      r.emit('message', message(12, 11))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(r.ports.open.mock.calls.length).toBe(given + 2)
      expect(heldConversationEv(B, CHAT)).toBe(11)
      stop()
      r.stop()
    } finally { vi.useRealTimers() }
  })

  it('a conversation given up on, reopened by its traffic as of before what it missed, replays it and lands each once, in order', async () => {
    vi.useFakeTimers()
    try {
      // The server's numbered events after an open as of 5: all but the last were said before it heard anything again.
      const numbered = [6, 7, 8, 9, 10, 11].map(n => readConversationEvent(CHAT, 'message', message(n + 1, n), B))
      const r = rig(undefined, async ev => ({ truncated: false, events: numbered.filter(event => 'ev' in event && event.ev > ev) as never }))
      r.subscribed(); await vi.advanceTimersByTimeAsync(0)
      const bus = topicBus()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const lost = () => new Error('Connection to Indexed Database server lost. Refresh the page to try again')
      const stop = attachMyCopies(B, bus.listen, async () => { throw lost() })
      const opens = r.ports.open.getMockImplementation()!
      r.ports.open.mockImplementation(async () => { throw lost() })
      bus.emit(`user:${B}`, 'call', { chat_id: CHAT, ev: 4, row: row(3, 4, { is_whisper: true, to_user_ids: [B] }), reason: 'named', preview: {} })
      await vi.advanceTimersByTimeAsync(600_000)
      r.landed.length = 0
      r.ports.open.mockImplementation(opens) // the store is back; the open answers as of 5, behind the one message it hears
      r.emit('message', message(12, 11))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(r.ports.eventsSince.mock.calls).toEqual([[5]])
      expect(r.landed.flatMap(span => span.evs)).toEqual([6, 7, 8, 9, 10, 11])
      expect(heldConversationEv(B, CHAT)).toBe(11)
      stop()
      r.stop()
    } finally { vi.useRealTimers() }
  })

  it('listens on user: for call and sent only', async () => {
    const bus = topicBus()
    const ingest = vi.fn(async () => [])
    const stop = attachMyCopies(B, bus.listen, ingest)
    expect(bus.topics()).toEqual([`user:${B}|call`, `user:${B}|sent`])
    bus.emit(`user:${B}`, 'call', { chat_id: CHAT, ev: 4, row: row(3, 4, { is_whisper: true, to_user_ids: [B] }), reason: 'named', preview: {} })
    expect(ingest).toHaveBeenCalledTimes(1)
    stop()
    expect(bus.topics()).toEqual([])
  })
})

// @@@head-gaps - cold review 6325398506: a read owed for a gap is checked again at its turn (a read sent meanwhile may
// have covered it), and what tells a topic's group lives with its line and its account, no longer.
const channel = await import('../../../../apps/desktop/src/lib/conversationChannel')
describe('a topic owes a read for its group\'s head gap newer than its last read (@@@head-gaps)', () => {
  const gaps = channel as typeof channel & { noteHeadGap: (viewer: string, group: string) => void; noteConversationGroup: (viewer: string, chat: string, group: string) => void; forgetHeadGaps?: (viewer: string) => void }
  const GROUP = 'group-1'
  const room = { ev: 1, latestSeq: 1, room: ROOM }
  /** A topic line of viewer `who`: its socket stands; `ports` overrides what it is told. */
  function topic(who: string, ports: Partial<Ports> = {}) {
    const bus = topicBus(), name = `chat:${CHAT}`
    const all = {
      open: vi.fn(async () => room), land: vi.fn(async () => undefined),
      eventsSince: vi.fn(async (ev: number) => ({ events: ev < 2 ? [readConversationEvent(CHAT, 'message', message(2, 2), who)] : [], truncated: false })),
      read: vi.fn(), room: vi.fn(), failed: vi.fn(), current: vi.fn(), ...ports,
    }
    const link = { breaks: () => 0, onLook: () => () => undefined }
    const { stop } = attachConversationChannel(CHAT, who, { ...bus, link, clock: createClock(() => true) }, all as Ports)
    bus.stood(name); bus.settled(name)
    return { ports: all as unknown as Record<'open' | 'eventsSince' | 'failed', ReturnType<typeof vi.fn>>, stop }
  }

  it('a gap before its first open is sent: the open covers it, nothing more is read', async () => {
    const ready = Promise.withResolvers<void>()
    const line = topic('viewer-1', { ready: () => ready.promise, group: () => GROUP, open: vi.fn(async () => ({ ev: 2, latestSeq: 2, room: ROOM })) } as Partial<Ports>)
    gaps.noteConversationGroup('viewer-1', CHAT, GROUP) // the parent's way of telling it
    await settle()
    gaps.noteHeadGap('viewer-1', GROUP)
    ready.resolve(); await settle(); await settle()
    expect(line.ports.open).toHaveBeenCalledTimes(1)
    expect(line.ports.eventsSince).not.toHaveBeenCalled()
    line.stop()
  })

  it('a gap queued behind events_since(1), whose truncated answer opens it as of a later gap: nothing more is read, the number held stays', async () => {
    const first = Promise.withResolvers<{ events: never[]; truncated: boolean }>()
    const since = vi.fn((ev: number) => ev === 1 ? first.promise : Promise.reject(new Error('events_since failed')))
    const open = vi.fn(async () => room).mockImplementationOnce(async () => room).mockImplementation(async () => ({ ev: 3, latestSeq: 3, room: ROOM }))
    const line = topic('viewer-2', { group: () => GROUP, eventsSince: since, open } as Partial<Ports>)
    gaps.noteConversationGroup('viewer-2', CHAT, GROUP)
    await settle()
    gaps.noteHeadGap('viewer-2', GROUP); await settle() // events_since(1) goes
    gaps.noteHeadGap('viewer-2', GROUP) // another, while it is out
    first.resolve({ events: [], truncated: true }) // too many: it is opened again, after the second gap
    await settle(); await settle(); await settle()
    expect(since.mock.calls).toEqual([[1]])
    expect(open).toHaveBeenCalledTimes(2)
    expect(heldConversationEv('viewer-2', CHAT)).toBe(3)
    expect(line.ports.failed).not.toHaveBeenCalled()
    line.stop()
  })

  it('a line stopped leaves nothing: the same topic attached again without its group reads nothing for a gap', async () => {
    const before = topic('viewer-3', { group: () => GROUP } as Partial<Ports>)
    gaps.noteConversationGroup('viewer-3', CHAT, GROUP)
    await settle()
    before.stop()
    const again = topic('viewer-3'); await settle()
    gaps.noteHeadGap('viewer-3', GROUP); await settle()
    expect(again.ports.eventsSince).not.toHaveBeenCalled()
    again.stop()
  })

  it('stopped and opened again, the P1 order still reads once: its open, the gap, then its group', async () => {
    topic('viewer-4').stop()
    const line = topic('viewer-4'); await settle()
    gaps.noteHeadGap('viewer-4', GROUP); await settle()
    expect(line.ports.eventsSince).not.toHaveBeenCalled()
    gaps.noteConversationGroup('viewer-4', CHAT, GROUP); await settle()
    expect(line.ports.eventsSince.mock.calls).toEqual([[1]])
    line.stop()
  })

  it('another account\'s gaps, and its list stopped, read nothing for this account', async () => {
    const line = topic('viewer-6', { group: () => GROUP } as Partial<Ports>); await settle()
    gaps.noteHeadGap('viewer-5', GROUP)
    gaps.forgetHeadGaps?.('viewer-5')
    gaps.noteConversationGroup('viewer-5', CHAT, GROUP) // a late read of the topic for the account that left
    gaps.noteConversationGroup('viewer-6', CHAT, GROUP); await settle()
    expect(line.ports.eventsSince).not.toHaveBeenCalled()
    line.stop()
  })
})
