// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { FileReadRevokedError } from '@gugu/core/shared/fileResolver'
import { onlineManager } from '@tanstack/react-query'
import { createReactHarness } from '../../../support/testHarness'

const t = vi.hoisted(() => (key: string) => key)
const state = vi.hoisted(() => ({ content: 1, finish: null as null | (() => void), bytesError: null as Error | null }))
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
// The bytes read are those the metadata handed to the read names (its sha256 starts with the content's number); the
// opener's read, with no metadata, is the content it was opened at.
const attachmentBytes = vi.hoisted(() => vi.fn(async (_source: unknown, _variant: unknown, _onLink: unknown, metadata?: FileMetadata) => {
  const content = metadata?.status === 'ready' && metadata.revision.sha256 ? Number(metadata.revision.sha256[0]) : 1
  if (state.bytesError && content !== 1) throw state.bytesError
  if (content === 2) await new Promise<void>(resolve => { state.finish = resolve })
  return { status: 'ready', blob: new Blob([`body v${content}`]), link: {}, acknowledged: Promise.resolve() }
}))
vi.mock('@/lib/attachmentBytes', async original => ({ ...await original<object>(), attachmentBytes }))
const readMetadata = vi.hoisted(() => vi.fn(async (): Promise<FileMetadata> => metadata(state.content)))
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), fileMetadata: readMetadata }))
vi.mock('@/lib/fileHost', async original => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder: async () => null }))
const readText = vi.hoisted(() => vi.fn(async () => ({ text: `document v${state.content}`, updatedAt: `revision-${state.content}` })))
vi.mock('@/lib/chatFolder', async original => ({ ...await original<object>(), readChatFolderText: readText }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))
const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
const { AppPeek } = await import('@/components/appSlot/AppPeek')
const { chatFileMetadata } = await import('@/lib/fileMetadataReplica')
const { followRendererSession, queryClient } = await import('@/lib/replica')
const readDefaults = queryClient.getQueryDefaults(['read-model:once'])
function metadata(content: number): FileMetadata {
  return { status: 'ready', revision: { source: 'managed-object', item_id: 'f1', file_name: 'notes.txt', content_type: 'text/plain', size_bytes: 16, sha256: String(content).repeat(64), updated_at: `revision-${content}` } }
}
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  queryClient.clear(); followRendererSession('SIGNED_IN', 'preview-reader')
  queryClient.setQueryDefaults(['read-model:once'], { retryDelay: () => 0 })
  state.content = 1; state.finish = null; state.bytesError = null
  readMetadata.mockReset(); readMetadata.mockImplementation(async () => metadata(state.content))
  attachmentBytes.mockClear(); readText.mockClear(); onlineManager.setOnline(true)
  harness = createReactHarness()
})
afterEach(() => { state.finish?.(); harness.cleanup(); queryClient.clear(); queryClient.setQueryDefaults(['read-model:once'], readDefaults); onlineManager.setOnline(true) })
const open = (document = false, itemId = 'f1') => harness.render(createElement(MessageFilePreview, {
  file: { kind: 'file', document, fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 16, source: { kind: 'item', itemId } }, onClose() {},
}))
it('follows three revisions in place, retaining the shown content and scroll while the next is read', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  const viewer = harness.container.querySelector<HTMLElement>('[data-file-selection]')!
  viewer.scrollTop = 420
  await act(async () => { chatFileMetadata.set(['f1'], metadata(2)) })
  await vi.waitFor(() => expect(state.finish).not.toBeNull())
  expect(harness.container.textContent).toContain('body v1')
  expect(harness.container.querySelector('[data-file-selection]')).toBe(viewer)
  await act(async () => { state.finish!() })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v2'))
  await act(async () => { chatFileMetadata.set(['f1'], metadata(3)) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v3'))
  expect(viewer.scrollTop).toBe(420)
  expect(harness.container.querySelector('[data-file-selection]')).toBe(viewer)
})
it('reads live text again when its stamp changes', async () => {
  await open(true)
  await vi.waitFor(() => expect(harness.container.textContent).toContain('document v1'))
  state.content = 3
  const next = metadata(1)
  if (next.status === 'ready') next.revision.updated_at = 'text-edit-3'
  await act(async () => { chatFileMetadata.set(['f1'], next) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('document v3'))
  expect(readText).toHaveBeenCalledTimes(2)
})
it('does not reread for changes to another file and removes a file that is gone', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  await act(async () => { chatFileMetadata.set(['other-file'], metadata(3)) })
  expect(attachmentBytes).toHaveBeenCalledTimes(1)
  await act(async () => { chatFileMetadata.set(['f1'], { status: 'gone', sha256: null }) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('attachmentView.fileGone'))
  expect(harness.container.textContent).not.toContain('body v1')
})
it('an App peek shows the file as it is now', async () => {
  await harness.render(createElement(AppPeek, { slotKey: 'peek', beside: true, onClose() {}, target: { kind: 'chat', detail: {
    chatId: 'chat1', itemId: 'f1', name: 'notes.txt', typedName: 'notes.txt',
    file: { document: false, contentType: 'text/plain', size: 16, readOnly: false }, choice: { kind: 'none' },
  } } }))
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  await act(async () => { chatFileMetadata.set(['f1'], metadata(3)) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v3'))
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
  await open(true)
  await vi.waitFor(() => expect(harness.container.textContent).toContain('document v1'))
  state.content = 3
  readMetadata.mockImplementation(async () => {
    const next = metadata(1)
    if (next.status === 'ready') { next.revision.item_id = 'f2'; next.revision.updated_at = 'revision-3' }
    return next
  })
  await open(true, 'f2')
  await vi.waitFor(() => expect(harness.container.textContent).toContain('document v3'))
  expect(readText).toHaveBeenCalledTimes(2)
})
it('keeps content through a failed metadata refresh, then follows the recovered current file', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  const viewer = harness.container.querySelector('[data-file-selection]')
  readMetadata.mockRejectedValueOnce(new TypeError('fetch failed'))
  await act(async () => { await chatFileMetadata.refresh('f1') })
  expect(harness.container.textContent).toContain('body v1')
  expect(harness.container.querySelector('[data-file-selection]')).toBe(viewer)
  state.content = 3
  await act(async () => { await chatFileMetadata.refresh('f1') })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v3'))
})
it('keeps the shown content when new bytes fail, and retries on a recovered metadata read', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  state.bytesError = Object.assign(new Error('temporary server failure'), { status: 503 })
  state.content = 3
  await act(async () => { await chatFileMetadata.refresh('f1') })
  // @@@one-retry-layer: the transfer already retried a busy server; the preview reads the replacement once.
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(2))
  expect(harness.container.textContent).toContain('body v1')
  // Let the final failed attempt settle before recovery.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  state.bytesError = null
  await act(async () => { await chatFileMetadata.refresh('f1') })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v3'))
})
it('takes down shown bytes when metadata explicitly refuses access', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  readMetadata.mockRejectedValueOnce(new FileReadRevokedError('access'))
  await act(async () => { await chatFileMetadata.refresh('f1') })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('attachmentView.fileNoAccess'))
  expect(harness.container.textContent).not.toContain('body v1')
})
it('takes down shown bytes when the replacement explicitly refuses access', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  state.bytesError = Object.assign(new Error('forbidden'), { status: 403 })
  state.content = 3
  await act(async () => { await chatFileMetadata.refresh('f1') })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('attachmentView.fileNoAccess'))
  expect(harness.container.textContent).not.toContain('body v1')
})
it('takes down expired content instead of retaining it as a temporary failure', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  await act(async () => { chatFileMetadata.set(['f1'], { status: 'expired', sha256: null }) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('attachmentView.fileExpired'))
  expect(harness.container.textContent).not.toContain('body v1')
})

