import { act, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatTabPage } from '@/components/appSlot/ChatTabHosts'
import { GroupTabContent } from '@/components/appSlot/GroupTabContent'
import { useChatOpener } from '@/components/appSlot/useChatOpener'
import { RightPanel } from '@/components/chat/RightPanel'
import { PhoneChatPage } from '@/mobile/PhoneChatPage'
import { pressBack } from '@/components/ui/sheetStack'
import { useLinkNavigation } from '@/hooks/useLinkNavigation'
import { openLinkTarget } from '@/lib/guguLinks'
import { applyAppHostAction } from '@renderer/features/apps/host-action-handlers'
import { askChatFile, chatLayoutOf, openPanelItem } from '@renderer/features/chats/chat-tabs/chat-layouts'
import { folderItem } from '@renderer/features/chats/chat-tabs/chat-panel-item'
import { clickElement, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import '@/styles/tokens.css'
import '@renderer/index.css'

// The guest and its synthetic folder data are fixtures. Its window action, navigation host, waiting page,
// panel and back stack are real; no mounted component is asked to restore a folder by this test.
const file = 'sample.md'
const action = () => ({ kind: 'openChatFile' as const, itemId: file, fileName: file, intent: 'navigate' as const })
vi.mock('@/components/appSlot/PhoneAppFrame', () => ({
  PhoneAppFrame: ({ chatId, tabId, itemId, hidden }: { chatId: string; tabId: string; itemId?: string; hidden: boolean }) => {
    const [directory, setDirectory] = useState('/')
    if (itemId) return <article hidden={hidden} data-doc>Sample document</article>
    return <section hidden={hidden} data-directory={directory} style={{ overflow: 'auto', flex: 1 }}>
      {directory === '/' ? <button data-enter onClick={() => setDirectory('/Notes')}>Notes</button> : <>
        <div style={{ height: 440 }}>Notes / Synthetic files</div>
        <button data-file onClick={(event) => void applyAppHostAction({ origin: { extensionId: 'workspace', sessionId: null, pageId: null, chatId, tabId },
          action: { ...action(), chatId, viewState: { folder: directory, scrollTop: event.currentTarget.parentElement!.scrollTop } } })}>{file}</button>
        <div style={{ height: 950 }} />
      </>}
    </section>
  },
}))
vi.mock('@/components/appSlot/appsHere', () => ({ appsHere: { groupFileOpener: async ({ chatId }: { chatId: string }) => ({
  success: true, data: { name: file, typedName: file, chatId, itemId: file, file: { contentType: 'text/markdown' },
    choice: { kind: 'one', candidate: { tabKind: 'workspace.main', suffix: '' } } }
}) } }))
vi.mock('@/components/appSlot/AppPeekSlot', () => ({ AppPeekSlot: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@/components/appSlot/useSlotMakesWay', () => ({ useSlotMakesWay: () => {} }))
vi.mock('@/components/chat/chatFolderName', () => ({ useChatFolderName: () => 'Files' }))
vi.mock('@/lib/replica', async original => ({ ...await original<object>(), useReplica: () => ({ state: 'value', value: [] }) }))
vi.mock('@/lib/fileHost', async original => ({ ...await original<object>(), useFileHost: () => null }))
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), localFileRevision: async () => ({}) }))
vi.mock('@renderer/features/apps/installed-apps', async original => ({ ...await original<object>(), useInstalledApps: () => ({ state: 'value', value: {
  quit: [], manifests: [], tabTitle: () => 'Files', manifestFor: () => null, isChatFile: () => true, origins: {} } }) }))

function Room({ id }: { id: string }) {
  const opener = useChatOpener(id)
  useLinkNavigation({ ownerId: 'synthetic', chats: () => [{ id, kind: 'group' } as ChatItem], readChat: async () => undefined,
    openChat: () => {}, openApp: () => {}, openOwnApp: () => {}, openShareRoute: () => {},
    openFile: (chatId, target, source, resolved) => askChatFile(chatId, { itemId: target.itemId, opener: resolved, message: source.message }) })
  return <main style={{position: 'relative', width: '100vw', height: '100vh'}}>
    <aside data-mobile-tab-pager />
    <PhoneChatPage mobile shown enabled desktopShown={false} place={id} onBack={() => {throw new Error('underlying chat was dismissed')}} ref={null}>
    <div data-chat style={{position:'absolute', inset:0, background:'#dbeaf3', padding:12}}>
      <strong>Group chat</strong><p>Rin: Could you check the project notes?</p><button data-folder onClick={() => openPanelItem(id, folderItem())}>Files</button>
    <button data-attachment onClick={() => void openLinkTarget({ kind: 'file', itemId: file }, { chatId: id, fileName: file, message: { chat_id: id } as MessageItem })}>Chat attachment</button></div>
    <ChatTabPage chatId={id} info={() => null} panel={({ tabId, item }) => <RightPanel><GroupTabContent chatId={id} tabId={tabId}
      item={item} mobile tabbed={false} visible onOpenWith={opener.openWith} /></RightPanel>} />
  </PhoneChatPage></main>
}
const harnesses: ReturnType<typeof createReactHarness>[] = []
afterEach(() => { harnesses.splice(0).forEach(h => h.cleanup()) })
const el = (selector: string) => document.querySelector<HTMLElement>(selector)
async function mount(id: string) {
  await page.viewport(390, 844)
  const harness = createReactHarness()
  harnesses.push(harness)
  chatLayoutOf(id).setDimensions(390, 844)
  await renderWithAppProviders(harness, <Room id={id} />, { chat: { chats: [{ id, kind: 'group' } as ChatItem] }, contacts: {} })
}

it.each(['header', 'native', 'edge'])('return by %s keeps the original folder and its scroll', async mode => {
  const id = 'folder-return-' + mode
  await mount(id)
  await clickElement(el('[data-folder]')!)
  await until('folder appears', () => !!el('[data-enter]'))
  await clickElement(el('[data-enter]')!)
  const folder = el('[data-directory="/Notes"]')!
  folder.scrollTop = 300
  await clickElement(el('[data-file]')!)
  await until('file appears', () => !!el('[data-doc]'))
  if (mode === 'header') await clickElement(el('[data-testid="group-app-slot"] button')!)
  else {
    if (mode === 'edge') {
      for (const [phase, progress] of [['started', 0], ['progressed', 0.75]]) {
        window.dispatchEvent(new CustomEvent('gugu:native-back-progress', {detail: {phase, progress}}))
      }
      expect(el('[data-shell-chat-detail]')!.style.transform).toBe('')
    }
    await act(async () => pressBack())
  }
  await until('folder is shown again', () => !!el('[data-directory]:not([hidden])'))
  expect(el('[data-directory]')).toBe(folder)
  expect(folder.scrollTop).toBe(300)
})

it('returns a file opened from chat straight to chat', async () => {
  await mount('chat-return')
  await clickElement(el('[data-attachment]')!)
  await until('file appears', () => !!el('[data-doc]'))
  await act(async () => pressBack())
  await until('chat alone', () => !el('[data-testid="group-app-slot"]'))
  expect(el('[data-chat]')).not.toBeNull()
})
