// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { onlineManager } from '@tanstack/react-query'
import { createReactHarness } from '../../../support/testHarness'

// gugu-supabase#677 review 6331412207: a file shared or forwarded into another room keeps its bytes' type in the message
// envelope (`text/plain` when those bytes were first `earlier.txt`), while the file itself is a video. A cold open (the
// opener knew only the envelope) must stream it as a video, not read it whole as text (review 6331685949 for the rest).
const t = vi.hoisted(() => (key: string) => key)
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
/** The type the server holds for the file: the cloud preview provider refuses a video link for any other (fileProviders). */
const server = vi.hoisted(() => ({ type: 'video/mp4' }))
/** The bytes a whole read received, as it resolved them (a cache miss resolves the file afresh). */
const received = vi.hoisted(() => ({ sha256: 'a'.repeat(64) }))
const attachmentBytes = vi.hoisted(() => vi.fn(async () => ({ status: 'ready', blob: new Blob(['plain words']), link: { sha256: received.sha256 }, acknowledged: Promise.resolve() })))
const videoAddress = vi.hoisted(() => vi.fn(async (_source: unknown) => {
  if (!server.type.startsWith('video/')) throw new Error('File has no media preview')
  return { videoUrl: 'https://cdn.invalid/clip', expiresAt: Date.now() + 60_000, release: async () => {} }
}))
vi.mock('@/lib/attachmentBytes', async original => ({ ...await original<object>(), attachmentBytes, videoAddress }))
const answer = (content_type: string): FileMetadata => ({ status: 'ready', revision: { source: 'managed-object', item_id: 'shared', file_name: 'clip.MP4', content_type, size_bytes: 1717, sha256: 'a'.repeat(64), updated_at: 'r1' } })
const readMetadata = vi.hoisted(() => vi.fn<() => Promise<FileMetadata>>())
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), fileMetadata: readMetadata }))
vi.mock('@/lib/fileHost', async original => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder: async () => null }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))
const { MessageFilePreview, COLD_OPEN_TYPE_WAIT_MS } = await import('@/components/chat/MessageFilePreview')
const { followRendererSession, queryClient } = await import('@/lib/replica')
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  queryClient.clear(); followRendererSession('SIGNED_IN', 'preview-reader'); onlineManager.setOnline(true); server.type = 'video/mp4'; received.sha256 = 'a'.repeat(64)
  attachmentBytes.mockClear(); videoAddress.mockClear(); readMetadata.mockReset()
  harness = createReactHarness()
})
afterEach(() => { vi.useRealTimers(); harness.cleanup(); queryClient.clear(); onlineManager.setOnline(true) })
/** As a message card opens it with no metadata of its own: the envelope's name and type. */
const envelope = (fileMetadata?: FileMetadata) => ({ kind: 'file' as const, fileName: 'clip.MP4', mimeType: 'text/plain', sizeBytes: 1717,
  source: { kind: 'item' as const, itemId: 'shared' }, ...(fileMetadata ? { fileMetadata } : {}) })
const open = (file = envelope()) => harness.render(createElement(MessageFilePreview, { file, onClose() {} }))

it('a cold open waits for the file\'s own type, then streams the video; nothing is read whole', async () => {
  let reply!: (value: FileMetadata) => void
  readMetadata.mockImplementation(() => new Promise(resolve => { reply = resolve }))
  await open()
  await vi.waitFor(() => expect(readMetadata).toHaveBeenCalledTimes(1))
  // Until the file answers, no read starts on the envelope's type.
  expect(attachmentBytes).not.toHaveBeenCalled(); expect(videoAddress).not.toHaveBeenCalled()
  await act(async () => { reply(answer('video/mp4')) })
  await vi.waitFor(() => expect(harness.container.querySelector('video')).not.toBeNull())
  // The video's own read resolves the file afresh (authorization before this machine's copy is used): no metadata passed.
  expect(videoAddress).toHaveBeenCalledTimes(1)
  expect(videoAddress.mock.calls[0]).toEqual([{ kind: 'item', itemId: 'shared' }])
  expect(attachmentBytes).not.toHaveBeenCalled()
})

