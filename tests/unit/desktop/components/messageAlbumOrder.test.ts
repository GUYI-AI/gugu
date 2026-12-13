import { describe, expect, it } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels'
import { mergeMessagesById } from '@gugu/core/shared/ui/messageListModels'
import { collapseSendGroups } from '@/components/chat/messageAlbum'
import { message } from '../../../support/testHarness'

// One send of three files, f1 f2 f3 in that order. The ids sort the other way round (z, y, x), and the local rows share
// one createdAt, so neither an id nor a time can stand in for the files' order.
const ids = ['z-f1', 'y-f2', 'x-f3']
const send = { chat_id: 'c', sender_user_id: 'me', is_mine: true, content_type: 'attachment', send_group_id: 'g', send_group_size: 3 } satisfies Partial<MessageItem>
const local = (index: number) => message({ ...send, id: ids[index]!, content: ids[index]!, seq: -1, created_at: '2026-12-08T00:00:00.000Z',
  local_send_state: 'sending', local_send_index: index, local_timeline: { afterSeq: 10, createdAt: '2026-12-08T00:00:00.000Z' } })
// The server's row of a file: its seq in the send's file order, none of this device's fields.
const confirmed = (index: number) => message({ ...send, id: ids[index]!, content: ids[index]!, seq: 11 + index, created_at: '2026-12-08T00:00:01.000Z' })
const earlier = message({ ...send, id: 'earlier', content: 'hi', content_type: 'text', send_group_id: null, send_group_size: null, seq: 10, created_at: '2026-12-07T00:00:00.000Z' })

/** The album the list draws for these rows: the drawn row's id and its files in order. */
function album(rows: MessageItem[]) {
  const { rows: drawn, albums } = collapseSendGroups(rows.map(message => ({ type: 'message' as const, message })))
  const id = drawn.at(-1)!.message.id
  return { id, files: albums.get(id)?.map(member => member.id) }
}
const confirm = (rows: MessageItem[], ...indexes: number[]) => mergeMessagesById(rows, indexes.map(confirmed), 'c')

describe('a send of several files keeps one order while its rows confirm', () => {
  const sending = mergeMessagesById([earlier], [0, 1, 2].map(local), 'c')
  const whole = { id: 'z-f1', files: ['z-f1', 'y-f2', 'x-f3'] }

  it('draws the files in the order they were sent before any is confirmed', () => {
    expect(album(sending)).toEqual(whole)
  })

  it('keeps that order when some are confirmed before the others', () => {
    // f1 and f3 confirmed, f2 still sending: the list puts f3 before f2 (f1 f3 f2).
    const halfway = confirm(sending, 0, 2)
    expect(halfway.map(row => row.id).slice(1)).toEqual(['z-f1', 'x-f3', 'y-f2'])
    expect(album(halfway)).toEqual(whole)
    // Only f3 confirmed: the list puts f3 first, then the two still sending, which share a createdAt and so fall back to
    // their ids (f3 f2 f1).
    const lastFirst = confirm(sending, 2)
    expect(lastFirst.map(row => row.id).slice(1)).toEqual(['x-f3', 'y-f2', 'z-f1'])
    expect(album(lastFirst)).toEqual(whole)
  })

  it('does not move at the frame a file is confirmed, in any order of confirmation', () => {
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]]) {
      let rows = sending
      for (const index of order) {
        const before = album(rows)
        rows = confirm(rows, index)
        expect(album(rows), `confirming f${index + 1} after ${JSON.stringify(before.files)}`).toEqual(before)
      }
      expect(album(rows)).toEqual(whole)
    }
  })

  it('orders a send read from the server (another device, a reload) by its seq', () => {
    expect(album(mergeMessagesById([earlier], [2, 0, 1].map(confirmed), 'c'))).toEqual(whole)
  })
})

it('draws a marked forward and its ordinary files separately, preserving their server order', () => {
  const rows = [0, 1, 2].map(confirmed)
  rows[1] = { ...rows[1]!, is_sticker: true, file_item_id: 'group-file', content: attachmentEnvelope('pigeon.webp', 100, 'image/webp') }
  const result = collapseSendGroups(rows.map(message => ({ type: 'message', message })))
  expect(result.rows.map(row => row.message.id)).toEqual(ids)
  expect(result.albums.size).toBe(0)
})
