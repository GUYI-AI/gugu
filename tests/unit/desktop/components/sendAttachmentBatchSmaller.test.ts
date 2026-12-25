// @vitest-environment jsdom
// A photo may be sent while its smaller copy is still being made: its message does not wait, and what goes up is the copy.
import { beforeEach, expect, it, vi } from 'vitest'
import type { CommitArgs } from '@gugu/core/cloud/attachmentsApi'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'

const declared = vi.hoisted(() => [] as File[])
vi.mock('../../../../apps/desktop/src/lib/attachmentsEndpoint', () => ({
  attachmentsEndpoint: async () => ({}),
  prepareChatAttachment: async (_endpoint: unknown, file: File) => { declared.push(file); return { staging_key: `staged-${file.name}`, sha256: 'ab'.repeat(32), size_bytes: file.size } },
}))
const { sendAttachmentBatch } = await import('../../../../apps/desktop/src/components/chat/sendAttachmentBatch')
const { sentFileOf } = await import('../../../../apps/desktop/src/lib/sentFileCopies')

const commits: { message: MessageItem; commit: Omit<CommitArgs, 'staging_key'> }[] = []
const outbox = {
  stageAttachment: vi.fn(async () => {}),
  commitAttachment: vi.fn(async (message: MessageItem, _prepared: unknown, commit: Omit<CommitArgs, 'staging_key'>) => { commits.push({ message, commit }) }),
  failAttachmentUpload: vi.fn(async () => {}),
  outbox: { discard: vi.fn(async () => {}) },
}
beforeEach(() => {
  if (!URL.createObjectURL) Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:test', configurable: true })
  declared.length = 0; commits.length = 0
})
const attachmentOf = (message: MessageItem) => parseAttachmentContent(message.content, message)!

it('draws every row at once and commits the copy of the photo that goes smaller', async () => {
  const whole = new File(['the first photo, whole'], 'first.png', { type: 'image/png' }), photo = new File(['the second photo, whole'], 'second.png', { type: 'image/png' })
  const copy = new File(['small'], 'second.jpg', { type: 'image/jpeg' })
  let ready = (_copy: File) => {}
  const coming = new Promise<File>(resolve => { ready = resolve })
  const drawn: MessageItem[] = []
  await sendAttachmentBatch({ files: [whole, photo], smaller: new Map([[photo, coming]]), readOnly: new Set([photo]), caption: 'words',
    chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, outbox, appendMessage: message => { drawn.push(message) } })
  expect(drawn).toHaveLength(2)
  await vi.waitFor(() => expect(declared).toEqual([whole]))
  ready(copy)
  await vi.waitFor(() => expect(commits).toHaveLength(2))
  expect(declared).toEqual([whole, copy])
  expect(commits.map(({ commit }) => [commit.file_name, commit.content_type, commit.caption, commit.read_only]))
    .toEqual([['first.png', 'image/png', undefined, undefined], ['second.jpg', 'image/jpeg', 'words', true]])
  // The same message, now of the copy; the row on screen keeps its picture.
  const said = attachmentOf(commits[1].message), before = attachmentOf(drawn[1])
  expect([commits[1].message.id, said.fileName, said.sizeBytes, said.caption]).toEqual([drawn[1].id, 'second.jpg', copy.size, 'words'])
  expect(said.source).toEqual(before.source)
  expect(sentFileOf(drawn[1].id)).toBe(copy)
  expect(outbox.failAttachmentUpload).not.toHaveBeenCalled()
})
