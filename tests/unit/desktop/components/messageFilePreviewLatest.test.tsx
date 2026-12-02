// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { createReactHarness } from '../../../support/testHarness'

const t = vi.hoisted(() => (key: string) => key)
const state = vi.hoisted(() => ({ version: 1, finish: null as null | (() => void) }))
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
const attachmentBytes = vi.hoisted(() => vi.fn(async (source: { version?: number }) => {
  const version = source.version ?? 1
  if (version === 2) await new Promise<void>(resolve => { state.finish = resolve })
  return { status: 'ready', blob: new Blob([`body v${version}`]), link: {}, acknowledged: Promise.resolve() }
}))
vi.mock('@/lib/attachmentBytes', async original => ({ ...await original<object>(), attachmentBytes }))
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), fileMetadata: async () => metadata(state.version) }))
vi.mock('@/lib/fileHost', async original => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder: async () => null }))
const readText = vi.hoisted(() => vi.fn(async () => ({ text: `document v${state.version}` })))
vi.mock('@/lib/chatFolder', async original => ({ ...await original<object>(), readChatFolderText: readText }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))
const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
const { AppPeek } = await import('@/components/appSlot/AppPeek')
const { chatFileMetadata } = await import('@/lib/fileMetadataReplica')
const { followRendererSession, queryClient } = await import('@/lib/replica')
function metadata(version: number): FileMetadata {
  return { status: 'ready', revision: { source: 'managed-object', item_id: 'f1', version, file_name: 'notes.txt', content_type: 'text/plain', size_bytes: 16, sha256: String(version).repeat(64), updated_at: `revision-${version}` } }
}
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  queryClient.clear(); followRendererSession('SIGNED_IN', 'preview-reader')
  state.version = 1; state.finish = null; attachmentBytes.mockClear(); readText.mockClear()
  harness = createReactHarness()
})
afterEach(() => { state.finish?.(); harness.cleanup(); queryClient.clear() })
const open = (version?: number, document = false) => harness.render(createElement(MessageFilePreview, {
  file: { kind: 'file', document, followLatest: version === undefined, fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 16, source: { kind: 'item', itemId: 'f1', version: version ?? 1 } }, onClose() {},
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
