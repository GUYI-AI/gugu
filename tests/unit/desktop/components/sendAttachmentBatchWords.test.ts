// @vitest-environment jsdom
// The words of a send go with the files that are sent: the caption rides on the last file the server took, so a file
// it refuses fails on its own row without taking the caption with it.
import { expect, it, vi } from 'vitest'
import { AttachmentsError, type CommitArgs } from '@gugu/core/cloud/attachmentsApi'

vi.mock('../../../../apps/desktop/src/lib/attachmentsEndpoint', () => ({
  attachmentsEndpoint: async () => ({}),
  prepareChatAttachment: async (_endpoint: unknown, file: File) => {
    if (file.name.startsWith('big')) throw new AttachmentsError('upload', 413, 'too_large', 'File exceeds configured upload size')
    return { staging_key: `staged-${file.name}`, sha256: 'ab'.repeat(32), size_bytes: file.size }
  },
}))
const { sendAttachmentBatch } = await import('../../../../apps/desktop/src/components/chat/sendAttachmentBatch')

function rig() {
  if (!URL.createObjectURL) Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:test', configurable: true })
  const commits: Omit<CommitArgs, 'staging_key'>[] = []
  const outbox = {
    stageAttachment: vi.fn(async () => {}),
    commitAttachment: vi.fn(async (_message: unknown, _prepared: unknown, commit: Omit<CommitArgs, 'staging_key'>) => { commits.push(commit) }),
    failAttachmentUpload: vi.fn(async (_messageId: string, _error: unknown, _reason: string, _again?: () => void) => {}),
    outbox: { discard: vi.fn(async () => {}), redirectDependents: vi.fn(async (_from: string, _to: string) => {}) },
  }
  return { commits, outbox }
}
const file = (name: string) => new File([name], name, { type: 'application/octet-stream' })

it('a refused last file leaves the caption on the last file that is sent', async () => {
  const { commits, outbox } = rig()
  await sendAttachmentBatch({ files: [file('a.bin'), file('b.bin'), file('big.bin')], caption: 'words', chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, outbox, appendMessage: () => {} })
  await vi.waitFor(() => expect(outbox.failAttachmentUpload).toHaveBeenCalledOnce())
  expect(commits.map(commit => [commit.file_name, commit.caption])).toEqual([['a.bin', undefined], ['b.bin', 'words']])
  // The refused row says why: the server's size limit.
  expect(outbox.failAttachmentUpload.mock.calls[0]![2]).toMatch(/服务器|server/)
})

it('the caption stays on the last file when every file is taken', async () => {
  const { commits, outbox } = rig()
  await sendAttachmentBatch({ files: [file('a.bin'), file('b.bin')], caption: 'words', chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, outbox, appendMessage: () => {} })
  await vi.waitFor(() => expect(commits).toHaveLength(2))
  expect(commits.map(commit => commit.caption)).toEqual([undefined, 'words'])
})

it('what follows the words is queued behind their file before any commit, and moves with the words to the file the server took', async () => {
  const { commits, outbox } = rig()
  const follow = vi.fn(async (_carrierId: string) => { expect(commits).toEqual([]) })
  const rows: string[] = []
  await sendAttachmentBatch({ files: [file('a.bin'), file('big.bin')], caption: 'words', chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, outbox,
    appendMessage: message => { rows.push(message.id) }, follow })
  expect(follow).toHaveBeenCalledExactlyOnceWith(rows[1])
  await vi.waitFor(() => expect(outbox.failAttachmentUpload).toHaveBeenCalledOnce())
  expect(outbox.outbox.redirectDependents).toHaveBeenCalledExactlyOnceWith(rows[1], rows[0])
  expect(commits.map(commit => [commit.file_name, commit.caption])).toEqual([['a.bin', 'words']])
})

it('what follows the words stays behind the last file when the server takes it', async () => {
  const { commits, outbox } = rig()
  await sendAttachmentBatch({ files: [file('a.bin'), file('b.bin')], caption: 'words', chatId: 'chat-1', senderId: 'owner-1', toUserIds: null, outbox, appendMessage: () => {}, follow: async () => {} })
  await vi.waitFor(() => expect(commits).toHaveLength(2))
  expect(outbox.outbox.redirectDependents).not.toHaveBeenCalled()
})
