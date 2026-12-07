// @vitest-environment jsdom
// A send of several files is drawn whole from its first frame: the sender's rows come on screen together, and a reader
// draws a send only once it is whole (@@@whole-send).
import { expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { collapseSendGroups, SEND_ARRIVAL_WAIT_MS } from '../../../../apps/desktop/src/components/chat/messageAlbum'

vi.mock('../../../../apps/desktop/src/lib/attachmentsEndpoint', () => ({
  attachmentsEndpoint: async () => ({}),
  prepareChatAttachment: async (_endpoint: unknown, file: File) => ({ staging_key: `staged-${file.name}`, sha256: 'ab'.repeat(32), size_bytes: file.size }),
}))
const { sendAttachmentBatch } = await import('../../../../apps/desktop/src/components/chat/sendAttachmentBatch')

it('puts every row of a send on screen only once all of them are staged', async () => {
  if (!URL.createObjectURL) Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:test', configurable: true })
  const files = ['a.pdf', 'b.pdf', 'c.mp4'].map(name => new File([name], name))
  const events: string[] = []
  const outbox = {
    stageAttachment: vi.fn(async (message: MessageItem) => { events.push(`stage ${message.id}`) }),
    commitAttachment: vi.fn(async () => {}),
    failAttachmentUpload: vi.fn(async () => {}),
    outbox: { discard: vi.fn(async () => {}) },
  }
  await sendAttachmentBatch({ files, chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, outbox,
    appendMessage: message => { events.push(`append ${message.id}`) } })
  expect(events.map(event => event.split(' ')[0])).toEqual(['stage', 'stage', 'stage', 'append', 'append', 'append'])
})

const T = Date.parse('2026-12-07T00:00:00Z')
const row = (id: string, seq: number, over: Partial<MessageItem> = {}): { type: 'message'; message: MessageItem } => ({ type: 'message', message: {
  id, chat_id: 'chat-1', sender_user_id: 'owner-1', seq, content: `[附件] ${id}.png (image/png)\n[Size] 1\n[Kind] image`, content_type: 'attachment',
  created_at: new Date(T + seq * 400).toISOString(), is_mine: false, send_group_id: 'send-1', send_group_size: 3, file_item_id: `item-${id}`, file_metadata: null, ...over,
} as MessageItem })
const text = (id: string, seq: number, sender: string) => row(id, seq, { sender_user_id: sender, content_type: 'text', content: 'hi', send_group_id: null, send_group_size: null, file_item_id: null })

it('holds a send back until it is whole, then draws it as one album', () => {
  const partial = collapseSendGroups([row('a', 1), row('b', 2)], T + 1000)
  expect(partial.rows, 'not drawn while files are still coming').toEqual([])
  expect(partial.wakeAt).toBe(T + 800 + SEND_ARRIVAL_WAIT_MS)
  const whole = collapseSendGroups([row('a', 1), row('b', 2), row('c', 3)], T + 1300)
  expect(whole.rows.map(drawn => drawn.message.id)).toEqual(['a'])
  expect(whole.albums.get('a')?.map(member => member.id)).toEqual(['a', 'b', 'c'])
  expect(whole.wakeAt).toBeNull()
})

it('draws a send as it is once none of its missing files can come', () => {
  expect(collapseSendGroups([row('a', 1), row('b', 2), text('t', 3, 'owner-1')], T + 1300).albums.get('a'), 'its sender sent something after it').toHaveLength(2)
  expect(collapseSendGroups([row('a', 1), row('b', 2), text('t', 3, 'someone-else')], T + 1300).rows.map(drawn => drawn.message.id), 'another person\'s message says nothing').toEqual(['t'])
  const aged = collapseSendGroups([row('a', 1)], T + 400 + SEND_ARRIVAL_WAIT_MS)
  expect(aged.rows.map(drawn => drawn.message.id), 'a lone row drawn as itself once it waited long enough').toEqual(['a'])
  expect(aged.albums.size).toBe(0)
})