it('a generic type in the file\'s answer is not taken: the opener\'s file is read, not refused as a video', async () => {
  server.type = 'application/octet-stream'
  readMetadata.mockResolvedValue(answer('application/octet-stream'))
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('plain words'))
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
  expect(harness.container.textContent).not.toContain('attachmentView.fileUnavailable')
})

it('a generic type does not turn shown text into a video after the first read either (6331834388)', async () => {
  // This machine's copy would stream (as the local-cache path answers): only the type decides, and generic says nothing.
  readMetadata.mockResolvedValue(answer('application/octet-stream'))
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('plain words'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(videoAddress).not.toHaveBeenCalled()
  expect(harness.container.querySelector('video')).toBeNull()
  expect(harness.container.textContent).toContain('plain words')
})

it('a generic answer under a new name keeps the shown text: no other viewer, no second read (6332115524)', async () => {
  const renamed = answer('application/octet-stream')
  if (renamed.status === 'ready') renamed.revision.file_name = 'notes.pdf'
  readMetadata.mockResolvedValue(renamed)
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('plain words'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
  expect(videoAddress).not.toHaveBeenCalled()
  expect(harness.container.textContent).toContain('plain words')
})

it('the same bytes refreshed with a generic type keep the kind they were shown as (6332261895)', async () => {
  const pdf = answer('application/pdf'), generic = answer('application/octet-stream')
  if (pdf.status === 'ready' && generic.status === 'ready') { pdf.revision.file_name = 'notes.pdf'; generic.revision.file_name = 'notes.pdf' }
  readMetadata.mockResolvedValueOnce(pdf).mockResolvedValue(generic)
  await open()
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(1))
  const { chatFileMetadata } = await import('@/lib/fileMetadataReplica')
  await act(async () => { await chatFileMetadata.fetch('shared') })
  await vi.waitFor(() => expect(readMetadata).toHaveBeenCalledTimes(2))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  // Read once, as the PDF it was confirmed to be: the generic refresh reads nothing again as the opener's text.
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
  expect(harness.container.textContent).not.toContain('plain words')
})

it('the kind is kept by the bytes the read received, not by the answer that chose the first viewer (6332466242)', async () => {
  // The answer names PDF A; the read, resolving afresh, receives PDF B; the refresh names B with a generic type.
  const a = answer('application/pdf'), b = answer('application/octet-stream')
  if (a.status === 'ready' && b.status === 'ready') { a.revision.file_name = b.revision.file_name = 'notes.pdf'; b.revision.sha256 = 'b'.repeat(64); b.revision.updated_at = 'r2' }
  received.sha256 = 'b'.repeat(64)
  readMetadata.mockResolvedValueOnce(a).mockResolvedValue(b)
  await open()
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(1))
  const { chatFileMetadata } = await import('@/lib/fileMetadataReplica')
  await act(async () => { await chatFileMetadata.fetch('shared') })
  await vi.waitFor(() => expect(readMetadata).toHaveBeenCalledTimes(2))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(harness.container.textContent).not.toContain('plain words')
})

it('an answer that never comes holds the first read at most COLD_OPEN_TYPE_WAIT_MS, then the opener\'s file is read', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  readMetadata.mockImplementation(() => new Promise(() => {}))
  await open()
  await act(async () => { await vi.advanceTimersByTimeAsync(COLD_OPEN_TYPE_WAIT_MS - 100) })
  expect(attachmentBytes).not.toHaveBeenCalled()
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
})

it('an opener that knew the file is read at once, local-first: no wait for metadata', async () => {
  readMetadata.mockImplementation(() => new Promise(() => {}))
  await open({ ...envelope(answer('video/mp4')), mimeType: 'video/mp4' })
  await vi.waitFor(() => expect(videoAddress).toHaveBeenCalledTimes(1))
  expect(attachmentBytes).not.toHaveBeenCalled()
})

it('offline, a cold open reads the opener\'s file at once (there is no answer to wait for)', async () => {
  onlineManager.setOnline(false)
  await open()
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(1))
  expect(readMetadata).not.toHaveBeenCalled()
})

it('a cold open whose metadata read fails does not stay waiting: the opener\'s file is read', async () => {
  readMetadata.mockRejectedValue(Object.assign(new Error('Failed to fetch'), { code: 'NETWORK_ERROR' }))
  await open()
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(1), { timeout: 10_000 })
  expect(readMetadata).toHaveBeenCalled()
})
