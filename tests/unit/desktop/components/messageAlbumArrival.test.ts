// @vitest-environment jsdom
// A send of several files is drawn whole from its first frame: the sender's rows come on screen together, and a reader's
// first row of a send is already the album that keeps the places of the files still coming.
import { expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { collapseSendGroups } from '../../../../apps/desktop/src/components/chat/messageAlbum'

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

const row = (id: string, seq: number, file_metadata: MessageItem['file_metadata']): { type: 'message'; message: MessageItem } => ({ type: 'message', message: {
  id, chat_id: 'chat-1', sender_user_id: 'owner-1', seq, content: `[附件] ${id}.png (image/png)\n[Size] 1\n[Kind] image`, content_type: 'attachment',
  created_at: '2026-12-07T00:00:00Z', is_mine: false, send_group_id: 'send-1', send_group_size: 3, file_item_id: `item-${id}`, file_metadata,
} as MessageItem })

it('draws the first row of a send as its album while the rest are coming, whatever its file\'s state', () => {
  for (const metadata of [{ status: 'pending', sha256: null, width: 1800, height: 600 }, null] as const) {
    const { rows, albums } = collapseSendGroups([row('a', 1, metadata)])
    expect(rows).toHaveLength(1)
    expect(albums.get('a')?.map(member => member.id)).toEqual(['a'])
  }
  const ready = { status: 'ready', revision: { item_id: 'item-a', sha256: 'ab'.repeat(32), size_bytes: 1, width: 1800, height: 600 } } as unknown as MessageItem['file_metadata']
  expect(collapseSendGroups([row('a', 1, ready)]).albums.get('a'), 'bytes that went up before the row').toHaveLength(1)
})
