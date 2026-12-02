// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { FileReadRevokedError } from '@gugu/core/shared/fileResolver'
import { onlineManager } from '@tanstack/react-query'
import { createReactHarness } from '../../../support/testHarness'

const t = vi.hoisted(() => (key: string) => key)
const state = vi.hoisted(() => ({ version: 1, finish: null as null | (() => void), bytesError: null as Error | null }))
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
const attachmentBytes = vi.hoisted(() => vi.fn(async (source: { version?: number }) => {
  const version = source.version ?? 1
  if (state.bytesError && version !== 1) throw state.bytesError
  if (version === 2) await new Promise<void>(resolve => { state.finish = resolve })
  return { status: 'ready', blob: new Blob([`body v${version}`]), link: {}, acknowledged: Promise.resolve() }
}))
vi.mock('@/lib/attachmentBytes', async original => ({ ...await original<object>(), attachmentBytes }))
const readMetadata = vi.hoisted(() => vi.fn(async (): Promise<FileMetadata> => metadata(state.version)))
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), fileMetadata: readMetadata }))
vi.mock('@/lib/fileHost', async original => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder: async () => null }))
const readText = vi.hoisted(() => vi.fn(async () => ({ text: `document v${state.version}`, updatedAt: `revision-${state.version}` })))
vi.mock('@/lib/chatFolder', async original => ({ ...await original<object>(), readChatFolderText: readText }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))
const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
const { AppPeek } = await import('@/components/appSlot/AppPeek')
const { chatFileMetadata } = await import('@/lib/fileMetadataReplica')
const { followRendererSession, queryClient } = await import('@/lib/replica')
const readDefaults = queryClient.getQueryDefaults(['read-model:once'])
function metadata(version: number): FileMetadata {
  return { status: 'ready', revision: { source: 'managed-object', item_id: 'f1', version, file_name: 'notes.txt', content_type: 'text/plain', size_bytes: 16, sha256: String(version).repeat(64), updated_at: `revision-${version}` } }
}
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  queryClient.clear(); followRendererSession('SIGNED_IN', 'preview-reader')
  queryClient.setQueryDefaults(['read-model:once'], { retryDelay: () => 0 })
  state.version = 1; state.finish = null; state.bytesError = null
  readMetadata.mockReset(); readMetadata.mockImplementation(async () => metadata(state.version))
  attachmentBytes.mockClear(); readText.mockClear(); onlineManager.setOnline(true)
  harness = createReactHarness()
})
afterEach(() => { state.finish?.(); harness.cleanup(); queryClient.clear(); queryClient.setQueryDefaults(['read-model:once'], readDefaults); onlineManager.setOnline(true) })
const open = (version?: number, document = false, itemId = 'f1') => harness.render(createElement(MessageFilePreview, {
  file: { kind: 'file', document, followLatest: version === undefined, fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 16, source: { kind: 'item', itemId, version: version ?? 1 } }, onClose() {},
}))
it('follows three revisions in place, retaining the shown content and scroll while the next is read', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  const viewer = harness.container.querySelector<HTMLElement>('[data-file-selection]')!
  viewer.scrollTop = 420
  await act(async () => { chatFileMetadata.set(['f1', null], metadata(2)) })
  await vi.waitFor(() => expect(state.finish).not.toBeNull())
  expect(harness.container.textContent).toContain('body v1')
  expect(harness.container.querySelector('[data-file-selection]')).toBe(viewer)
  await act(async () => { state.finish!() })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v2'))
  await act(async () => { chatFileMetadata.set(['f1', null], metadata(3)) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v3'))
  expect(viewer.scrollTop).toBe(420)
  expect(harness.container.querySelector('[data-file-selection]')).toBe(viewer)
})
it('keeps an explicitly named version when the current file changes', async () => {
  await open(1)
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  await act(async () => { chatFileMetadata.set(['f1', null], metadata(3)) })
  expect(harness.container.textContent).toContain('body v1')
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
})
it('reads live text again when updated_at changes without a new history version', async () => {
  await open(undefined, true)
  await vi.waitFor(() => expect(harness.container.textContent).toContain('document v1'))
  state.version = 3
  const next = metadata(1)
  if (next.status === 'ready') next.revision.updated_at = 'text-edit-3'
  await act(async () => { chatFileMetadata.set(['f1', null], next) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('document v3'))
  expect(readText).toHaveBeenCalledTimes(2)
})
it('does not reread for changes to another file and removes a file that is gone', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  await act(async () => { chatFileMetadata.set(['other-file', null], metadata(3)) })
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
  await act(async () => { chatFileMetadata.set(['f1', null], { status: 'gone', sha256: null }) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('attachmentView.fileGone'))
  expect(harness.container.textContent).not.toContain('body v1')
})
it.each([undefined, 1])('an App peek retains its current-file or snapshot intent (%s)', async snapshot => {
  await harness.render(createElement(AppPeek, { slotKey: 'peek', beside: true, onClose() {}, target: { kind: 'chat', detail: {
    chatId: 'chat1', itemId: 'f1', name: 'notes.txt', typedName: 'notes.txt', snapshot,
    file: { document: false, contentType: 'text/plain', version: 1, size: 16 }, choice: { kind: 'none' },
  } } }))
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  await act(async () => { chatFileMetadata.set(['f1', null], metadata(3)) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain(snapshot ? 'body v1' : 'body v3'))
})
it('opens this machine\'s bytes while offline without waiting for metadata', async () => {
  onlineManager.setOnline(false)
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  expect(readMetadata).not.toHaveBeenCalled()
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
})
it('does not read the same bytes again when the first metadata answer arrives', async () => {
  let answer!: (value: FileMetadata) => void
  readMetadata.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  await act(async () => { answer(metadata(1)) })
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
})
it('starts a different document with its own content stamp without reading it twice', async () => {
  await open(undefined, true)
  await vi.waitFor(() => expect(harness.container.textContent).toContain('document v1'))
  state.version = 3
  readMetadata.mockImplementation(async () => {
    const next = metadata(1)
    if (next.status === 'ready') { next.revision.item_id = 'f2'; next.revision.updated_at = 'revision-3' }
    return next
  })
  await open(undefined, true, 'f2')
  await vi.waitFor(() => expect(harness.container.textContent).toContain('document v3'))
  expect(readText).toHaveBeenCalledTimes(2)
})
it('keeps content through a failed metadata refresh, then follows the recovered current file', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  const viewer = harness.container.querySelector('[data-file-selection]')
  readMetadata.mockRejectedValueOnce(new TypeError('fetch failed'))
  await act(async () => { await chatFileMetadata.refresh('f1', null) })
  expect(harness.container.textContent).toContain('body v1')
  expect(harness.container.querySelector('[data-file-selection]')).toBe(viewer)
  state.version = 3
  await act(async () => { await chatFileMetadata.refresh('f1', null) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v3'))
})
it('keeps the shown version when new bytes fail, and retries on a recovered metadata read', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  state.bytesError = Object.assign(new Error('temporary server failure'), { status: 503 })
  state.version = 3
  await act(async () => { await chatFileMetadata.refresh('f1', null) })
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(5))
  expect(harness.container.textContent).toContain('body v1')
  // Let the final failed attempt settle before recovery.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  state.bytesError = null
  await act(async () => { await chatFileMetadata.refresh('f1', null) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v3'))
})
it('takes down shown bytes when metadata explicitly refuses access', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  readMetadata.mockRejectedValueOnce(new FileReadRevokedError('access'))
  await act(async () => { await chatFileMetadata.refresh('f1', null) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('attachmentView.fileNoAccess'))
  expect(harness.container.textContent).not.toContain('body v1')
})
it('takes down shown bytes when the replacement explicitly refuses access', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  state.bytesError = Object.assign(new Error('forbidden'), { status: 403 })
  state.version = 3
  await act(async () => { await chatFileMetadata.refresh('f1', null) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('attachmentView.fileNoAccess'))
  expect(harness.container.textContent).not.toContain('body v1')
})
it('takes down expired content instead of retaining it as a temporary failure', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  await act(async () => { chatFileMetadata.set(['f1', null], { status: 'expired', sha256: null }) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('attachmentView.fileExpired'))
  expect(harness.container.textContent).not.toContain('body v1')
})
