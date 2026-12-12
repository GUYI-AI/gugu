// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import {
  callStopsAhead, callsThrough, countNeedsServer, currentCallStop, needsServerCalls, passCallStop, remainingCallStops, retainOpeningCount, seeCallStop, startCallStops, withLiveCalls, withServerCalls,
} from '../../../../apps/desktop/src/lib/messages/callStopCursor'
import { liveCallsOf } from '../../../../apps/desktop/src/lib/messages/liveCalls'
import type { ChannelMessage } from '../../../../apps/desktop/src/lib/channelMessageRow'

describe('the pill steps through one opening\'s calls in order', () => {
  it('starts at the first call, asks the server once it is passed, and each pass moves to the next', () => {
    let cursor = startCallStops('c', 5, 30)
    expect([currentCallStop(cursor), remainingCallStops(cursor), needsServerCalls(cursor)]).toEqual([5, 30, false])
    cursor = passCallStop(cursor, 5)
    expect([currentCallStop(cursor), remainingCallStops(cursor), needsServerCalls(cursor), cursor.asked]).toEqual([undefined, 29, true, 5])
    cursor = withServerCalls(cursor, [7, 9], 2)
    expect([currentCallStop(cursor), remainingCallStops(cursor), needsServerCalls(cursor), cursor.asked]).toEqual([7, 29, false, 9])
    cursor = passCallStop(passCallStop(cursor, 7), 9)
    expect(needsServerCalls(cursor)).toBe(true)
    cursor = withServerCalls(cursor, [12], 2)
    // Fewer than a batch: the server holds no more, and the count is what is known.
    expect([currentCallStop(cursor), remainingCallStops(cursor), needsServerCalls(cursor)]).toEqual([12, 1, false])
    cursor = passCallStop(cursor, 12)
    expect([currentCallStop(cursor), remainingCallStops(cursor), needsServerCalls(cursor)]).toEqual([undefined, 0, false])
  })

  it('does not count a possible next page as a call, including at an exact batch boundary', () => {
    const first = passCallStop(startCallStops('c', 5, 1), 5)
    expect(remainingCallStops(first)).toBe(0)
    expect(remainingCallStops(withLiveCalls(first, [{ chatId: 'c', seq: 20 }]))).toBe(1)
    const page = withServerCalls(passCallStop(startCallStops('c', 5, 3), 5), [7, 9], 2)
    expect(remainingCallStops(passCallStop(page, 9))).toBe(0)
  })

  it('keeps the next page reachable after the last known stop and before newer live calls', () => {
    let cursor = withServerCalls(passCallStop(startCallStops('c', 5, 4), 5), [7, 9], 2)
    cursor = passCallStop(passCallStop(cursor, 7), 9)
    expect([remainingCallStops(cursor), needsServerCalls(cursor)]).toEqual([1, true])
    cursor = withLiveCalls(cursor, [{ chatId: 'c', seq: 50 }])
    expect(needsServerCalls(cursor)).toBe(true)
    cursor = withServerCalls(cursor, [12, 50], 2)
    expect([currentCallStop(cursor), remainingCallStops(cursor)]).toEqual([12, 2])
    expect(currentCallStop(passCallStop(cursor, 12))).toBe(50)
  })

  it('looks past the same album and unrelated rows, without committing a preview ahead of the page', () => {
    const cursor = withLiveCalls(passCallStop(startCallStops('c', 7, 3), 7), [{ chatId: 'c', seq: 41 }])
    const call = (seq: number, attrs: Partial<MessageItem> = {}) => ({ chat_id: 'c', seq, to_user_ids: ['me'], ...attrs } as MessageItem)
    const album = { content_type: 'attachment', send_group_size: 2, send_group_id: 'g', sender_user_id: 's' } as const
    const rows = [call(7, album), call(8, album), call(9, { chat_id: 'other' }), call(10, { thread_root_id: 'r' }),
      call(12, { to_user_ids: [] }), call(32)]
    expect(currentCallStop(cursor, rows, 'me')).toBe(32)
    expect(needsServerCalls(cursor)).toBe(true)
    expect(currentCallStop(withServerCalls(cursor, [21, 32], 20), rows, 'me')).toBe(21)
    expect(currentCallStop(withServerCalls(cursor, [], 20), rows, 'me')).toBe(41)
  })

  it('an empty answer ends it, whatever the list counted', () => {
    const cursor = withServerCalls(passCallStop(startCallStops('c', 5, 40), 5), [], 20)
    expect([remainingCallStops(cursor), needsServerCalls(cursor)]).toEqual([0, false])
  })

  it('passing a stop already behind the cursor, or not a stop, changes nothing', () => {
    const cursor = passCallStop(withServerCalls(startCallStops('c', 5), [7], 20), 7)
    expect(passCallStop(cursor, 5)).toBe(cursor)
    expect(passCallStop(cursor, 6)).toBe(cursor)
  })

  it('calls landing while open join in order, once each; another chat\'s do not', () => {
    const cursor = passCallStop(withServerCalls(startCallStops('c', 5), [7], 20), 5)
    const after = withLiveCalls(cursor, [{ chatId: 'c', seq: 12 }, { chatId: 'other', seq: 13 }, { chatId: 'c', seq: 7 }, { chatId: 'c', seq: 12 }])
    expect(after.seqs).toEqual([5, 7, 12])
    expect([currentCallStop(after), remainingCallStops(after)]).toEqual([7, 2])
    expect(withLiveCalls(after, [{ chatId: 'other', seq: 20 }])).toBe(after)
  })

  it('a landed call past what the server answered waits for the server\'s calls before it', () => {
    let cursor = withLiveCalls(passCallStop(startCallStops('c', 5, 3), 5), [{ chatId: 'c', seq: 50 }])
    expect([currentCallStop(cursor), needsServerCalls(cursor)]).toEqual([50, true])
    cursor = withServerCalls(cursor, [8, 50], 20)
    expect([currentCallStop(cursor), needsServerCalls(cursor), cursor.seqs]).toEqual([8, false, [5, 8, 50]])
  })

  it('the files of one send are one stop', () => {
    const after = withLiveCalls(startCallStops('c', null), [{ chatId: 'c', seq: 20, album: 'u:g' }, { chatId: 'c', seq: 21, album: 'u:g' }])
    expect(after.seqs).toEqual([20])
    expect(withLiveCalls(after, [{ chatId: 'c', seq: 22, album: 'u:g' }]).seqs).toEqual([20])
  })

  it('no opening, or an opening with no call, has no stops and asks nothing', () => {
    expect([currentCallStop(null), remainingCallStops(null)]).toEqual([undefined, 0])
    const none = startCallStops('c', null)
    expect([remainingCallStops(none), needsServerCalls(none)]).toEqual([0, false])
  })
})

