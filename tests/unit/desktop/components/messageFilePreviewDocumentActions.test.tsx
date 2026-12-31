// @vitest-environment jsdom
// A chat folder's text document is a chat file like any other: its preview gets the same system rows as its message,
// and its Download goes the one way a message's does, so this computer remembers where it was saved.
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import type { MessageActionItem } from '../../../../apps/desktop/src/components/chat/messageActionItems'

const t = vi.hoisted(() => (key: string) => key)
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
const downloadAttachment = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/attachmentBytes', async original => ({ ...await original<object>(), downloadAttachment }))
vi.mock('@/lib/chatFolder', async original => ({ ...await original<object>(), readChatFolderText: async () => ({ text: '<p>board</p>', updatedAt: 'one' }) }))
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), fileMetadata: async () => ({ status: 'failed', sha256: null }) }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))
const panel = vi.hoisted(() => ({ props: null as null | { fileSource?: unknown; actions: MessageActionItem[] } }))
vi.mock('@/components/chat/MessageFilePreviewPanel', () => ({ MessageFilePreviewPanel: (props: NonNullable<typeof panel.props>) => { panel.props = props; return null } }))
const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
const { followRendererSession, queryClient } = await import('@/lib/replica')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { queryClient.clear(); followRendererSession('SIGNED_IN', 'preview-reader'); panel.props = null; downloadAttachment.mockClear(); harness = createReactHarness() })
afterEach(() => { harness.cleanup(); queryClient.clear() })

it('offers a text document its system rows and downloads it the way its message does', async () => {
  const source = { kind: 'item' as const, itemId: 'board' }
  await harness.render(createElement(MessageFilePreview, { file: { kind: 'file', document: true, fileName: 'board.html', mimeType: 'text/html', sizeBytes: 12, source }, onClose() {} }))
  await vi.waitFor(() => expect(panel.props).not.toBeNull())
  expect(panel.props!.fileSource).toEqual(source)
  await act(async () => panel.props!.actions.find(item => item.key === 'download')!.onSelect!())
  expect(downloadAttachment).toHaveBeenCalledWith(source, 'board.html')
})
