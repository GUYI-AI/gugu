// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attachmentEnvelope, parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { ExpiredAttachmentCard } from '@/components/chat/ExpiredAttachmentCard'
import { chatService } from '@/lib/chat'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

const files = vi.hoisted(() => ({
  metadata: vi.fn<typeof import('@/lib/attachmentBytes').attachmentMetadata>(),
  copy: vi.fn<typeof import('@/lib/attachmentBytes').localAttachmentCopy>(),
  refresh: vi.fn(async () => {}),
}))
vi.mock('@/lib/attachmentBytes', () => ({ attachmentMetadata: files.metadata, localAttachmentCopy: files.copy }))
vi.mock('@/lib/attachmentState', () => ({ attachmentState: { refresh: files.refresh } }))
vi.mock('@/components/chat/FileAttachmentCard', () => ({ FileAttachmentCard: () => null }))

const original = message({
  id: 'original-file', sender_user_id: 'user-1', chat_id: 'private-group', to_user_ids: ['recipient'], is_whisper: true,
  is_thread_root: true, content_type: 'attachment', content: attachmentEnvelope('original.txt', 5, 'text/plain'),
  file_blob_id: 'original-blob',
})
const meta = parseAttachmentContent(original.content, original)!
let harness: ReturnType<typeof createReactHarness>

beforeEach(() => {
  vi.clearAllMocks()
  files.metadata.mockResolvedValue({ status: 'expired', sha256: 'a'.repeat(64) })
  files.copy.mockResolvedValue(new Blob(['hello']))
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

it('uses a cached copy and preserves the original whisper audience and thread root', async () => {
  const read = vi.spyOn(chatService, 'getMessageById').mockResolvedValue(original)
  const send = vi.fn(async (_chatId: string, _files: File[], _options: unknown) => 'resent')
  await renderWithAppProviders(harness, <ExpiredAttachmentCard meta={meta} messageId={original.id} isMine>Preview</ExpiredAttachmentCard>, {
    chat: { sendAttachmentsToChat: send },
  })
  await act(async () => harness.container.querySelector('button')!.click())

  expect(read).toHaveBeenCalledWith(original.id, 'user-1')
  expect(files.metadata).toHaveBeenCalledWith({ kind: 'message', messageId: original.id })
  expect(files.copy).toHaveBeenCalledWith('a'.repeat(64))
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0][0]).toBe(original.chat_id)
  expect(send.mock.calls[0][1][0]).toMatchObject({ name: 'original.txt', size: 5, type: 'text/plain' })
  expect(send.mock.calls[0][2]).toEqual({ toUserIds: ['recipient'], isWhisper: true, threadRootId: original.id })
  expect(files.refresh).toHaveBeenCalledOnce()
})

it('asks for the original when the copy is missing and does not resend a retracted message', async () => {
  const read = vi.spyOn(chatService, 'getMessageById').mockResolvedValueOnce(original)
    .mockResolvedValueOnce({ ...original, retracted_at: '2026-01-01T00:00:00Z' })
  files.copy.mockResolvedValueOnce(null)
  const send = vi.fn(async () => 'resent')
  const toast = vi.fn()
  await renderWithAppProviders(harness, <ExpiredAttachmentCard meta={meta} messageId={original.id} isMine>Preview</ExpiredAttachmentCard>, {
    chat: { sendAttachmentsToChat: send }, toast,
  })
  const button = harness.container.querySelector('button')!
  await act(async () => button.click())
  expect(button.textContent).toBe('选择原文件')
  expect(send).not.toHaveBeenCalled()

  const picker = harness.container.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(picker, 'files', { value: [new File(['hello'], 'picked.txt')] })
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })))
  expect(read).toHaveBeenCalledTimes(2)
  expect(toast).toHaveBeenCalledWith('文件已删除', 'error')
  expect(send).not.toHaveBeenCalled()
  expect(files.refresh).not.toHaveBeenCalled()
})