describe('a stop seen on screen is no longer a stop', () => {
  it('the only call of an opening, seen, leaves none, though the server was never asked', () => {
    const cursor = seeCallStop(startCallStops('c', 40, 1), 40)
    expect([currentCallStop(cursor), remainingCallStops(cursor)]).toEqual([undefined, 0])
  })

  it('a stop seen ahead of the cursor leaves the count and never comes back, from the server or landing', () => {
    let cursor = withServerCalls(startCallStops('c', 5, 3), [7, 9], 20)
    cursor = seeCallStop(cursor, 7)
    expect([cursor.seqs, remainingCallStops(cursor), currentCallStop(cursor)]).toEqual([[5, 9], 2, 5])
    cursor = withLiveCalls(withServerCalls(cursor, [7], 20), [{ chatId: 'c', seq: 7 }])
    expect(cursor.seqs).toEqual([5, 9])
    const passed = passCallStop(cursor, 5)
    expect(seeCallStop(passed, 5)).toBe(passed)
  })

  it('a loaded call past what the server answered is ahead before any press, so seeing it counts', () => {
    const call = (seq: number, extra: Partial<MessageItem> = {}) => ({ id: `m${seq}`, chat_id: 'c', seq, sender_user_id: 'other',
      is_mine: false, content_type: 'text', to_user_ids: [seq === 3 ? 'someone' : 'me'], ...extra }) as MessageItem
    const loaded = [call(1), call(3), call(5), call(6), call(8, { content_type: 'attachment', send_group_id: 'g', send_group_size: 2 }),
      call(9, { content_type: 'attachment', send_group_id: 'g', send_group_size: 2 })]
    let cursor = startCallStops('c', 5, 25)
    expect(callStopsAhead(cursor, loaded, 'me')).toEqual([5, 6, 8])
    cursor = seeCallStop(seeCallStop(cursor, 6), 8)
    expect([callStopsAhead(cursor, loaded, 'me'), remainingCallStops(cursor)]).toEqual([[5], 23])
    expect(callStopsAhead(withServerCalls(cursor, [], 20), loaded, 'me')).toEqual([5])
  })

  it('a call past the count\'s snapshot, read or passed, takes none of the counted calls off it', () => {
    let read = seeCallStop(startCallStops('c', 7, 2, 40), 41)
    expect(remainingCallStops(read)).toBe(2)
    read = passCallStop(read, 7)
    expect([remainingCallStops(read), needsServerCalls(read)]).toEqual([1, true])
    let passed = passCallStop(withLiveCalls(startCallStops('c', 7, 2, 40), [{ chatId: 'c', seq: 41 }]), 7)
    passed = passCallStop(passed, 41)
    expect([remainingCallStops(passed), needsServerCalls(passed)]).toEqual([1, true])
  })

  it('a later snapshot that counts the call already read moves the bound with it: the count never shows it', () => {
    const read = seeCallStop(startCallStops('c', 7, 2, 40), 41)
    const refreshed = retainOpeningCount(read, 3, 41)
    expect(remainingCallStops(refreshed)).toBe(2)
    expect(retainOpeningCount(refreshed, 2, 45)).toBe(refreshed)
  })

  it('a count leaning on a call past the opening asks the server, until it has answered', () => {
    const opened = startCallStops('c', 7, 2, 40)
    expect(countNeedsServer(seeCallStop(opened, 40))).toBe(false)
    const leaning = seeCallStop(seeCallStop(retainOpeningCount(opened, 3, 42), 41), 42)
    expect([remainingCallStops(leaning), countNeedsServer(leaning)]).toEqual([1, true])
    const answered = withServerCalls(leaning, [21, 41, 42], 20)
    expect([answered.seqs, remainingCallStops(answered), countNeedsServer(answered)]).toEqual([[7, 21], 2, false])
  })

  it('a row\'s calls cover its public tail, or a later call that reached only me', () => {
    expect(callsThrough({ next_message_seq: 41, latest_call: null })).toBe(40)
    expect(callsThrough({ next_message_seq: 41, latest_call: { message_id: 'm41', seq: 41, chat_id: 'c', created_at: '', preview: '' } })).toBe(41)
    expect(callsThrough({ next_message_seq: 43, latest_call: { message_id: 'm41', seq: 41, chat_id: 'c', created_at: '', preview: '' } })).toBe(42)
  })

  it('the opening keeps its first call once that stop was seen, so a later count still finds it', () => {
    const seen = seeCallStop(startCallStops('c', 7, 1, 40), 7)
    expect([seen.first, seen.seqs, remainingCallStops(seen)]).toEqual([7, [], 0])
    expect(remainingCallStops(retainOpeningCount(seen, 2, 40))).toBe(1)
  })

  it('a provisional stop seen before the server answered for it stays out of its batch', () => {
    let cursor = passCallStop(startCallStops('c', 5, 3), 5)
    cursor = seeCallStop(cursor, 8)
    expect(remainingCallStops(cursor)).toBe(1)
    cursor = withServerCalls(cursor, [8, 9], 20)
    expect([cursor.seqs, currentCallStop(cursor), remainingCallStops(cursor)]).toEqual([[5, 9], 9, 1])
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