it('drops the previous error without switching back to the opener while a new revision loads', async () => {
  // @@@one-retry-layer: the transfer's last word, said at once (the preview does not read it again by itself).
  attachmentBytes.mockRejectedValueOnce(Object.assign(new Error('temporary failure'), { status: 503 }))
  await open()
  await vi.waitFor(() => expect(harness.container.querySelector('[role="alert"]')).not.toBeNull())
  await act(async () => { chatFileMetadata.set(['f1'], metadata(2)) })
  await vi.waitFor(() => expect(state.finish).not.toBeNull())
  expect(harness.container.querySelector('[role="alert"]')).toBeNull()
  await act(async () => { state.finish!() })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v2'))
  expect(attachmentBytes).toHaveBeenCalledTimes(2)
})

function pendingBody() {
  const body = new Blob(['shared body'])
  const decode = vi.spyOn(body, 'text')
  const pending = Promise.withResolvers<void>()
  const read = async () => {
    await pending.promise
    return { status: 'ready', blob: body, link: {}, acknowledged: Promise.resolve() }
  }
  return {
    read, decode,
    async finish() {
      await act(async () => { pending.resolve() })
      await vi.waitFor(() => expect(queryClient.isFetching({ queryKey: ['read-model:once'] })).toBe(0))
    },
  }
}

it.each([0, 1])('decodes a shared read only for the %i previews still open when it finishes', async remaining => {
  const held = pendingBody()
  attachmentBytes.mockImplementationOnce(held.read).mockImplementationOnce(held.read)
  const preview = (key: string) => createElement(MessageFilePreview, {
    key, file: { kind: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 11, source: { kind: 'message', messageId: 'm' } }, onClose() {},
  })
  await harness.render([preview('closing'), preview('other')])
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(2))
  await harness.render(remaining ? [preview('other')] : null)
  await held.finish()
  if (remaining) await vi.waitFor(() => expect(harness.container.textContent).toContain('shared body'))
  expect(held.decode).toHaveBeenCalledTimes(remaining)
  expect(attachmentBytes).toHaveBeenCalledTimes(2)
})

it('skips decoding a superseded revision when it resolves after its replacement', async () => {
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v1'))
  const held = pendingBody()
  attachmentBytes.mockImplementationOnce(held.read)
  await act(async () => { chatFileMetadata.set(['f1'], metadata(2)) })
  await vi.waitFor(() => expect(attachmentBytes).toHaveBeenCalledTimes(2))
  await act(async () => { chatFileMetadata.set(['f1'], metadata(3)) })
  await vi.waitFor(() => expect(harness.container.textContent).toContain('body v3'))
  await held.finish()
  expect(held.decode).not.toHaveBeenCalled()
  expect(harness.container.textContent).toContain('body v3')
})

it('reuses the decoding on reopen and still takes the preview down on refusal', async () => {
  const body = new Blob(['same snapshot'])
  const decode = vi.spyOn(body, 'text')
  const server = Promise.withResolvers<void>()
  const read = { status: 'ready', blob: body, link: {}, acknowledged: server.promise }
  attachmentBytes.mockResolvedValueOnce(read).mockResolvedValueOnce(read)
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('same snapshot'))
  await harness.render(null)
  await open()
  await vi.waitFor(() => expect(harness.container.textContent).toContain('same snapshot'))
  expect(attachmentBytes).toHaveBeenCalledTimes(2)
  expect(decode).toHaveBeenCalledOnce()
  await act(async () => { server.reject(new FileReadRevokedError('access')) })
  await vi.waitFor(() => expect(harness.container.textContent).not.toContain('same snapshot'))
  expect(harness.container.textContent).toContain('attachmentView.fileNoAccess')
})
