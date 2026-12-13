// @vitest-environment jsdom
// Read-only is decided when a message is sent (the chip's 「只读」): the files picked read-only commit with read_only,
// the others commit without it.
import { expect, it, vi } from 'vitest'
import type { CommitArgs } from '@gugu/core/cloud/attachmentsApi'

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
    outbox: { discard: vi.fn(async () => {}), redirectDependents: vi.fn(async () => {}) },
  }
  await sendAttachmentBatch({ files: [deck, notes], chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, readOnly: new Set([deck]), outbox, appendMessage: () => {} })
  await vi.waitFor(() => expect(commits).toHaveLength(2))
  expect(commits[0]).toMatchObject({ file_name: 'deck.pdf', read_only: true })
  expect(commits[1]).toMatchObject({ file_name: 'notes.txt' })
  expect(commits[1]).not.toHaveProperty('read_only')
  expect(commits.every(commit => !Object.hasOwn(commit, 'is_sticker'))).toBe(true)
  expect(outbox.failAttachmentUpload).not.toHaveBeenCalled()
})

it('keeps a sticker marked in the staged row and commit, without leaking a personal reference', async () => {
  if (!URL.createObjectURL) Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:test', configurable: true })
  const sticker = new File(['small fixture'], 'sticker.png', { type: 'image/png' })
  const outbox = {
    stageAttachment: vi.fn(async () => {}), commitAttachment: vi.fn(async () => {}), failAttachmentUpload: vi.fn(async () => {}),
    outbox: { discard: vi.fn(async () => {}), redirectDependents: vi.fn(async () => {}) },
  }
  const appendMessage = vi.fn()
  const id = await sendAttachmentBatch({ files: [sticker], chatId: 'chat-1', senderId: 'owner-1', toUserIds: null,
    replyToMessageId: 'reply-target', isSticker: true, outbox, appendMessage })
  expect(outbox.stageAttachment).toHaveBeenCalledWith(expect.objectContaining({ id, is_sticker: true, content_type: 'attachment' }))
  expect(appendMessage).toHaveBeenCalledWith(expect.objectContaining({ id, is_sticker: true, reply_to_message_id: 'reply-target' }))
  await vi.waitFor(() => expect(outbox.commitAttachment).toHaveBeenCalledOnce())
  expect(outbox.commitAttachment).toHaveBeenCalledWith(expect.anything(), expect.anything(),
    expect.objectContaining({ is_sticker: true, file_name: 'sticker.png', reply_to_message_id: 'reply-target' }),
    expect.anything(), undefined, expect.any(Function))
})
