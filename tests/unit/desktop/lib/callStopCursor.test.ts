// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { currentCallStop, passCallStop, remainingCallStops, startCallStops, withLiveCalls } from '../../../../apps/desktop/src/lib/messages/callStopCursor'
import { liveCallsOf } from '../../../../apps/desktop/src/lib/messages/liveCalls'
import type { ChannelMessage } from '../../../../apps/desktop/src/lib/channelMessageRow'

describe('the @ button steps through one opening\'s calls in order', () => {
  it('starts at the first captured call and each pass moves to the next', () => {
    let cursor = startCallStops('c', [9, 5, 7])
    expect([currentCallStop(cursor), remainingCallStops(cursor)]).toEqual([5, 3])
    cursor = passCallStop(cursor, 5)
    expect([currentCallStop(cursor), remainingCallStops(cursor)]).toEqual([7, 2])
    cursor = passCallStop(passCallStop(cursor, 7), 9)
    expect([currentCallStop(cursor), remainingCallStops(cursor)]).toEqual([undefined, 0])
  })

  it('passing a stop already behind the cursor, or not a stop, changes nothing', () => {
    const cursor = passCallStop(startCallStops('c', [5, 7]), 7)
    expect(passCallStop(cursor, 5)).toBe(cursor)
    expect(passCallStop(cursor, 6)).toBe(cursor)
  })

  it('calls landing while open join after the captured ones, once each; another chat\'s do not', () => {
    const cursor = passCallStop(startCallStops('c', [5, 7]), 5)
    const after = withLiveCalls(cursor, [{ chatId: 'c', seq: 12 }, { chatId: 'other', seq: 13 }, { chatId: 'c', seq: 7 }, { chatId: 'c', seq: 12 }])
    expect(after.seqs).toEqual([5, 7, 12])
    expect([currentCallStop(after), remainingCallStops(after)]).toEqual([7, 2])
    expect(withLiveCalls(after, [{ chatId: 'other', seq: 20 }])).toBe(after)
  })

  it('the files of one send are one stop', () => {
    const after = withLiveCalls(startCallStops('c', []), [{ chatId: 'c', seq: 20, album: 'u:g' }, { chatId: 'c', seq: 21, album: 'u:g' }])
    expect(after.seqs).toEqual([20])
    expect(withLiveCalls(after, [{ chatId: 'c', seq: 22, album: 'u:g' }]).seqs).toEqual([20])
  })

  it('no opening has no stops', () => {
    expect([currentCallStop(null), remainingCallStops(null)]).toEqual([undefined, 0])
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
