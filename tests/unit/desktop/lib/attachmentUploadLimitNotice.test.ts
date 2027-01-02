// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

const notify = vi.hoisted(() => vi.fn())
vi.mock('@/lib/notices', () => ({ notify }))
vi.mock('@/lib/attachmentLocalCopies', () => ({ localAttachmentCopy: async () => null }))

it('says a refused transfer once as it stops, with no bubble on screen', async () => {
  let emit: (value: unknown) => void = () => {}
  vi.stubGlobal('electronAPI', undefined)
  Object.assign(window, { electronAPI: { invoke: vi.fn(), eventOn: (_channel: string, listener: typeof emit) => { emit = listener } } })
  await import('@/lib/files/attachmentUploads')
  const failed = { messageId: 'm1', sha256: 'a', name: 'notes.txt', loaded: 0, total: 1, attempt: 1, failed: true, final: true,
    reason: '你的文件存储已满（1 GB/1 GB），暂时传不了新文件。请清理不用的文件再上传。' }
  emit(failed)
  expect(notify).toHaveBeenCalledTimes(1)

  // The page reloads: its memory is empty, and the host says again what had stopped.
  notify.mockClear()
  vi.resetModules()
  await import('@/lib/files/attachmentUploads')
  emit({ ...failed, replay: true })
  expect(notify).not.toHaveBeenCalled()

  // Sent again and refused again: that is news.
  emit({ ...failed, failed: false, reason: undefined })
  emit(failed)
  expect(notify).toHaveBeenCalledTimes(1)
})
