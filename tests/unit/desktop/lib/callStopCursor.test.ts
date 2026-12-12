// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import {
  currentCallStop, needsServerCalls, passCallStop, remainingCallStops, seeCallStops, startCallStops, withLiveCalls, withServerCalls,
} from '../../../../apps/desktop/src/lib/messages/callStopCursor'
import { liveCallsOf } from '../../../../apps/desktop/src/lib/messages/liveCalls'
import type { ChannelMessage } from '../../../../apps/desktop/src/lib/channelMessageRow'

// The pill's invariant: the set is the opening's calls that have not been in view; a call in view leaves it; the pill
// shows its size; an empty set has no pill.
describe('the pill shows the calls not yet in view', () => {
  it('the only call is in view when it opens: the set is empty and there is no pill', () => {
    const cursor = startCallStops('c', 21, 1)
    expect(remainingCallStops(cursor)).toBe(1)
    const seen = seeCallStops(cursor, [21])
    expect([remainingCallStops(seen), currentCallStop(seen), needsServerCalls(seen)]).toEqual([0, undefined, true])
  })

  it('a call in view leaves the set whether or not the server has given it yet; one out of view stays', () => {
    // 51 calls from seq 8; the last (400) is on screen when it opens.
    let cursor = seeCallStops(startCallStops('c', 8, 51), [400])
    expect([remainingCallStops(cursor), currentCallStop(cursor)]).toEqual([50, 8])
    // The server gives 400 later: it is not taken again.
    cursor = withServerCalls(cursor, [9, 400], 20)
    expect([cursor.seqs, remainingCallStops(cursor)]).toEqual([[8, 9], 2])
    expect(seeCallStops(cursor, [5, 400])).toBe(cursor)
  })

  it('each press goes to the first call left; one seen ahead of it is not gone to', () => {
    let cursor = withServerCalls(startCallStops('c', 8, 3), [8, 50, 90], 20)
    cursor = seeCallStops(cursor, [50])
    expect([currentCallStop(cursor), remainingCallStops(cursor)]).toEqual([8, 2])
    cursor = passCallStop(cursor, 8)
    expect([currentCallStop(cursor), remainingCallStops(cursor)]).toEqual([90, 1])
    expect(passCallStop(cursor, 8)).toBe(cursor)
  })

  it('the server\'s answers fill in the calls as presses use them up; fewer than a batch ends what it may hold', () => {
    let cursor = passCallStop(startCallStops('c', 5, 30), 5)
    expect([cursor.seqs, remainingCallStops(cursor), needsServerCalls(cursor)]).toEqual([[], 29, true])
    cursor = withServerCalls(cursor, [7, 9], 2)
    expect([currentCallStop(cursor), remainingCallStops(cursor), needsServerCalls(cursor), cursor.asked]).toEqual([7, 29, false, 9])
    cursor = withServerCalls(seeCallStops(cursor, [7, 9]), [12], 2)
    expect([cursor.seqs, remainingCallStops(cursor), cursor.more]).toEqual([[12], 1, false])
    expect(remainingCallStops(seeCallStops(cursor, [12]))).toBe(0)
  })

  it('an empty answer ends it, whatever the list counted', () => {
    const cursor = withServerCalls(seeCallStops(startCallStops('c', 5, 40), [5]), [], 20)
    expect(remainingCallStops(cursor)).toBe(0)
  })

  it('calls landing while open join in order, once each, and count; another chat\'s do not', () => {
    const cursor = withServerCalls(seeCallStops(startCallStops('c', 5, 2), [5]), [7], 20)
    const after = withLiveCalls(cursor, [{ chatId: 'c', seq: 12 }, { chatId: 'other', seq: 13 }, { chatId: 'c', seq: 7 }, { chatId: 'c', seq: 12 }])
    expect([after.seqs, remainingCallStops(after)]).toEqual([[7, 12], 2])
    expect(withLiveCalls(after, [{ chatId: 'other', seq: 20 }])).toBe(after)
  })

  it('the files of one send are one stop', () => {
    const after = withLiveCalls(startCallStops('c', null), [{ chatId: 'c', seq: 20, album: 'u:g' }, { chatId: 'c', seq: 21, album: 'u:g' }])
    expect(after.seqs).toEqual([20])
    expect(withLiveCalls(after, [{ chatId: 'c', seq: 22, album: 'u:g' }]).seqs).toEqual([20])
  })

  it('no opening, or an opening with no call, has no stops, no pill, and asks nothing', () => {
    expect([currentCallStop(null), remainingCallStops(null)]).toEqual([undefined, 0])
    const none = startCallStops('c', null)
    expect([remainingCallStops(none), needsServerCalls(none)]).toEqual([0, false])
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
