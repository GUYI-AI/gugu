// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { onlineManager } from '@tanstack/react-query'
import { createReactHarness } from '../../../support/testHarness'

// gugu-supabase#677 review 6331412207: a file shared or forwarded into another room keeps its bytes' type in the message
// envelope (`text/plain` when those bytes were first `earlier.txt`), while the file itself is a video. A cold open (the
// opener knew only the envelope) must stream it as a video, not read it whole as text.
const t = vi.hoisted(() => (key: string) => key)
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
const attachmentBytes = vi.hoisted(() => vi.fn(async () => ({ status: 'ready', blob: new Blob(['not text']), link: {}, acknowledged: Promise.resolve() })))
const videoAddress = vi.hoisted(() => vi.fn(async (_source: unknown, _metadata?: unknown) => ({ url: 'https://cdn.invalid/clip', expiresAt: Date.now() + 60_000 })))
vi.mock('@/lib/attachmentBytes', async original => ({ ...await original<object>(), attachmentBytes, videoAddress }))
const video: FileMetadata = { status: 'ready', revision: { source: 'managed-object', item_id: 'shared', file_name: 'clip.MP4', content_type: 'video/mp4', size_bytes: 1717, sha256: 'a'.repeat(64), updated_at: 'r1' } }
const readMetadata = vi.hoisted(() => vi.fn<() => Promise<FileMetadata>>())
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), fileMetadata: readMetadata }))
vi.mock('@/lib/fileHost', async original => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder: async () => null }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))
const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
const { followRendererSession, queryClient } = await import('@/lib/replica')
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  queryClient.clear(); followRendererSession('SIGNED_IN', 'preview-reader'); onlineManager.setOnline(true)
  attachmentBytes.mockClear(); videoAddress.mockClear(); readMetadata.mockReset()
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); queryClient.clear(); onlineManager.setOnline(true) })
/** As a message card opens it with no metadata of its own: the envelope's name and type. */
const envelope = (fileMetadata?: FileMetadata) => ({ kind: 'file' as const, fileName: 'clip.MP4', mimeType: 'text/plain', sizeBytes: 1717,
  source: { kind: 'item' as const, itemId: 'shared' }, ...(fileMetadata ? { fileMetadata } : {}) })

it('a cold open waits for the file\'s own type, then streams the video; nothing is read whole', async () => {
  let answer!: (value: FileMetadata) => void
  readMetadata.mockImplementation(() => new Promise(resolve => { answer = resolve }))
  await harness.render(createElement(MessageFilePreview, { file: envelope(), onClose() {} }))
  await vi.waitFor(() => expect(readMetadata).toHaveBeenCalledTimes(1))
  // Until the file answers, no read starts on the envelope's type.
  expect(attachmentBytes).not.toHaveBeenCalled(); expect(videoAddress).not.toHaveBeenCalled()
  await act(async () => { answer(video) })
  await vi.waitFor(() => expect(videoAddress).toHaveBeenCalledTimes(1))
  // The answer it waited for goes to the read: the video's link is signed without resolving the file again.
  expect(videoAddress).toHaveBeenCalledWith({ kind: 'item', itemId: 'shared' }, video)
  await vi.waitFor(() => expect(harness.container.querySelector('video')).not.toBeNull())
  expect(attachmentBytes).not.toHaveBeenCalled()
})

it('an opener that knew the file is read at once, local-first: no wait for metadata', async () => {
  readMetadata.mockImplementation(() => new Promise(() => {}))
  await harness.render(createElement(MessageFilePreview, { file: { ...envelope(video), mimeType: 'video/mp4' }, onClose() {} }))
  await vi.waitFor(() => expect(videoAddress).toHaveBeenCalledTimes(1))
  expect(attachmentBytes).not.toHaveBeenCalled()
})

it('offline, a cold open reads the opener\'s file at once (there is no answer to wait for)', async () => {
  onlineManager.setOnline(false)
  await harness.render(createElement(MessageFilePreview, { file: envelope(), onClose() {} }))
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(1))
  expect(readMetadata).not.toHaveBeenCalled()
})

it('a cold open whose metadata read fails does not stay waiting: the opener\'s file is read', async () => {
  readMetadata.mockRejectedValue(Object.assign(new Error('Failed to fetch'), { code: 'NETWORK_ERROR' }))
  await harness.render(createElement(MessageFilePreview, { file: envelope(), onClose() {} }))
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(1), { timeout: 10_000 })
  expect(readMetadata).toHaveBeenCalled()
})
