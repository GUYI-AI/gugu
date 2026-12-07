// @vitest-environment jsdom
// Sending several files: read-only is decided when a message is sent (the chip's 「只读」); the send's album and words.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CommitArgs } from '@gugu/core/cloud/attachmentsApi'
import type { MessageItem } from '@gugu/core/shared/types/chat'

vi.mock('../../../../apps/desktop/src/lib/attachmentsEndpoint', () => ({
  attachmentsEndpoint: async () => ({}),
  prepareChatAttachment: async (_endpoint: unknown, file: File) => ({ staging_key: `staged-${file.name}`, sha256: 'ab'.repeat(32), size_bytes: file.size }),
}))
// The row's preview URL: jsdom has no blob URLs, and another file of this unisolated run may have installed Node's, which
// refuses jsdom's File.
beforeEach(() => { vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test') })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
const { sendAttachmentBatch } = await import('../../../../apps/desktop/src/components/chat/sendAttachmentBatch')

it('commits the files picked read-only with read_only, and only those', async () => {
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

it('puts the send\'s album on every row and its words on the first file (gugu#4903)', async () => {
  // jsdom decodes no pictures: the size the composer measures stands in for the real decoder's.
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1800, height: 600, close: () => {} }))
  const picture = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'wide.png', { type: 'image/png' })
  const deck = new File(['deck'], 'deck.pdf', { type: 'application/pdf' })
  const rows: MessageItem[] = []
  const commits: Omit<CommitArgs, 'staging_key'>[] = []
  const outbox = {
    stageAttachment: vi.fn(async () => {}),
    commitAttachment: vi.fn(async (_message: unknown, _prepared: unknown, commit: Omit<CommitArgs, 'staging_key'>) => { commits.push(commit) }),
    failAttachmentUpload: vi.fn(async () => {}),
    outbox: { discard: vi.fn(async () => {}) },
  }
  await sendAttachmentBatch({ files: [picture, deck], chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, caption: 'two files', outbox, appendMessage: (message) => { rows.push(message) } })
  await vi.waitFor(() => expect(commits).toHaveLength(2))
  const layout = [{ kind: 'image', width: 1800, height: 600 }, { kind: 'file' }]
  expect(rows.map(row => row.send_group_layout)).toEqual([layout, layout])
  expect(rows[0]!.content).toContain('two files')
  expect(rows[1]!.content).not.toContain('two files')
  expect(commits[0]).toMatchObject({ caption: 'two files' })
  expect(commits[1]).not.toHaveProperty('caption')
})
