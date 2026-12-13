// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { callStops, callStopsAhead, callsThrough, startCallStops, takeCallStop, withLiveCalls } from '../../../../apps/desktop/src/lib/messages/callStopCursor'
import { liveCallsOf } from '../../../../apps/desktop/src/lib/messages/liveCalls'
import type { ChannelMessage } from '../../../../apps/desktop/src/lib/channelMessageRow'

const world = vi.hoisted(() => ({ asked: [] as number[], calls: [] as number[] }))
vi.mock('../../../../apps/desktop/src/lib/replica', () => ({ replica: (definition: object) => definition }))
vi.mock('../../../../apps/desktop/src/lib/messages/nextCalls', () => ({
  NEXT_CALLS_BATCH: 2,
  readNextCalls: async (_chatId: string, after: number) => { world.asked.push(after); return world.calls.filter(seq => seq > after).slice(0, 2) },
}))
const { openingCalls } = await import('../../../../apps/desktop/src/lib/messages/openingCalls')
const readOpening = (openingCalls as unknown as { read: (owner: string, chatId: string, first: number, tail: number) => Promise<number[]> }).read

describe('the pill counts only the server\'s calls of the opening and the calls landing since', () => {
  it('draws no count until the server answers, then exactly its calls', () => {
    const cursor = startCallStops('c', 7, 40)
    expect(callStops(cursor, undefined)).toBeNull()
    expect(callStops(cursor, [7, 21])).toEqual([7, 21])
  })

  it('an opening with no call (or dismissed) needs no answer: only the calls landing since', () => {
    const cursor = startCallStops('c', null)
    expect(callStops(cursor, undefined)).toEqual([])
    expect(callStops(withLiveCalls(cursor, [{ chatId: 'c', seq: 50 }]), undefined)).toEqual([50])
    expect(callStops(null, undefined)).toEqual([])
  })

  it('a call seen or reached is taken out once, in any order, whether or not the server named it yet', () => {
    let cursor = startCallStops('c', 7, 40)
    cursor = takeCallStop(takeCallStop(cursor, 42), 41)
    expect(callStops(cursor, undefined)).toBeNull()
    expect(callStops(cursor, [7, 21, 41, 42])).toEqual([7, 21])
    expect(takeCallStop(cursor, 41)).toBe(cursor)
    expect(callStops(takeCallStop(cursor, 7), [7, 21, 41, 42])).toEqual([21])
  })

  it('a call landing is one stop with the server\'s answer, whichever comes first; another chat\'s is not', () => {
    const cursor = withLiveCalls(startCallStops('c', 7, 40), [{ chatId: 'c', seq: 42 }, { chatId: 'c', seq: 41 }, { chatId: 'other', seq: 43 }])
    expect(callStops(cursor, [7, 21, 41])).toEqual([7, 21, 41, 42])
    expect(withLiveCalls(cursor, [{ chatId: 'c', seq: 41 }])).toBe(cursor)
    expect(withLiveCalls(takeCallStop(cursor, 44), [{ chatId: 'c', seq: 44 }]).live).toEqual([42, 41])
  })

  it('the files of one send landing are one stop', () => {
    const cursor = withLiveCalls(startCallStops('c', null), [{ chatId: 'c', seq: 8, album: 's:g' }, { chatId: 'c', seq: 9, album: 's:g' }])
    expect(callStops(cursor, undefined)).toEqual([8])
  })

  it('until the answer, every loaded call from the first on is watched (a send of files once), so one seen meanwhile is not counted', () => {
    const cursor = withLiveCalls(startCallStops('c', 7, 40), [{ chatId: 'c', seq: 45 }])
    const call = (seq: number, attrs: Partial<MessageItem> = {}) => ({ chat_id: 'c', seq, to_user_ids: ['me'], ...attrs } as MessageItem)
    const album = { content_type: 'attachment', send_group_size: 2, send_group_id: 'g', sender_user_id: 's' } as const
    const rows = [call(5), call(7, album), call(8, album), call(9, { chat_id: 'other' }), call(10, { thread_root_id: 'r' }),
      call(12, { to_user_ids: [] }), call(21), call(41)]
    expect(callStopsAhead(cursor, undefined, rows, 'me')).toEqual([7, 21, 41, 45])
    expect(callStopsAhead(takeCallStop(cursor, 41), undefined, rows, 'me')).toEqual([7, 21, 45])
    expect(callStopsAhead(takeCallStop(cursor, 41), [7, 21, 41], rows, 'me')).toEqual([7, 21, 45])
  })

  it('a row\'s calls cover its public tail, or a later call that reached only me', () => {
    expect(callsThrough({ next_message_seq: 41, latest_call: null })).toBe(40)
    expect(callsThrough({ next_message_seq: 41, latest_call: { message_id: 'm42', seq: 42, chat_id: 'c', created_at: '', preview: '' } })).toBe(42)
  })
})

describe('the server\'s answer for an opening', () => {
  it('reads every call from the first on, page by page to a short one, whatever was read before', async () => {
    world.calls = [7, 21, 41, 42, 60]
    world.asked = []
    expect(await readOpening('me', 'c', 7, 40)).toEqual([7, 21, 41, 42, 60])
    expect(world.asked).toEqual([6, 21, 42])
    world.calls = [7, 21, 41]
    world.asked = []
    expect(await readOpening('me', 'c', 7, 40)).toEqual([7, 21, 41])
    expect(world.asked).toEqual([6, 21])
  })
})

describe('which landed messages call me', () => {
  const row = (seq: number, message: Partial<MessageItem> | null): ChannelMessage => ({ id: `m${seq}`, chat_id: 'c', seq, ev: seq,
    message: message && ({ id: `m${seq}`, chat_id: 'c', seq, sender_user_id: 'other', is_mine: false, content_type: 'text', to_user_ids: [], ...message } as MessageItem) })

  it('names me, @all or replies to me (a whisper to me too), in the main line, readable and not mine; a send of files is one album', () => {
    const calls = liveCallsOf([
      row(1, { to_user_ids: ['me'] }),
      row(2, { to_user_ids: ['*'] }),
      row(3, { reply_to_sender_user_id: 'me' }),
      row(4, { to_user_ids: ['someone'] }),
      row(5, { to_user_ids: ['me'], is_mine: true }),
      row(6, { to_user_ids: ['me'], thread_root_id: 'root' }),
      row(7, { to_user_ids: ['me'], is_whisper: true }),
      row(10, { to_user_ids: ['me'], unreadable: 'gated' }),
      row(8, null),
      row(9, { to_user_ids: ['me'], content_type: 'attachment', send_group_id: 'g', send_group_size: 2 }),
    ], 'me')
    expect(calls).toEqual([{ chatId: 'c', seq: 1 }, { chatId: 'c', seq: 2 }, { chatId: 'c', seq: 3 }, { chatId: 'c', seq: 7 }, { chatId: 'c', seq: 9, album: 'other:g' }])
  })
})
