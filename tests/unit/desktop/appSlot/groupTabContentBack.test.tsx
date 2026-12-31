// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { observable } from 'mobx'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { waitingItem } from '@renderer/features/chats/chat-tabs/chat-panel-item'

const tab = vi.hoisted(() => ({
  index: 0, opener: 'chat-panel', go: vi.fn(), close: vi.fn(), backLayer: vi.fn(), previewed: vi.fn(),
}))
vi.mock('@/components/chat/MessageFilePreview', () => ({ MessageFilePreview: ({ message, file }: { message: unknown; file: unknown }) => { tab.previewed({ message, file }); return null } }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('@/store/chatContext', () => ({ useChatStore: () => ({ chats: [] }) }))
vi.mock('@/components/chat/chatFolderName', () => ({ useChatFolderName: () => 'Files' }))
vi.mock('@/components/appSlot/appsHere', () => ({ appsHere: null }))
vi.mock('@/components/appSlot/AppPeekSlot', () => ({ AppPeekSlot: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('@/components/appSlot/PhoneAppFrame', () => ({ PhoneAppFrame: () => null }))
vi.mock('@/components/appSlot/useSlotMakesWay', () => ({ useSlotMakesWay: vi.fn() }))
vi.mock('@/components/ui/sheetStack', () => ({ useBackLayer: tab.backLayer }))
vi.mock('@/lib/replica', async (original) => ({ ...await original<typeof import('@/lib/replica')>(), useReplica: () => ({ state: 'unknown' }) }))
vi.mock('@/components/appBundle/packageReplicas', () => ({ sharedAppPackages: {} }))
vi.mock('@/components/appSlot/marketOffers', () => ({ marketOffers: {} }))
vi.mock('@/lib/fileHost', () => ({ useFileHost: () => null, openFileStorageSettings: vi.fn() }))
vi.mock('@renderer/features/apps/installed-apps', () => ({ useInstalledApps: () => ({ state: 'unknown' }) }))
vi.mock('@renderer/features/apps/app-surface-store', () => ({
  appSurfaceStore: { said: () => ({ badge: null, error: null }) },
  appTabTitle: (_app: unknown, label: string) => ({ label, tooltip: label }),
}))
vi.mock('@renderer/features/apps/peek-store', () => ({ peekStore: { of: () => undefined } }))
vi.mock('@renderer/features/chats/chat-tabs/chat-layouts', () => ({
  chatPaneOf: () => ({
    openerOf: () => ({ kind: tab.opener }),
    navigationOf: () => ({ index: tab.index, pages: [] }),
    registry: { has: () => true, get: (kind: string) => ({ conversation: kind === 'chat' }) },
    canGo: () => tab.index > 0,
    go: tab.go,
  }),
  closeChatTab: tab.close, panelFull: () => false, replacePanelItem: vi.fn(),
  chatTabShown: () => true, setPanelFull: vi.fn(), showChatOnly: vi.fn(),
}))
vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }))

const { GroupTabContent } = await import('@/components/appSlot/GroupTabContent')

it.each([
  { mobile: false, index: 0, closes: false },
  { mobile: true, index: 0, closes: true },
  { mobile: true, index: 1, closes: false },
])('goes back in history or closes its initial phone tab ($mobile, $index)', async ({ mobile, index, closes }) => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  tab.index = index
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    await act(async () => root.render(<GroupTabContent chatId="chat-1" tabId="file-1" mobile={mobile} tabbed={false}
      item={waitingItem('item-1', 'Report', 'load-1')} onOpenWith={vi.fn()} />))
    expect(host.querySelector('[data-testid="group-app-slot-opening"]')).not.toBeNull()
    const back = host.querySelector<HTMLButtonElement>('[data-testid="group-app-slot-back"]')!
    act(() => back.click())
    expect(tab.backLayer).toHaveBeenLastCalledWith(expect.any(Function), mobile)
    if (closes) {
      expect(tab.close).toHaveBeenCalledExactlyOnceWith('chat-1', 'file-1')
      expect(tab.go).not.toHaveBeenCalled()
    } else {
      expect(tab.close).not.toHaveBeenCalled()
      expect(tab.go).toHaveBeenCalledExactlyOnceWith('file-1', -1)
    }
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it("hands the file preview plain objects, not the tab's observable state", async () => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const message = { id: 'm1', chat_id: 'chat-1', file_metadata: { status: 'pending', sha256: null } } as unknown as MessageItem
  const item = observable({ kind: null, title: 'report.html', preview: { fileName: 'report.html', source: { kind: 'item', itemId: 'item-1' } } as never, message })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    await act(async () => root.render(<GroupTabContent chatId="chat-1" tabId="file-1" mobile={false} tabbed={false} item={item} onOpenWith={vi.fn()} />))
    // Forwarding stores the message and reading sends the file's source to main: neither can carry a proxy.
    expect(structuredClone(tab.previewed.mock.lastCall![0])).toMatchObject({ message, file: { source: { itemId: 'item-1' } } })
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
