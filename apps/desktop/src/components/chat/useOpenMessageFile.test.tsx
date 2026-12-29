// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { useChatOpener } from '../appSlot/useChatOpener'
import { OPEN_LINK_TARGET, OpenOffline, OpenSuperseded, type LinkNavigation } from '../../lib/guguLinks'
import { openMessageFile } from '../../lib/messages/followConversationLink'
import { settleSentFileSource } from '../../lib/messages/sentFileSource'
import { peekChatAsk, panelTabsOf } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { useOpenMessageFile } from './useOpenMessageFile'

vi.mock('react-i18next', async (original) => ({ ...await original<object>(), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../platform', async (original) => {
  const real = await original<typeof import('../../platform')>()
  return { ...real, platform: { ...real.platform, kind: 'electron' } }
})
vi.mock('../appSlot/appsHere', () => ({ appsHere: {} }))
vi.mock('../../lib/supabase', async (original) => ({ ...await original<object>(), getCurrentAuthUserId: async () => 'owner', chatDb: { rpc: async () => ({ error: null }) } }))
vi.mock('../../lib/fileAccess', async (original) => ({ ...await original<object>(), localFileRevision: async () => null }))
const openImage = vi.hoisted(() => vi.fn())
vi.mock('../../lib/attachmentBytes', async (original) => ({ ...await original<object>(), openAttachmentImage: openImage }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const content = '[附件] clip.mp4 (video/mp4)\n[Size] 2048\n[Kind] file'
const message = (id: string, chatId: string, extra: Partial<MessageItem>) =>
  ({ id, chat_id: chatId, content, content_type: 'attachment', is_whisper: true, ...extra }) as MessageItem
const fileOf = (row: MessageItem) => parseAttachmentContent(row.content, row)!

let root: Root
let open: ReturnType<typeof useOpenMessageFile>
const toast = vi.fn()
function Chat({ id }: { id: string }) {
  useChatOpener(id)
  open = useOpenMessageFile(id, toast)
  return null
}
const show = (id: string) => act(async () => root.render(<Chat id={id} />))
const click = (row: MessageItem) => act(async () => open(fileOf(row), row))

beforeEach(() => { toast.mockClear(); root = createRoot(document.createElement('div')) })
afterEach(() => act(() => root.unmount()))

it('a whispered file, in no folder, opens as a tab beside the chat, read by its message', async () => {
  await show('whisper-chat')
  const row = message('w1', 'whisper-chat', { file_blob_id: 'blob' })
  await click(row)
  await click(row)
  const tabs = panelTabsOf('whisper-chat')
  expect(tabs).toHaveLength(1)
  expect(tabs[0]!.item).toMatchObject({ kind: null, title: 'clip.mp4', message: { id: 'w1' }, preview: { source: { kind: 'message', messageId: 'w1' } } })
  expect(tabs[0]!.item.itemId).toBeUndefined()
})

it('a whispered file still being sent opens once it is sent, ❌ an error for want of a folder item', async () => {
  await show('sending-chat')
  await click(message('w2', 'sending-chat', { local_send_state: 'sending', content: content.replace('[Size]', '[URL] blob:clip\n[Size]') }))
  expect(panelTabsOf('sending-chat')).toHaveLength(0)
  await act(async () => settleSentFileSource('w2', { id: 'w2', file_item_id: null }))
  expect(panelTabsOf('sending-chat').map(tab => tab.item.preview?.source)).toEqual([{ kind: 'message', messageId: 'w2' }])
  expect(toast).not.toHaveBeenCalled()
})

it('a picture, whispered or not, opens in the viewer and no tab', async () => {
  await show('picture-chat')
  await click(message('p1', 'picture-chat', { file_blob_id: 'blob', content: '[附件] photo.png (image/png)\n[Size] 2048\n[Kind] image' }))
  expect(openImage).toHaveBeenCalledExactlyOnceWith({ kind: 'message', messageId: 'p1' }, 'photo.png', { chatId: 'picture-chat', messageId: 'p1' })
  expect(panelTabsOf('picture-chat')).toHaveLength(0)
})

/** A folder file is asked of the shell, which answers `reply` (undefined: opened). */
async function clickFolderFile(chatId: string, reply?: Error) {
  const asked: LinkNavigation[] = []
  const shell = (event: Event) => {
    event.preventDefault()
    const { detail } = event as CustomEvent<LinkNavigation>
    asked.push(detail)
    if (reply) detail.reject(reply)
    else detail.resolve()
  }
  window.addEventListener(OPEN_LINK_TARGET, shell)
  try {
    await show(chatId)
    await click(message('m1', chatId, { is_whisper: false, file_item_id: 'item-1' }))
  } finally { window.removeEventListener(OPEN_LINK_TARGET, shell) }
  return asked
}

it('a folder file is asked of the shell by its item, with the message it was clicked in', async () => {
  expect(await clickFolderFile('folder-chat')).toMatchObject([{ target: { kind: 'file', itemId: 'item-1' }, fileName: 'clip.mp4', message: { id: 'm1' } }])
  expect(panelTabsOf('folder-chat')).toHaveLength(0)
})

it('@@@open-offline: a folder file whose opener cannot be asked opens in the same place', async () => {
  await clickFolderFile('offline-chat', new OpenOffline(new Error('offline')))
  expect(panelTabsOf('offline-chat').map(tab => tab.item)).toMatchObject([{ kind: null, itemId: 'item-1', preview: { source: { kind: 'item', itemId: 'item-1' } } }])
})

it('says why a folder file did not open, and nothing when another file took its place', async () => {
  await clickFolderFile('superseded-chat', new OpenSuperseded())
  expect(toast).not.toHaveBeenCalled()
  await clickFolderFile('failed-chat', new Error('Group file unavailable'))
  expect(toast).toHaveBeenCalledExactlyOnceWith('chatArea.downloadFailed', 'error', 'Group file unavailable')
  expect(panelTabsOf('failed-chat')).toHaveLength(0)
})

it('on a session page it is asked of that page, ❌ handed to the system', async () => {
  const page = { kind: 'session' as const, projectId: 'project', sessionId: 'session' }
  const row = message('w3', 'page-chat', { file_blob_id: 'blob' })
  openMessageFile(fileOf(row), row, page)
  await vi.waitFor(() => expect(peekChatAsk('page-chat')).toMatchObject({ asked: page, preview: { source: { kind: 'message', messageId: 'w3' } } }))
})
