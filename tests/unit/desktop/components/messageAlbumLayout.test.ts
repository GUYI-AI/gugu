// gugu#4903 A send whose sender declared its album is drawn as that album from its first row.
import { expect, it } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { sendGroupLayoutEntry, sendGroupLayoutFromRow } from '@gugu/core/shared/sendGroupLayout'
import { collapseSendGroups } from '../../../../apps/desktop/src/components/chat/messageAlbum'

const LAYOUT = [{ kind: 'image', width: 1800, height: 600 }, { kind: 'image', width: 1600, height: 1000 }, { kind: 'file' }] as const
const row = (id: string, seq: number, over: Partial<MessageItem> = {}): { type: 'message'; message: MessageItem } => ({ type: 'message', message: {
  id, chat_id: 'chat-1', sender_user_id: 'owner-1', seq, content: `[附件] ${id}.png (image/png)\n[Size] 1\n[Kind] image`, content_type: 'attachment',
  created_at: '2026-12-07T00:00:00Z', is_mine: false, send_group_id: 'send-1', send_group_size: 3, file_item_id: `item-${id}`, file_metadata: null, ...over,
} as MessageItem })

it('draws the first row of a declared send as its album; an undeclared lone row as itself', () => {
  const declared = collapseSendGroups([row('a', 1, { send_group_layout: LAYOUT })])
  expect(declared.albums.get('a')?.map(member => member.id)).toEqual(['a'])
  expect(collapseSendGroups([row('a', 1)]).albums.size, 'no layout, no file still uploading: as before').toBe(0)
})

it('reads a layout as the database keeps it and refuses one it would not', () => {
  expect(sendGroupLayoutFromRow(LAYOUT)).toEqual(LAYOUT)
  expect(sendGroupLayoutFromRow(null)).toBeNull()
  expect(() => sendGroupLayoutFromRow([{ kind: 'image', width: 10 }, { kind: 'file' }])).toThrow()
  expect(() => sendGroupLayoutFromRow([{ kind: 'file' }])).toThrow()
})

it('an entry is a picture when the album would tile it, with its size when known', () => {
  expect(sendGroupLayoutEntry('a.png', 'image/png', { width: 640, height: 480 })).toEqual({ kind: 'image', width: 640, height: 480 })
  expect(sendGroupLayoutEntry('a.png', 'image/png', null)).toEqual({ kind: 'image' })
  expect(sendGroupLayoutEntry('clip.mp4', 'video/mp4', { width: 1280, height: 720 })).toEqual({ kind: 'file' })
})
