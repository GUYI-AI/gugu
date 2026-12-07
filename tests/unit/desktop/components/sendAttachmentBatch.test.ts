// @vitest-environment jsdom
// Sending several files: read-only is decided when a message is sent (the chip's 「只读」), and the send comes on screen
// whole (its rows appended only once all are staged).
import { expect, it, vi } from 'vitest'
import type { CommitArgs } from '@gugu/core/cloud/attachmentsApi'
import type { MessageItem } from '@gugu/core/shared/types/chat'

vi.mock('../../../../apps/desktop/src/lib/attachmentsEndpoint', () => ({
  attachmentsEndpoint: async () => ({}),
  prepareChatAttachment: async (_endpoint: unknown, file: File) => ({ staging_key: `staged-${file.name}`, sha256: 'ab'.repeat(32), size_bytes: file.size }),
}))
const { sendAttachmentBatch } = await import('../../../../apps/desktop/src/components/chat/sendAttachmentBatch')

it('commits the files picked read-only with read_only, and only those', async () => {
  // The row's preview URL: jsdom has no blob URLs.
  if (!URL.createObjectURL) Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:test', configurable: true })
  const deck = new File(['deck'], 'deck.pdf', { type: 'application/pdf' })
  const notes = new File(['notes'], 'notes.txt', { type: 'text/plain' })
  const commits: Omit<CommitArgs, 'staging_key'>[] = []
  const outbox = {
    stageAttachment: vi.fn(async () => {}),
    commitAttachment: vi.fn(async (_message: unknown, _prepared: unknown, commit: Omit<CommitArgs, 'staging_key'>) => { commits.push(commit) }),
    failAttachmentUpload: vi.fn(async () => {}),
    outbox: { discard: vi.fn(async () => {}) },
  }
  await sendAttachmentBatch({ files: [deck, notes], chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, readOnly: new Set([deck]), outbox, appendMessage: () => {} })
  await vi.waitFor(() => expect(commits).toHaveLength(2))
  expect(commits[0]).toMatchObject({ file_name: 'deck.pdf', read_only: true })
  expect(commits[1]).toMatchObject({ file_name: 'notes.txt' })
  expect(commits[1]).not.toHaveProperty('read_only')
  expect(outbox.failAttachmentUpload).not.toHaveBeenCalled()
})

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
