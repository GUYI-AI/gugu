vi.mock('../../../../apps/desktop/src/components/appSlot/OwnedAgentResourcesHost', () => ({ OwnedAgentResourcesHost: () => null }))
const resourceHosts = vi.hoisted(() => ({ host: vi.fn(), suspend: vi.fn(), resume: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/ownedAgentResources', () => ({ hostOwnedAgentResources: resourceHosts.host, suspendOwnedAgentResources: resourceHosts.suspend, resumeOwnedAgentResources: resourceHosts.resume }))
vi.mock('../../../../apps/desktop/src/hooks/useOutboxHost', () => ({ OutboxHost: () => null }))
// @vitest-environment jsdom
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '../../../../apps/desktop/src/lib/identityDirectoryBridge'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { act, useEffect, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createDraftWriter } from '../../../../apps/desktop/src/store/chatDraftWrites'
import { MainLayout } from '../../../../apps/desktop/src/layouts/MainLayout'
import type { DraftAttachment } from '../../../../apps/desktop/src/store/chatContext'
import { AUTOMATION_TEST_IDS } from '../../../../apps/desktop/src/lib/automationDom'
import { UI_EVENTS } from '../../../../apps/desktop/src/lib/uiEvents'
import { publishChatSummaries } from '../../../../apps/desktop/src/lib/chatSummariesBridge'
import { openLinkTarget } from '../../../../apps/desktop/src/lib/guguLinks'
import { conversationLink, parseGuguLink } from '@gugu/core/shared/ui/guguLink'
import { ToastContext } from '../../../../apps/desktop/src/components/toastContext'
import { clickElement, createNode, createReactHarness, message, unread, waitForCondition } from '../../../support/testHarness'
import { notify } from '../../../../apps/desktop/src/lib/notices'
import { i18n } from '../../../../apps/desktop/src/i18n/runtime'
import { chatOnScreen } from '../../../../apps/desktop/src/lib/onScreenChat'
import { askChat, takeChatAsk } from '../../../../apps/desktop/src/session/renderer/features/chats/chat-tabs/chat-layouts'
import { APP_OPEN_WITH_EVENT, APP_OPEN_IN_CHAT_EVENT, APP_COMPOSE_EVENT, APP_SHOW_SESSION_EVENT } from '../../../../apps/desktop/src/session/shared/extensions/app-runtime-protocol'
import { sheetStack } from '../../../../apps/desktop/src/components/ui/sheetStack'
import { installShellIdentityBridge, publishShellIdentity } from '../../../../apps/desktop/src/lib/shellIdentity'
import { ASSISTANT_APP_ID } from '../../../../apps/desktop/src/lib/retiredAssistant'
import { appState } from '../../../../apps/desktop/src/session/renderer/lib/stores/app-state'
import { MOBILE_TABS } from '@gugu/core/shared/enums/sidebarTabModels'
import { edition } from '@gugu/edition/renderer'
import { commandRegistry } from '../../../../apps/desktop/src/session/renderer/lib/commands/registry'
import * as needsYouTasks from '../../../../apps/desktop/src/components/needsYou/useNeedsYouSessions'
import { translateSessionMessage } from '../../../../apps/desktop/src/session/renderer/localization/locale-store'
const sessionRoute = vi.hoisted(() => ({ contacts: [] as unknown[], remote: false }))
const connectionAuthority = vi.hoisted(() => ({ mode: 'legacy',failed: false }))
vi.mock('@/lib/connectionBridge',() => ({ connectionBridge: () => ({ routing: { read: async () => {
  if (connectionAuthority.failed) throw new Error('ROUTING_UNAVAILABLE')
  return { mode: connectionAuthority.mode,epoch: '1',phase: 'stable',acceptingNewOperations: true }
} } }) }))
vi.mock('../../../../apps/desktop/src/lib/ownedAgentConversation', async original => {
  const actual = await original<typeof import('../../../../apps/desktop/src/lib/ownedAgentConversation')>()
  return { ...actual, ownedAgentConversation: (...args: Parameters<typeof actual.ownedAgentConversation>) => sessionRoute.remote
    ? Promise.resolve({ kind: 'remote', deviceId: 'host', session: { conversationId: 'task-session', projectId: 'project', title: 'Task', harness: 'claude', supported: true } })
    : actual.ownedAgentConversation(...args) }
})
const openNativeConversation = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../../../apps/desktop/src/lib/guguLinks', async original => ({
  ...await original<object>(), openTarget: openNativeConversation,
}))
vi.mock('../../../../apps/desktop/src/lib/notices', async original => {
  const actual = await original<typeof import('../../../../apps/desktop/src/lib/notices')>()
  return { ...actual, notify: vi.fn(actual.notify) }
})
const revealRoute = vi.hoisted(() => ({ asked: vi.fn() }))
vi.mock('../../../../apps/desktop/src/hooks/useSourceMessageReveal', async (original) => {
  const actual = await original<typeof import('../../../../apps/desktop/src/hooks/useSourceMessageReveal')>()
  return { ...actual, askReveal: (chat: string, message: string, viewport?: string) => { revealRoute.asked(chat, message, viewport); actual.askReveal(chat, message, viewport) } }
})
const clickLink = (href: string) => openLinkTarget(parseGuguLink(href)!)
// These routing tests replace ChatAreaPanel. Its controlled consumer accepts the
// file, while keeping the exact request available for the source/routing assertions.
function acceptMockFilePanel(event: Event) {
  const chatId = (event as CustomEvent<{ chatId: string }>).detail?.chatId
  if (!chatId) return
  const ask = takeChatAsk(chatId)
  if (!ask) return
  if ('itemId' in ask && ask.receipt) {
    const { receipt, ...shown } = ask
    askChat(chatId, shown)
    receipt.resolve()
  } else askChat(chatId, ask)
}
beforeEach(() => window.addEventListener(UI_EVENTS.chatAsked, acceptMockFilePanel))
afterEach(() => window.removeEventListener(UI_EVENTS.chatAsked, acceptMockFilePanel))
/** The chat a file is in, as the host answers a file link (`groupFileOpener`): the one resolution a link makes. */
const fileOwner = vi.hoisted(() => vi.fn())
const fileAnswer = (itemId: string, chatId: string) => ({ chatId, itemId, name: `${itemId}.md`, typedName: `${itemId}.md`, choice: { kind: 'none' } })
vi.mock('../../../../apps/desktop/src/components/appSlot/appsHere', async (original) => {
  const actual = await original<typeof import('../../../../apps/desktop/src/components/appSlot/appsHere')>()
  return { ...actual, appsHere: { ...actual.appsHere, groupFileOpener: async ({ itemId }: { itemId: string }) => {
    const { data } = await fileOwner(itemId)
    return data ? { success: true, data: fileAnswer(itemId, data.chat_id) } : { success: false, error: 'No such file in this chat' }
  } } }
})
// A link's file is the host's to find: the renderer does not read workspace_items for it.
vi.mock('../../../../apps/desktop/src/lib/supabase', async (original) => {
  const actual = await original<typeof import('../../../../apps/desktop/src/lib/supabase')>()
  return { ...actual, chatDb: new Proxy(actual.chatDb, { get(client, key) {
    if (key !== 'from') return Reflect.get(client, key)
    return (table: string) => {
      if (table === 'workspace_items') throw new Error('a file link read workspace_items in the renderer')
      return client.from(table)
    }
  } }) }
})
const resourceChat = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/session/shared/extensions/app-files-core', async (original) => ({
  ...await original<object>(), resourceChatIdOf: resourceChat,
}))
vi.mock('../../../../apps/desktop/src/lib/sessionPublication', async (original) => ({
  ...await original<object>(), getRendererAccessToken: () => 'layout-token',
}))
const MESSAGE_ID = '11111111-1111-4111-8111-111111111111'
const activationProbe = vi.hoisted(() => ({
  calls: [] as Array<{ owner: string; accountId: string | null }>,
  prewarm: vi.fn(),
}))
function useActivationProbe(owner: string, active: boolean, accountId: string | null) {
  useEffect(() => {
    if (active) activationProbe.calls.push({ owner, accountId })
  }, [active, accountId, owner])
}
vi.mock('../../../../apps/desktop/src/components/me/MeMenu', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    // 界面减法: the shell's tabs are opened from my menu (MeHost); the stand-in is its buttons.
    MeHost: ({ onTabChange }: {
      onTabChange: (tab: 'settings' | 'chats' | 'tasks' | 'contacts') => void
    }) => {
      return React.createElement('div', { 'data-testid': 'mock-sidebar' },
        React.createElement('button', { type: 'button', 'data-testid': 'mock-open-chats', onClick: () => onTabChange('chats') }, 'open chats'),
        React.createElement('button', { type: 'button', 'data-testid': 'mock-open-tasks', onClick: () => onTabChange('tasks') }, 'open tasks'),
        React.createElement('button', { type: 'button', 'data-testid': 'mock-open-settings', onClick: () => onTabChange('settings') }, 'open settings'),
        React.createElement('button', { type: 'button', 'data-testid': 'mock-open-contacts', onClick: () => onTabChange('contacts') }, 'open contacts')
      )
    }
  }
})
vi.mock('../../../../apps/desktop/src/store/chat', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    ChatProvider: ({ children, active = true }: { children: ReactNode; active?: boolean }) => {
      useActivationProbe('chat', active, null)
      return React.createElement(React.Fragment, null, children)
    },
  }
})
vi.mock('../../../../apps/desktop/src/store/contacts', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    ContactsProvider: ({ children, active = true }: { children: ReactNode; active?: boolean }) => {
      useActivationProbe('contacts', active, null)
      return React.createElement(React.Fragment, null, children)
    },
  }
})
vi.mock('../../../../apps/desktop/src/store/devices', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    DevicesProvider: ({ children, active = true }: { children: ReactNode; active?: boolean }) => {
      useActivationProbe('devices', active, null)
      return React.createElement(React.Fragment, null, children)
    },
  }
})
vi.mock('../../../../apps/desktop/src/components/ChatListPanel', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    ChatListPanel: ({
      onChatSelected,
      onNewProject,
      onOpenSessionCreate,
      lead,
      headerLeading,
    }: {
      onChatSelected?: () => void
      onNewProject?: () => void
      onOpenSessionCreate?: () => void
      lead?: React.ReactNode
      headerLeading?: React.ReactNode
    }) => (
      React.createElement('div', null,
        headerLeading,
        lead,
        React.createElement('button', { type: 'button', 'data-testid': 'mock-chat-row', onClick: onChatSelected }, 'chat-list-panel'),
        onOpenSessionCreate ? React.createElement('button', { type: 'button', 'data-testid': 'mock-chat-create-agent', onClick: onOpenSessionCreate }, 'create agent') : null,
        onNewProject
          ? React.createElement('button', { type: 'button', 'data-testid': 'mock-chat-new-project', onClick: onNewProject }, 'new project')
          : null)
    )
  }
})
// #6158 有状态的替身:本地 state + 挂载计数,才量得出「切 tab 是隐藏还是重挂」——无状态替身两种实现都绿。
const chatAreaProbe = vi.hoisted(() => ({ mounts: 0 }))
const shellTabs = vi.hoisted(() => ({ store: null as null | { searchLeft(): void } }))
vi.mock('../../../../apps/desktop/src/components/ChatAreaPanel', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  const { useShellTabOf, useShellTabStore } = await vi.importActual<typeof import('../../../../apps/desktop/src/lib/shellTab')>('../../../../apps/desktop/src/lib/shellTab')
  return {
    // The panel reads the shown tab from the shell tab store, not a prop.
    ChatAreaPanel: ({ hidden = false, navigationTarget, onBack, onOpenUserChat }: { hidden?: boolean; navigationTarget?: boolean; onBack?: () => void; onOpenUserChat?: (target: object) => void }) => {
      const tabStore = useShellTabStore()
      const activeTab = useShellTabOf(tabStore)
      shellTabs.store = tabStore
      const [bumps, setBumps] = React.useState(0)
      React.useEffect(() => { chatAreaProbe.mounts += 1 }, [])
      return React.createElement('div', { 'data-testid': 'mock-chat-area', 'data-bumps': String(bumps), 'data-active-tab': activeTab, 'data-hidden': String(hidden), 'data-navigation-target': String(navigationTarget) },
        React.createElement('button', { type: 'button', 'data-testid': 'mock-chat-area-bump', onClick: () => setBumps((n) => n + 1) }, 'bump'),
        React.createElement('button', { type: 'button', 'data-testid': 'mock-chat-area-back', onClick: onBack }, 'back'),
        // What a member's card hands over for its 「发消息」.
        React.createElement('button', { type: 'button', 'data-testid': 'mock-chat-area-profile-chat', onClick: () => onOpenUserChat?.({ id: 'recipient', type: 'human', displayName: 'Recipient', avatar: null, email: null, bio: null }) }, 'profile chat'),
        'chat-area-panel')
    },
  }
})
// #7199 手机底栏「助理」那一格:认助理 / 私聊的钩子换成可摆的替身(默认这里开不了个人助理 = 没有这一格),格子里的 App 换成一个只报参数的节点。
// 看管订阅的根:挂载/卸载计数量「切 tab 会不会把它拆掉」。
const agentWatchProbe = vi.hoisted(() => ({ rootMounts: 0, rootUnmounts: 0 }))
vi.mock('../../../../apps/desktop/src/mobile/agent-watch/AgentWatchPage', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  const { useBackLayer } = await vi.importActual<typeof import('../../../../apps/desktop/src/components/ui/sheetStack')>('../../../../apps/desktop/src/components/ui/sheetStack')
  return {
    AgentWatchPage: ({ active, createRequest, createFromCurrentRoute, onExit }: { active: boolean; createRequest?: number; createFromCurrentRoute?: boolean; onExit: () => void }) => {
      useBackLayer(onExit, active)
      return React.createElement('div', { 'data-testid': 'mock-agent-watch-page', 'data-active': String(active), 'data-create-request': String(createRequest ?? 0), 'data-create-from-current-route': String(createFromCurrentRoute ?? false) },
        React.createElement('button', { 'data-testid': 'mock-session-back', onClick: onExit }, 'back'))
    },
    AgentWatchRoot: () => {
      React.useEffect(() => {
        agentWatchProbe.rootMounts += 1
        return () => { agentWatchProbe.rootUnmounts += 1 }
      }, [])
      return null
    },
  }
})
vi.mock('../../../../apps/desktop/src/components/sessionpage/EmdashSessionFrame', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../apps/desktop/src/components/sessionpage/EmdashSessionFrame')>()),
  EmdashSessionFrame: () => null,
  prewarmEmdashAssets: activationProbe.prewarm,
}))
vi.mock('../../../../apps/desktop/src/components/ContactsPanel', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    ContactsPanel: ({ onOpenAgentCreateDraft, onSwitchToChat }: { onOpenAgentCreateDraft?: () => void; onSwitchToChat?: (target: { id: string; type: 'human'; display_name: string }, draft: string) => Promise<void> }) => (
      React.createElement('div', { 'data-testid': 'mock-contacts-panel' },
        React.createElement('button', { 'data-testid': 'mock-contact-draft', onClick: () => void onSwitchToChat?.({ id: 'recipient', type: 'human', display_name: 'Recipient' }, 'initial private draft') }, 'write to contact'),
        onOpenAgentCreateDraft
          ? React.createElement('button', { type: 'button', 'data-testid': 'mock-contacts-create-agent', onClick: onOpenAgentCreateDraft }, 'create agent')
          : null)
    )
  }
})
// #446 手机「伙伴」:替身记录是否在屏上,并能报「推进了一页」。
vi.mock('../../../../apps/desktop/src/mobile/partners/PhonePartnersPage', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    PhonePartnersPage: ({ active, onPushedChange }: { active: boolean; onPushedChange: (pushed: boolean) => void }) => (
      React.createElement('div', { 'data-testid': 'mock-phone-partners', 'data-active': String(active) },
        React.createElement('button', { type: 'button', 'data-testid': 'mock-phone-partners-push', onClick: () => onPushedChange(true) }, 'push'),
        React.createElement('button', { type: 'button', 'data-testid': 'mock-phone-partners-pop', onClick: () => onPushedChange(false) }, 'pop'))
    )
  }
})
vi.mock('../../../../apps/desktop/src/components/SettingsPanel', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  const { useBackLayer } = await vi.importActual<typeof import('../../../../apps/desktop/src/components/ui/sheetStack')>('../../../../apps/desktop/src/components/ui/sheetStack')
  return {
    // 有状态的替身,与真 SettingsPanel 同一个口径:给了 section 就受控(弹窗),否则是本地 state、只在挂载时读 initialSection(「我的」)。
    SettingsPanel: ({ onClose, initialSection, section: controlled, onSectionChange, mobile, pane, onPaneChange }: {
      onClose?: () => void
      initialSection?: string
      section?: string
      onSectionChange?: (section: string) => void
      mobile?: boolean
      pane?: 'nav' | 'detail'
      onPaneChange?: (pane: 'nav' | 'detail') => void
    }) => {
      useBackLayer(() => onPaneChange?.('nav'), mobile && pane === 'detail')
      const [local, setLocal] = React.useState(initialSection)
      const section = controlled ?? local
      const setSection = onSectionChange ?? setLocal
      return React.createElement('div', { role: 'dialog', 'data-testid': 'mock-settings-panel', 'data-section': section },
        React.createElement('button', { type: 'button', 'data-testid': 'mock-settings-pick-about', onClick: () => { setSection('about'); onPaneChange?.('detail') } }, 'about'),
        React.createElement('button', { type: 'button', 'data-testid': 'mock-close-settings', onClick: onClose }, 'close settings')
      )
    }
  }
})
vi.mock('../../../../apps/desktop/src/store/contactsContext', async () => {
  const actual = await vi.importActual<typeof import('../../../../apps/desktop/src/store/contactsContext')>(
    '../../../../apps/desktop/src/store/contactsContext'
  )
  return {
    ...actual,
    ContactsProvider: ({ children }: { children: unknown }) => children,
    useContactsStore: () => ({ contacts: sessionRoute.contacts, pendingRequests: [], sentRequests: [] }),
  }
})
// gugu-dev#181 桌面上打开一条对话 = 请会话页摆出它那块(会话页装的那座桥,这里装一份假的、只记下请求)。
const sessionPageViewRequests = { openChat: vi.fn(), openSession: vi.fn() }
const notificationClicks = vi.hoisted(() => ({
  listener: null as ((click: { chatId: string | null; messageId?: string }) => void) | null,
  unsubscribe: vi.fn(),
}))
const initialDraftAttachments = vi.hoisted((): Record<string, DraftAttachment[]> => ({}))
const { platformMock, chatStoreMock, chatServiceMock, draftValues } = vi.hoisted(() => ({
  platformMock: {
    kind: 'electron',
    capabilities: { notifications: false, appUpdates: false, sessionHost: true },
    showNotification: vi.fn(),
    subscribeNotificationClicks: vi.fn((listener: (click: { chatId: string | null; messageId?: string }) => void) => {
      let active = true
      notificationClicks.listener = (click) => { if (active) listener(click) }
      return () => { active = false; notificationClicks.unsubscribe() }
    }),
    installUpdate: vi.fn()
  },
  chatStoreMock: {
    chats: [] as Array<{ id: string }>,
    get identitiesById() { return Object.fromEntries((sessionRoute.contacts as Array<{ id: string }>).map(person => [person.id, person])) },
    get profilesById() { return this.identitiesById },
    draftAttachments: initialDraftAttachments,
    setDraftAttachments: vi.fn(),
    setDraftQuote: vi.fn(),
    setDraftWhisper: vi.fn(),
    activeChatId: null as string | null,
    setActiveChatId: vi.fn(),
    refreshChats: vi.fn(),
    upsertChat: vi.fn(),
    writeDraft: vi.fn(),
    sendMessageToChat: vi.fn(),
    // The shell hears App packages sent in any chat (摩擦单 F66, ExtensionForwardHost).
    subscribeAccountRevision: vi.fn(() => () => undefined),
  },
  chatServiceMock: { getOrCreateDM: vi.fn(), getMessageById: vi.fn() },
  draftValues: new Map<string, string>(),
}))
vi.mock('../../../../apps/desktop/src/store/chatContext', async (importOriginal) => ({
  appendToDraft: (await importOriginal<typeof import('../../../../apps/desktop/src/store/chatContext')>()).appendToDraft,
  useChatStore: () => ({
    ...chatStoreMock,
  }),
  useChatStoreReader: () => () => chatStoreMock,
  useChatStoreSelect: <T,>(select: (store: typeof chatStoreMock) => T) => select(chatStoreMock),
  useStoreValueBy: <T,>(read: (store: typeof chatStoreMock) => T) => read(chatStoreMock),
  useActiveChatIdentity: () => chatStoreMock.chats.find((chat) => chat.id === chatStoreMock.activeChatId) ?? null,
  // The shell reads "is the active conversation still listed" straight from the chat store (lib/shellTab @@@phone-chat-layer).
  useActiveChatListedSource: () => chatListSource,
}))
const chatListListeners = vi.hoisted(() => new Set<() => void>())
const chatListSource = {
  activeId: () => chatStoreMock.chats.some((chat) => chat.id === chatStoreMock.activeChatId) ? chatStoreMock.activeChatId : null,
  listed: (chatId: string) => chatStoreMock.chats.some((chat) => chat.id === chatId),
  subscribe: (listener: () => void) => { chatListListeners.add(listener); return () => { chatListListeners.delete(listener) } },
}
// The chat store published a new list / selection: what the provider's layout-phase notification does.
async function publishChats(change: { chats?: Array<{ id: string }>; activeChatId?: string | null }) {
  await act(async () => {
    if (change.chats) chatStoreMock.chats = change.chats
    if (change.activeChatId !== undefined) chatStoreMock.activeChatId = change.activeChatId
    for (const listener of [...chatListListeners]) listener()
    await Promise.resolve()
  })
}
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({
  chatService: chatServiceMock
}))
vi.mock('../../../../apps/desktop/src/lib/devicePreferences', async (importOriginal) => ({
  ...await importOriginal<object>(),
  useDevicePreferences: () => ({ chatMessages: false, chatSound: false }),
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({
  platform: platformMock
}))
const signInState = vi.hoisted(() => ({ blocked: false, shellInset: undefined as string | number | undefined }))
vi.mock('../../../../apps/desktop/src/hooks/useSessionWriteBlocked', () => ({ useSessionWriteBlocked: () => signInState.blocked }))
// jsdom drops env() declarations; observe the real shell's incoming style, while still rendering that shell.
vi.mock('../../../../apps/desktop/src/mobile/PhoneViewportShell', async original => {
  const actual = await original<typeof import('../../../../apps/desktop/src/mobile/PhoneViewportShell')>()
  const { createElement } = await import('react')
  return { ...actual, PhoneViewportShell: (props: Parameters<typeof actual.PhoneViewportShell>[0]) => {
    if ('data-phone-shell' in props) signInState.shellInset = props.style?.paddingTop
    return createElement(actual.PhoneViewportShell, props)
  } }
})
let harness: ReturnType<typeof createReactHarness>
const scrollToBefore = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')
beforeEach(() => {
  harness = createReactHarness()
  signInState.blocked = false
  signInState.shellInset = undefined
  sessionRoute.remote = false
  connectionAuthority.mode = 'legacy'; connectionAuthority.failed = false
  // Routing assertions commit synchronously in reduced-motion mode; real spring frames are covered in phone-chat-motion.browser.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }))
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value(this: HTMLElement, { left }: ScrollToOptions) {
      this.scrollLeft = left ?? this.scrollLeft
      this.dispatchEvent(new Event('scroll'))
    },
  })
  sessionRoute.contacts = []
  fileOwner.mockResolvedValue({ data: { chat_id: 'personal-dm' }, error: null })
  activationProbe.calls.length = 0
  chatAreaProbe.mounts = 0
  agentWatchProbe.rootMounts = 0
  agentWatchProbe.rootUnmounts = 0
  activationProbe.prewarm.mockReset()
  platformMock.kind = 'electron'
  platformMock.capabilities.sessionHost = true
  notificationClicks.listener = null
  notificationClicks.unsubscribe.mockClear()
  platformMock.subscribeNotificationClicks.mockClear()
  chatStoreMock.chats = []
  chatStoreMock.draftAttachments = {}
  chatStoreMock.setDraftAttachments.mockClear()
  chatStoreMock.activeChatId = null
  chatStoreMock.setActiveChatId.mockReset()
  chatStoreMock.refreshChats.mockReset()
  chatStoreMock.upsertChat.mockReset()
  chatStoreMock.writeDraft.mockReset()
  chatStoreMock.setDraftQuote.mockReset()
  chatStoreMock.setDraftWhisper.mockReset()
  chatStoreMock.sendMessageToChat.mockReset()
  chatStoreMock.sendMessageToChat.mockResolvedValue(MESSAGE_ID)
  draftValues.clear()
  chatStoreMock.writeDraft.mockImplementation(createDraftWriter(() => ({
    drafts: Object.fromEntries(draftValues),
    setDraft: (id, update) => { draftValues.set(id, update(draftValues.get(id) ?? '')) },
  })).writeDraft)
  chatServiceMock.getOrCreateDM.mockReset()
  delete (window as Window & { electronAPI?: unknown }).electronAPI
  sessionPageViewRequests.openChat.mockReset()
  ;(window as unknown as Record<string, unknown>).__GUGU_SESSIONPAGE_VIEW_REQUESTS__ = sessionPageViewRequests
  Object.defineProperty(window, '__guguNativeBackHandled', {
    configurable: true,
    writable: true,
    value: false,
  })
})
afterEach(() => {
  harness.cleanup()
  // Test files share a worker: a stub left on the prototype reaches the next file.
  if (scrollToBefore) Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollToBefore)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
  delete (window as unknown as Record<string, unknown>).__GUGU_SESSIONPAGE_VIEW_REQUESTS__
  delete (window as unknown as Record<string, unknown>).__guguNativeBackHandled
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
async function renderMainLayoutWithToast(toast = vi.fn(), effectsActive = true) {
  await harness.render(createNode(
    ToastContext.Provider,
    { value: { toast } },
    createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' },
      effectsActive,
    }),
  ))
  return { toast }
}
// The retained detail surface has a stable role independent of pager wrapper depth.
function chatSurfaceOf(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-shell-chat-detail]')
}
// 手机上推在列表首页上的一层(咕咕 / 项目 / 我的,PhoneLayer)此刻在不在最上面。
function layerOpen(testId: string): boolean {
  return document.querySelector(`[data-testid="${testId}"]`)?.hasAttribute('data-open') ?? false
}

// 安卓返回键(同 ui/sheetStack.ts 的 NATIVE_BACK_EVENT)。
async function nativeBack() {
  await act(async () => {
    window.dispatchEvent(new CustomEvent('gugu:native-back'))
    await Promise.resolve()
  })
}
describe('MainLayout', () => {
  it('reserves one phone header row for persistent sign-in state and releases it after recovery', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    signInState.blocked = true
    await renderMainLayoutWithToast()
    const shell = harness.container.querySelector<HTMLElement>('[data-phone-shell]')!
    const banner = shell.querySelector<HTMLElement>('[role="alert"]')!
    expect(shell.style.flexDirection).toBe('column')
    expect(signInState.shellInset).toBe('env(safe-area-inset-top)')
    expect(banner.style.position).toBe('relative')
    expect(banner.style.flexShrink).toBe('0')
    expect(document.querySelectorAll('[data-testid="session-expired-notice"]')).toHaveLength(1)
    signInState.blocked = false
    await renderMainLayoutWithToast()
    expect(shell.querySelector('[role="alert"]')).toBeNull()
    expect(signInState.shellInset).toBe('env(safe-area-inset-top)')
  })

  it('wires every data owner and the shell marker to the real activation prop', async () => {
    const user = { id: 'account-a', email: 'a@example.com', nickname: 'A' }
    const onShellCommitted = vi.fn()
    await harness.render(createNode(MainLayout, { user, effectsActive: false, onShellCommitted }))
    const shell = harness.container.querySelector('[data-gugu-shell-phase]')
    expect(shell?.getAttribute('data-gugu-shell-phase')).toBe('committed-inert')
    expect(onShellCommitted).toHaveBeenCalled()
    expect(activationProbe.calls).toEqual([])
    expect(activationProbe.prewarm).toHaveBeenCalledTimes(1)
    await harness.render(createNode(MainLayout, { user, effectsActive: true, onShellCommitted }))
    expect(shell?.getAttribute('data-gugu-shell-phase')).toBe('active')
    expect(activationProbe.calls.map((call) => call.owner).sort()).toEqual([
      'contacts', 'devices',
    ])
    expect(activationProbe.prewarm).toHaveBeenCalledTimes(1)
  })
  it('renders the desktop shell as flush columns instead of an inset card', async () => {
    await harness.render(createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' }
    }))
    const appShell = harness.container.firstElementChild as HTMLElement | null
    const mainShell = appShell?.children[1] as HTMLElement | undefined
    // #7333 壳根读 --shell-bg:与导航栏同底(tokens.css @@@window-material-css)。
    expect(appShell?.style.background).toBe('var(--shell-bg)')
    const rootShellBg: string[] = []
    postcss.parse(readFileSync('apps/desktop/src/styles/tokens.css', 'utf8')).each((node) => {
      if (node.type === 'rule' && node.selector === ':root') node.walkDecls('--shell-bg', (decl) => { rootShellBg.push(decl.value) })
    })
    expect(rootShellBg, 'the opaque default of --shell-bg is the nav material').toEqual(['var(--nav-rail)'])
    // @@@mobile-safe-area-top (#1227) — desktop shell takes NO status-bar inset (mobile-gated).
    expect(appShell?.style.paddingTop).toBe('')
    expect(mainShell).toBeTruthy()
    expect(mainShell?.style.margin).toBe('0px')
    // 2026-09-22 按 design.md 统一:0 这一档有名字了(--radius-page,「The page is paper. It is
    // square.」),值由 check-ui-visual-spec 的 radiusScaleParity 钉着 ⇒ 断言收到 token 名上。
    expect(mainShell?.style.borderRadius).toBe('var(--radius-page)')
    expect(mainShell?.style.boxShadow).toBe('none')
    // The shell root alone draws the ground (tokens.css @@@ground); a second one inside would show a seam.
    expect(mainShell?.style.background).toBe('')
  })
  it('opens user settings as a modal without replacing the current page', async () => {
    // 有聊天页的形态(网页:没有会话页宿主)。桌面上没有单独的聊天页(gugu-dev#181)。
    platformMock.kind = 'web'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' }
    }))
    await clickElement(harness.container.querySelector('[data-testid="mock-open-chats"]') as HTMLElement)
    expect(harness.container.textContent).toContain('chat-list-panel')
    expect(harness.container.textContent).toContain('chat-area-panel')
    expect(harness.container.querySelector('[data-testid="mock-settings-panel"]')).toBeNull()
    const openSettings = harness.container.querySelector('[data-testid="mock-open-settings"]') as HTMLElement | null
    expect(openSettings).toBeTruthy()
    await clickElement(openSettings!)
    expect(harness.container.textContent).toContain('chat-list-panel')
    expect(harness.container.textContent).toContain('chat-area-panel')
    expect(harness.container.querySelector('[data-testid="mock-settings-panel"]')).toBeTruthy()
    const closeSettings = harness.container.querySelector('[data-testid="mock-close-settings"]') as HTMLElement | null
    expect(closeSettings).toBeTruthy()
    await clickElement(closeSettings!)
    expect(harness.container.querySelector('[data-testid="mock-settings-panel"]')).toBeNull()
  })
  // product spec:会话页通向设置的地方(⌘, / 菜单 / 浏览器工具栏)开的是壳这一个弹窗,并落到那一格。
  it('opens the one settings modal at the section the task page asks for, also while it is already open', async () => {
    await harness.render(createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' }
    }))
    const panel = () => harness.container.querySelector('[data-testid="mock-settings-panel"]') as HTMLElement | null
    const ask = async (section?: string) => {
      await act(async () => {
        window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section } }))
      })
    }
    expect(panel()).toBeNull()
    await ask('browser')
    expect(panel()?.getAttribute('data-section')).toBe('browser')
    // 弹窗开着时再要一格(「仓库」页机器选择器里的「添加一台机器」→ 设备):换到那一格,❌ 吞掉。
    await ask('devices')
    expect(panel()?.getAttribute('data-section')).toBe('devices')
    // 没指格(⌘,):照原样打开,上次停在哪一格就是哪一格。
    await clickElement(harness.container.querySelector('[data-testid="mock-settings-pick-about"]') as HTMLElement)
    await clickElement(harness.container.querySelector('[data-testid="mock-close-settings"]') as HTMLElement)
    expect(panel()).toBeNull()
    await ask()
    expect(panel()?.getAttribute('data-section')).toBe('about')
  })
  it('#446 mobile: 伙伴 replaces the contacts panel and 消息 has no 新项目 entry', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' }
    }))
    const partners = () => harness.container.querySelector('[data-testid="mock-phone-partners"]') as HTMLElement
    expect(harness.container.querySelector('[data-testid="mock-contacts-panel"]'), 'the desktop contacts panel is not the phone page').toBeNull()
    expect(partners().getAttribute('data-active')).toBe('false')
    expect(harness.container.querySelector('[data-testid="mock-chat-new-project"]')).toBeNull()
    await clickElement(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileContactsNav}"]`) as HTMLElement)
    expect(partners().getAttribute('data-active')).toBe('true')
    const pager = harness.container.querySelector('[data-mobile-tab-pager]') as HTMLElement
    expect(harness.container.querySelector('nav')).not.toBeNull()
    await clickElement(harness.container.querySelector('[data-testid="mock-phone-partners-push"]') as HTMLElement)
    expect(harness.container.querySelector('nav'), 'a pushed partners page has no tab bar').toBeNull()
    expect(pager.style.overflowX, 'and owns the horizontal gesture').toBe('hidden')
    await clickElement(harness.container.querySelector('[data-testid="mock-phone-partners-pop"]') as HTMLElement)
    expect(harness.container.querySelector('nav')).not.toBeNull()
  })
  it('keeps the phone 伙伴 page and its 新项目 entry off the desktop shell', async () => {
    await harness.render(createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' }
    }))
    expect(harness.container.querySelector('[data-testid="mock-phone-partners"]')).toBeNull()
    expect(harness.container.querySelector('[data-testid="mock-chat-new-project"]'), 'no phone 新项目 entry on the desktop').toBeNull()
  })
  it.each(['list', 'chat'] as const)('returns from an owned phone task to the unchanged %s opener in one step', async source => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    sessionRoute.remote = true
    sessionRoute.contacts = [{ id: 'task-agent', type: 'agent', owner_user_id: 'user-1' }]
    chatStoreMock.chats = [{ id: 'original-chat', kind: 'group' }, { id: 'task-dm', kind: 'dm', peer_user_id: 'task-agent' }] as never
    chatStoreMock.activeChatId = 'original-chat'
    chatStoreMock.setActiveChatId.mockImplementation(id => { chatStoreMock.activeChatId = id })
    await renderMainLayoutWithToast()
    const listRow = harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLElement
    if (source === 'chat') await clickElement(listRow)
    const { openOwnedAgentEntry } = await import('../../../../apps/desktop/src/lib/ownedAgentConversation')
    for (const method of ['header', 'native']) {
      await act(async () => { expect(openOwnedAgentEntry('task-dm')).toBe(true) })
      await renderMainLayoutWithToast()
      expect(layerOpen('mobile-sessions-layer')).toBe(true)
      if (method === 'header') await clickElement(harness.container.querySelector('[data-testid="mock-session-back"]') as HTMLElement)
      else await nativeBack()
      expect(layerOpen('mobile-sessions-layer')).toBe(false)
      expect(chatStoreMock.activeChatId).toBe('original-chat')
      expect(harness.container.querySelector('[data-testid="mock-chat-row"]')).toBe(listRow)
      expect(harness.container.querySelector('[data-mobile-tab-page="chats"]')?.hasAttribute('inert')).toBe(source === 'chat')
      expect(harness.container.querySelector('nav:not([inert])') !== null).toBe(source === 'list')
      expect(harness.container.querySelector('[data-testid="mock-chat-area"]')?.getAttribute('data-hidden')).toBe(String(source !== 'chat'))
    }
  })
  it('restores the message list after standalone phone creation', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'original-chat', kind: 'group' }] as never
    chatStoreMock.activeChatId = 'original-chat'
    await renderMainLayoutWithToast()
    for (const method of ['header', 'native'] as const) {
      await clickElement(harness.container.querySelector('[data-testid="mock-chat-create-agent"]') as HTMLElement)
      expect(layerOpen('mobile-sessions-layer')).toBe(true)
      expect(harness.container.querySelector('[data-testid="mock-agent-watch-page"]')?.getAttribute('data-create-from-current-route')).toBe('false')
      if (method === 'header') await clickElement(harness.container.querySelector('[data-testid="mock-session-back"]') as HTMLElement)
      else await nativeBack()
      expect(layerOpen('mobile-sessions-layer')).toBe(false)
      expect(chatStoreMock.activeChatId).toBe('original-chat')
      expect(harness.container.querySelector('[data-testid="mock-chat-area"]')?.getAttribute('data-hidden')).toBe('true')
      expect(harness.container.querySelector('nav')).not.toBeNull()
    }
  })

  it('leaves the phone shell in the group when the group creation event is raised', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'original-chat', kind: 'group' }] as never
    chatStoreMock.activeChatId = 'original-chat'
    await renderMainLayoutWithToast()
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLElement)
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.createAgentInGroup, { detail: { chatId: 'original-chat' } })) })
    expect(layerOpen('mobile-sessions-layer')).toBe(false)
    expect(chatStoreMock.activeChatId).toBe('original-chat')
    expect(harness.container.querySelector('[data-testid="mock-chat-area"]')?.getAttribute('data-hidden')).toBe('false')
  })
  it.each(['messages', 'contacts', 'project', 'notification'] as const)('adds one session layer from %s and returns to the retained source', async source => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    sessionRoute.remote = true
    sessionRoute.contacts = [{ id: 'task-agent', type: 'agent', owner_user_id: 'user-1' }]
    chatStoreMock.chats = [{ id: 'task-dm', kind: 'dm', peer_user_id: 'task-agent' }] as never
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    if (source !== 'messages') {
      await clickElement(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileContactsNav}"]`) as HTMLElement)
      if (source !== 'contacts') await clickElement(harness.container.querySelector('[data-testid="mock-phone-partners-push"]') as HTMLElement)
    }
    const before = sheetStack.length
    for (const method of ['header', 'native']) {
      await act(async () => {
        if (source === 'notification') notificationClicks.listener?.({ chatId: 'task-dm' })
        else window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: { deviceId: 'host', session: { conversationId: 'task-session', supported: true } } }))
        await Promise.resolve()
      })
      expect(layerOpen('mobile-sessions-layer')).toBe(true)
      expect(sheetStack).toHaveLength(before + 1)
      if (source !== 'messages') expect(harness.container.querySelector('[data-testid="mock-phone-partners"]')?.getAttribute('data-active')).toBe('true')
      if (method === 'header') await clickElement(harness.container.querySelector('[data-testid="mock-session-back"]') as HTMLElement)
      else await nativeBack()
      expect(layerOpen('mobile-sessions-layer')).toBe(false)
      expect(sheetStack).toHaveLength(before)
      const page = source === 'messages' ? 'chats' : 'contacts'
      expect(harness.container.querySelector(`[data-mobile-tab-page="${page}"]`)?.hasAttribute('inert')).toBe(false)
      expect(Boolean(harness.container.querySelector('nav'))).toBe(source === 'messages' || source === 'contacts')
    }
  })
  it('opens a legacy project group from Messages and returns to the same list', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'project-chat', kind: 'group' }] as never
    chatStoreMock.activeChatId = 'project-chat'
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLElement)
    // The tab bar stays under the conversation (it slides off over it on Back), inert while covered.
    expect(harness.container.querySelector('nav')?.hasAttribute('inert')).toBe(true)
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-area-back"]') as HTMLElement)
    expect(harness.container.querySelector('[data-testid="mock-chat-area"]')?.getAttribute('data-active-tab')).toBe('chats')
    expect(harness.container.querySelector('nav')?.hasAttribute('inert')).toBe(false)
  })
  it('handles Android back from the mobile chat pane by returning to the chat list', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'chat-1' }]
    chatStoreMock.activeChatId = 'chat-1'
    await harness.render(createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' }
    }))
    expect(
      harness.container.querySelector(
        `[data-testid="${AUTOMATION_TEST_IDS.mobileMessagesNav}"]`,
      ),
    ).not.toBeNull()
    await act(async () => {
      const row = harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLButtonElement | null
      row?.click()
      await Promise.resolve()
    })
    // The list stays painted under the detail, but cannot take focus or input.
    expect(chatSurfaceOf(harness.container)?.style.contentVisibility).toBe('')
    expect(harness.container.querySelector('[data-mobile-tab-page="chats"]')?.hasAttribute('inert')).toBe(true)
    await act(async () => {
      window.dispatchEvent(new CustomEvent('gugu:native-back'))
      await Promise.resolve()
    })
    expect((window as Window & { __guguNativeBackHandled?: boolean }).__guguNativeBackHandled).toBe(true)
    expect(harness.container.textContent).toContain('chat-list-panel')
    expect(chatSurfaceOf(harness.container)?.style.contentVisibility).toBe('hidden')
  })
  // owner 11-14:退群后手机停在桌面的「选择一个会话」空态,没有顶栏、返回、底栏。会话页是盖在来源 tab 上的一层,
  // 它只在当前会话还在列表里时成立(lib/shellTab @@@phone-chat-layer)。
  describe('the phone chat page whose conversation goes away', () => {
    const user = { id: 'user-1', email: 'user@example.com', nickname: 'User' }
    const chatPageShown = () => chatSurfaceOf(harness.container)?.style.contentVisibility !== 'hidden'
    // Under an open conversation the bar stays mounted but inert: shown = mounted and live.
    const tabBarShown = () => harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileMessagesNav}"]`)?.closest('[data-phone-tabbar]:not([inert])') != null
    const pageActive = (tab: string) => harness.container.querySelector(`[data-mobile-tab-page="${tab}"]`)?.hasAttribute('inert') === false
    async function openFromList(chatId = 'chat-1') {
      platformMock.kind = 'capacitor'
      platformMock.capabilities.sessionHost = false
      chatStoreMock.chats = [{ id: chatId }]
      chatStoreMock.activeChatId = chatId
      await harness.render(createNode(MainLayout, { user }))
      await clickElement(harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLElement)
      expect(chatPageShown(), 'positive control: inside the chat page').toBe(true)
      expect(tabBarShown()).toBe(false)
    }
    it('lands on the chat list with its tab bar after leaving the group', async () => {
      await openFromList()
      await publishChats({ chats: [], activeChatId: null })
      expect(chatPageShown()).toBe(false)
      expect(harness.container.textContent).toContain('chat-list-panel')
      expect(tabBarShown()).toBe(true)
      expect(pageActive('chats')).toBe(true)
    })
    it('lands on the chat list in the frame the row leaves the list, before the selection is revoked', async () => {
      await openFromList()
      await publishChats({ chats: [] })
      expect(chatPageShown(), 'removed: the row is gone while the selection still names it').toBe(false)
      expect(tabBarShown()).toBe(true)
      await publishChats({ activeChatId: null })
      expect(chatPageShown()).toBe(false)
    })
    it('does not jump back into the group when invited back after being removed', async () => {
      await openFromList()
      await publishChats({ chats: [], activeChatId: null })
      await publishChats({ chats: [{ id: 'chat-1' }] })
      expect(chatPageShown()).toBe(false)
      expect(tabBarShown()).toBe(true)
    })
    it('returns to Messages when a legacy project group disappears', async () => {
      await openFromList('project-chat')
      await publishChats({ chats: [], activeChatId: null })
      expect(chatPageShown()).toBe(false)
      expect(pageActive('chats')).toBe(true)
      expect(tabBarShown()).toBe(true)
    })
    it('goes back to the tab it was opened from after a notification opened it', async () => {
      platformMock.kind = 'capacitor'
      platformMock.capabilities.sessionHost = false
      chatStoreMock.chats = [{ id: 'chat-1' }]
      chatStoreMock.setActiveChatId.mockImplementation(id => { chatStoreMock.activeChatId = id; for (const listener of [...chatListListeners]) listener() })
      await harness.render(createNode(MainLayout, { user }))
      await clickElement(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileContactsNav}"]`) as HTMLElement)
      await act(async () => { notificationClicks.listener?.({ chatId: 'chat-1' }); await Promise.resolve() })
      expect(chatPageShown(), 'positive control: the notification opened the chat').toBe(true)
      await nativeBack()
      expect(chatPageShown()).toBe(false)
      expect(pageActive('contacts')).toBe(true)
      expect(tabBarShown()).toBe(true)
    })
  })
  // owner 12-20: back over an open topic goes to its group first, then to where the page was opened from.
  it.each([['the chat list', null], ['another conversation', 'dm']] as const)('closes a topic opened over %s onto its group on back, and goes on with the next one', async (_, under) => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    const chats = [{ id: 'dm', kind: 'dm' }, { id: 'group', kind: 'group' }, { id: 'topic', kind: 'topic', source_chat_id: 'group' }]
    chatStoreMock.chats = chats
    publishChatSummaries(chats as never)
    // jsdom moves nothing: what waits for the drawer's move goes on at once.
    Element.prototype.getAnimations = () => []
    onTestFinished(() => { publishChatSummaries([]); Reflect.deleteProperty(Element.prototype, 'getAnimations') })
    const draw = () => harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    chatStoreMock.setActiveChatId.mockImplementation(id => { chatStoreMock.activeChatId = id; for (const listener of [...chatListListeners]) listener() })
    const screen = async () => {
      // Read before it is drawn: the drawer closes of its own accord, and a chat set during the draw is not on the screen yet.
      const chat = chatStoreMock.activeChatId
      await draw()
      const shown = chatSurfaceOf(harness.container)?.style.contentVisibility !== 'hidden'
      return shown ? chat : 'the list'
    }
    const open = (chatId: string) => act(async () => { notificationClicks.listener?.({ chatId }); await Promise.resolve() })
    const back = async (until: string) => {
      await nativeBack()
      expect((window as Window & { __guguNativeBackHandled?: boolean }).__guguNativeBackHandled).toBe(true)
      await vi.waitFor(async () => expect(await screen()).toBe(until))
    }
    await draw()
    if (under) { await open(under); expect(await screen()).toBe(under) }
    await open('topic')
    expect(await screen()).toBe('topic')
    await back('group')
    await back(under ?? 'the list')
    if (under) await back('the list')
  })
  // A private chat with an agent of mine is that agent's own page, which comes over the topic: closed, the topic is not under it any more.
  describe('a topic of a private chat with an agent of mine', () => {
    const open = async (from: 'list' | 'other' | 'search' | 'other, then a search in it') => {
      platformMock.kind = 'capacitor'
      platformMock.capabilities.sessionHost = false
      sessionRoute.remote = true
      sessionRoute.contacts = [{ id: 'task-agent', type: 'agent', owner_user_id: 'user-1' }]
      const chats = [{ id: 'task-dm', kind: 'dm', peer_user_id: 'task-agent' }, { id: 'topic', kind: 'topic', source_chat_id: 'task-dm' }, { id: 'other', kind: 'group' }]
      chatStoreMock.chats = chats as never
      publishChatSummaries(chats as never)
      Element.prototype.getAnimations = () => []
      onTestFinished(() => { publishChatSummaries([]); Reflect.deleteProperty(Element.prototype, 'getAnimations') })
      chatStoreMock.setActiveChatId.mockImplementation(id => { chatStoreMock.activeChatId = id; for (const listener of [...chatListListeners]) listener() })
      await renderMainLayoutWithToast()
      const steps = { list: ['topic'], other: ['other', 'topic'], search: ['search', 'topic'], 'other, then a search in it': ['other', 'topic', 'search', 'topic'] }
      for (const chatId of steps[from]) {
        if (chatId === 'search') shellTabs.store!.searchLeft()
        else await act(async () => { notificationClicks.listener?.({ chatId }); await Promise.resolve() })
        await renderMainLayoutWithToast()
      }
      expect(onPage(), 'positive control: the topic is on the screen').toBe('topic')
    }
    const onPage = () => chatSurfaceOf(harness.container)?.style.contentVisibility !== 'hidden' ? chatStoreMock.activeChatId : 'the list'
    const backFromAgent = async () => {
      expect(layerOpen('mobile-sessions-layer'), "the agent's page is there").toBe(true)
      await nativeBack()
      await renderMainLayoutWithToast()
      expect(layerOpen('mobile-sessions-layer')).toBe(false)
    }
    const close = async () => {
      await clickElement(harness.container.querySelector('[data-testid="phone-topic-gap"]') as HTMLElement)
      await renderMainLayoutWithToast()
    }
    it.each([['list', 'the list'], ['other', 'other'], ['search', 'the list'], ['other, then a search in it', 'other']] as const)('closed, back from the page of the agent does not come to it, opened from: %s', async (from, to) => {
      await open(from)
      const commands = vi.spyOn(commandRegistry, 'dispatch')
      onTestFinished(() => commands.mockRestore())
      await close()
      expect(commands, 'no search panel over the page of the agent').not.toHaveBeenCalledWith('app.searchPanel')
      await backFromAgent()
      expect(onPage()).toBe(to)
    })
    it('closed, a link of it still on its way opens nothing over the page of the agent', async () => {
      await open('list')
      const message = Promise.withResolvers<{ id: string; chat_id: string }>()
      chatServiceMock.getMessageById.mockReturnValueOnce(message.promise)
      const followed = openLinkTarget({ kind: 'chat', chatId: 'other', messageId: MESSAGE_ID })
      await close()
      await act(async () => { message.resolve({ id: MESSAGE_ID, chat_id: 'other' }); await followed })
      await renderMainLayoutWithToast()
      await backFromAgent()
      expect(onPage()).toBe('the list')
    })
    it('not closed, only left by a link to the agent, it is there again on back', async () => {
      await open('list')
      const { openOwnedAgentEntry } = await import('../../../../apps/desktop/src/lib/ownedAgentConversation')
      await act(async () => { expect(openOwnedAgentEntry('task-dm')).toBe(true) })
      await renderMainLayoutWithToast()
      await backFromAgent()
      expect(onPage()).toBe('topic')
    })
  })
  it('leaves the mobile chat pane alone on Android back while a layer is open over it', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'chat-1' }]
    chatStoreMock.activeChatId = 'chat-1'
    await harness.render(createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' }
    }))
    await act(async () => {
      const row = harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLButtonElement | null
      row?.click()
      await Promise.resolve()
    })
    expect(chatSurfaceOf(harness.container)?.style.contentVisibility).toBe('')
    // A layer opened after the page registered its handler: the page handler runs first on window and must
    // ask the stack, not rely on listener order (Android WebView does not order capture before bubble).
    const layer = Symbol('open-layer')
    sheetStack.push(layer)
    try {
      await act(async () => {
        window.dispatchEvent(new CustomEvent('gugu:native-back'))
        await Promise.resolve()
      })
      expect(harness.container.querySelector('[data-mobile-tab-page="chats"]')?.hasAttribute('inert')).toBe(true)
      expect(chatSurfaceOf(harness.container)?.style.contentVisibility).toBe('')
    } finally {
      sheetStack.splice(sheetStack.indexOf(layer), 1)
    }
  })

  it('keeps one mobile navigation landmark after visiting another tab', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, {
      user: { id: 'user-1', email: 'user@example.com', nickname: 'User' },
    }))
    const navSelector = `[data-testid="${AUTOMATION_TEST_IDS.mobileMessagesNav}"]`
    expect(harness.container.querySelectorAll(navSelector)).toHaveLength(1)
    await act(async () => {
      const contacts = harness.container.querySelector(
        `[data-testid="${AUTOMATION_TEST_IDS.mobileContactsNav}"]`,
      ) as HTMLButtonElement | null
      contacts?.click()
      await Promise.resolve()
    })
    expect(harness.container.querySelector('[data-testid="mock-phone-partners"]')).toBeTruthy()
    expect(harness.container.querySelectorAll(navSelector)).toHaveLength(1)
    await act(async () => {
      const messages = harness.container.querySelector(navSelector) as HTMLButtonElement | null
      messages?.click()
      await Promise.resolve()
    })
    expect(harness.container.querySelectorAll(navSelector)).toHaveLength(1)
  })
  it('keeps the chats surface mounted and shown under the contacts modal (#6158, @@@page-modal)', async () => {
    // 有聊天页的形态(网页:没有会话页宿主);落地就在聊天页。
    platformMock.kind = 'web'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'chat-1' }]
    chatStoreMock.activeChatId = 'chat-1'
    await renderMainLayoutWithToast()
    const surface = chatSurfaceOf(harness.container)
    expect(surface, 'the chats surface mounts at boot').not.toBeNull()
    expect(surface!.style.contentVisibility).toBe('')
    const chatArea = harness.container.querySelector('[data-testid="mock-chat-area"]') as HTMLElement
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-area-bump"]') as HTMLElement)
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-area-bump"]') as HTMLElement)
    expect(chatArea.getAttribute('data-bumps')).toBe('2')
    await clickElement(harness.container.querySelector('[data-testid="mock-open-contacts"]') as HTMLElement)
    expect(harness.container.querySelector('[data-testid="mock-chat-area"]'), 'opening contacts must not unmount the chat area').toBe(chatArea)
    // 联系人是盖在它上面的弹窗:聊天页照旧画着,只是此刻不归它接快捷键与已读。
    expect(chatArea.getAttribute('data-active-tab')).toBe('contacts')
    expect(surface!.style.contentVisibility).toBe('')
    expect(document.querySelector('[data-testid="contacts-modal"]')).not.toBeNull()
    await clickElement(harness.container.querySelector('[data-testid="mock-open-chats"]') as HTMLElement)
    expect(harness.container.querySelector('[data-testid="mock-chat-area"]')).toBe(chatArea)
    expect(chatArea.getAttribute('data-bumps'), 'local UI state survives the contacts round trip').toBe('2')
    expect(surface!.style.contentVisibility).toBe('')
    expect(chatAreaProbe.mounts, 'exactly one mount across boot → contacts → chats').toBe(1)
  })

  it('keeps the session frame its last drawn box while another tab hides its slot, so its scroll offsets survive (A1)', async () => {
    // The slot measures 0×0 once display:none (jsdom has no layout: the rect follows the slot's own display).
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const hidden = this.style.display === 'none'
      return { x: 0, y: 0, top: hidden ? 0 : 40, left: hidden ? 0 : 300, right: 0, bottom: 0, width: hidden ? 0 : 900, height: hidden ? 0 : 700, toJSON: () => ({}) } as DOMRect
    })
    try {
      await renderMainLayoutWithToast()
      await clickElement(harness.container.querySelector('[data-testid="mock-open-tasks"]') as HTMLElement)
      const frame = harness.container.querySelector<HTMLElement>('[data-emdash-slot]')!
      expect([frame.style.width, frame.style.height, frame.style.contentVisibility]).toEqual(['900px', '700px', 'visible'])
      await clickElement(harness.container.querySelector('[data-testid="mock-open-chats"]') as HTMLElement)
      expect(frame.style.contentVisibility, 'hidden the retained-surface way').toBe('hidden')
      expect(frame.style.transform).toBe('scale(0)')
      expect([frame.style.width, frame.style.height], 'shrunk to 0×0, every scroller inside is clamped to 0').toEqual(['900px', '700px'])
      await clickElement(harness.container.querySelector('[data-testid="mock-open-tasks"]') as HTMLElement)
      expect([frame.style.width, frame.style.height, frame.style.contentVisibility]).toEqual(['900px', '700px', 'visible'])
    } finally { rect.mockRestore() }
  })

  it('has no separate chat page on the desktop with a session page (gugu-dev#181)', async () => {
    await renderMainLayoutWithToast()
    await clickElement(harness.container.querySelector('[data-testid="mock-open-chats"]') as HTMLElement)
    expect(chatSurfaceOf(harness.container)).toBeNull()
    expect(harness.container.textContent).not.toContain('chat-list-panel')
  })
  it('keeps the agent-watch root mounted across every mobile tab (#6610)', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    expect(agentWatchProbe.rootMounts, 'mounted on the chats tab, before the tasks layer was ever opened').toBe(1)
    const nav = (id: string) => harness.container.querySelector(`[data-testid="${id}"]`) as HTMLElement
    await clickElement(nav(AUTOMATION_TEST_IDS.mobileContactsNav))
    await act(async () => {
      window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: { deviceId: 'host', session: { conversationId: 'task-session', supported: true } } }))
    })
    expect(harness.container.querySelector('[data-testid="mock-agent-watch-page"]')?.getAttribute('data-active'), 'positive control: the tasks layer did open').toBe('true')
    await nativeBack()
    // 推进来的一层退回后常驻只藏,只被告知已离开、自己回到根上。
    expect(harness.container.querySelector('[data-testid="mock-agent-watch-page"]')?.getAttribute('data-active')).toBe('false')
    expect(layerOpen('mobile-sessions-layer')).toBe(false)
    await clickElement(nav(AUTOMATION_TEST_IDS.mobileMessagesNav))
    expect(agentWatchProbe.rootMounts).toBe(1)
    expect(agentWatchProbe.rootUnmounts, 'no tab switch may tear the subscription down').toBe(0)
  })
  it('does not mount the agent-watch root on the desktop shell', async () => {
    await renderMainLayoutWithToast()
    expect(agentWatchProbe.rootMounts).toBe(0)
  })
  // 选中 ≠ 在看:手机上退回列表、切到别的 tab 之后,选中那条会话不算摆在屏幕上。
  it('reports the selected chat as on screen only while the mobile chat pane shows it (#6610)', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'chat-1' }]
    chatStoreMock.activeChatId = 'chat-1'
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    const chatArea = () => harness.container.querySelector('[data-testid="mock-chat-area"]') as HTMLElement
    expect(chatOnScreen(), 'cold start lands on the list: selected but not shown').toBeNull()
    expect(chatArea().getAttribute('data-hidden')).toBe('true')
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLElement)
    expect(chatOnScreen(), 'positive control: inside the chat pane it is on screen').toBe('chat-1')
    expect(chatArea().getAttribute('data-hidden')).toBe('false')
    await act(async () => {
      window.dispatchEvent(new CustomEvent('gugu:native-back'))
      await Promise.resolve()
    })
    expect(chatOnScreen(), 'back to the list').toBeNull()
    expect(chatArea().getAttribute('data-hidden')).toBe('true')
    // 会话页里没有底部 tab 栏:切 tab 只能先退回列表;回到对话 tab 落在列表上。
    await clickElement(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileContactsNav}"]`) as HTMLElement)
    expect(chatOnScreen(), 'another tab').toBeNull()
    await clickElement(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileMessagesNav}"]`) as HTMLElement)
    expect(chatOnScreen(), 'back on the chats tab, but on the list').toBeNull()
    expect(chatArea().getAttribute('data-hidden')).toBe('true')
  })
  it('lays the mobile tab pages out in the tab bar order, with only the active page interactive', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    const pages = [...harness.container.querySelectorAll<HTMLElement>('[data-mobile-tab-pager] > [data-mobile-tab-page]')]
    const personal = MOBILE_TABS.filter((tab) => tab !== 'team')
    expect(pages.map((page) => page.dataset.mobileTabPage)).toEqual(personal)
    const navIds = [AUTOMATION_TEST_IDS.mobileMessagesNav, AUTOMATION_TEST_IDS.mobileContactsNav, AUTOMATION_TEST_IDS.mobileProfileNav]
    const buttons = [...harness.container.querySelectorAll<HTMLElement>('nav button')]
    expect(buttons.map((button) => button.dataset.testid)).toEqual(navIds)
    expect(pages.filter((page) => !page.hasAttribute('inert')).map((page) => page.dataset.mobileTabPage)).toEqual(['chats'])
    expect(harness.container.querySelector('[data-testid="mock-phone-partners"]'), 'a neighbour page is mounted so a drag can reveal it').toBeTruthy()
    expect(buttons[0].textContent).toContain('消息')
    expect(buttons[1].textContent).toContain('伙伴')
    expect(buttons[2].textContent).toContain('我的')
    expect(personal).toEqual(['chats', 'contacts', 'settings'])
  })
  it('gives an account with an organization a fourth tab, whose other pages put the tab bar away', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    edition.shell.phoneTab = {
      useEntry: () => ({ label: '团队', pending: 3 }),
      Page: ({ active, onPushedChange }) => createNode('button', { 'data-testid': 'mock-team-page', 'data-active': active, onClick: () => onPushedChange(true) }),
    }
    onTestFinished(() => { delete edition.shell.phoneTab })
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    const pager = harness.container.querySelector('[data-mobile-tab-pager]') as HTMLElement
    expect([...pager.querySelectorAll<HTMLElement>(':scope > [data-mobile-tab-page]')].map((page) => page.dataset.mobileTabPage)).toEqual(MOBILE_TABS)
    const cell = harness.container.querySelector('[data-testid="' + AUTOMATION_TEST_IDS.mobileTeamNav + '"]') as HTMLElement
    expect(cell.textContent).toBe('3团队')
    const page = () => pager.querySelector('[data-testid="mock-team-page"]') as HTMLElement
    expect(page().dataset.active).toBe('false')
    await clickElement(cell)
    expect(page().dataset.active).toBe('true')
    expect(harness.container.querySelector('[data-phone-tabbar]')).toBeTruthy()
    await clickElement(page())
    expect(harness.container.querySelector('[data-phone-tabbar]')).toBeNull()
    expect(pager.style.overflowX).toBe('hidden')
  })
  it('keeps the way back to a conversation while a linked page of the organization tab opens another of its pages', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'chat-1' }]
    chatStoreMock.activeChatId = 'chat-1'
    let openPhoneTab: (linked?: boolean) => void = () => {}
    const { useNavigation } = edition.shell
    edition.shell.useNavigation = (input) => { openPhoneTab = input.openPhoneTab }
    edition.shell.phoneTab = {
      useEntry: () => ({ label: '团队', pending: 0 }),
      Page: ({ leaveLink }) => createNode('button', { 'data-testid': 'mock-team-page', onClick: leaveLink }),
    }
    onTestFinished(() => { edition.shell.useNavigation = useNavigation; delete edition.shell.phoneTab })
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLElement)
    const area = () => harness.container.querySelector('[data-testid="mock-chat-area"]')
    await act(async () => { openPhoneTab(true) })
    expect(area()?.getAttribute('data-hidden')).toBe('true')
    // The page a link opened asks for another page of the same tab, then the person backs out of both.
    await act(async () => { openPhoneTab(false) })
    await clickElement(harness.container.querySelector('[data-testid="mock-team-page"]') as HTMLElement)
    expect(area()?.getAttribute('data-hidden')).toBe('false')
  })
  it('keeps a single settings page in the pager and locks it only while viewing a detail', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    const pager = harness.container.querySelector('[data-mobile-tab-pager]') as HTMLElement
    const nav = () => harness.container.querySelector('[data-phone-tabbar]')
    const settings = () => pager.querySelector('[data-mobile-tab-page="settings"]:not([inert]) [data-testid="mock-settings-panel"]')
    const cell = nav()?.querySelector('[data-testid="' + AUTOMATION_TEST_IDS.mobileProfileNav + '"]')
    expect(cell).toBeTruthy()
    await clickElement(cell as HTMLElement)
    const panel = settings()
    expect(panel).toBeTruthy()
    expect(harness.container.querySelectorAll('[data-testid="mock-settings-panel"]')).toHaveLength(1)
    expect(nav()).toBeTruthy()
    expect(pager.style.overflowX).toBe('auto')
    await clickElement(panel?.querySelector('[data-testid="mock-settings-pick-about"]') as HTMLElement)
    expect(nav()).toBeNull()
    expect(pager.style.overflowX).toBe('hidden')
    await nativeBack()
    expect(nav()).toBeTruthy()
    expect(settings()).toBe(panel)
    expect(pager.style.overflowX).toBe('auto')
  })
  it('restores a conversation when leaving a settings deep link, then returns to its list', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'chat-1' }]
    chatStoreMock.activeChatId = 'chat-1'
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLElement)
    const area = () => harness.container.querySelector('[data-testid="mock-chat-area"]')
    expect(area()?.getAttribute('data-hidden')).toBe('false')
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'devices' } })) })
    expect(harness.container.querySelector('[data-mobile-tab-page="settings"]:not([inert])')).toBeTruthy()
    expect(area()?.getAttribute('data-hidden')).toBe('true')
    await nativeBack()
    expect(area()?.getAttribute('data-hidden')).toBe('false')
    await nativeBack()
    expect(harness.container.querySelector('[data-mobile-tab-page="chats"]:not([inert])')).toBeTruthy()
  })
  it('returns from linked phone settings to the partner tab without showing the settings index', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    await clickElement(harness.container.querySelector('[data-testid="' + AUTOMATION_TEST_IDS.mobileContactsNav + '"]') as HTMLElement)
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'devices' } })) })
    expect(harness.container.querySelector('[data-phone-tabbar]')).toBeNull()
    await nativeBack()
    expect(harness.container.querySelector('[data-mobile-tab-page="contacts"]:not([inert])')).toBeTruthy()
  })
  // Owner 11-12「设置里面不应该有咕咕设置吧?」: on a computer an old route to its 资料 / 连接应用 never opens Settings (it goes to
  // its chat: retiredAssistant.test.ts `openRetiredAssistantPage`); any other section still does.
  it('a desktop Settings route to the assistant\'s pages opens no Settings; another section does', async () => {
    platformMock.kind = 'web'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    for (const section of ['assistant', 'connectors', 'channels']) {
      await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section } })) })
      expect(harness.container.querySelector('[data-testid="mock-settings-panel"]')).toBeNull()
    }
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'devices' } })) })
    expect(harness.container.querySelector('[data-testid="mock-settings-panel"][data-section="devices"]')).not.toBeNull()
  })

  it.each(['owner','read-error'])('a phone with no assistant routes connected apps into Marketplace for %s',async state => {
    platformMock.kind = 'capacitor'; platformMock.capabilities.sessionHost = false
    connectionAuthority.mode = 'owner'; connectionAuthority.failed = state === 'read-error'
    await harness.render(createNode(MainLayout,{ user: { id: 'user-1',email: 'user@example.com',nickname: 'User' } }))
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'assistant' } })) })
    expect(harness.container.querySelector('[data-testid="mock-settings-panel"][data-section="assistant"]')).toBeNull()
    for (const section of ['connectors', 'channels']) {
      await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section } })) })
      expect(layerOpen('mobile-settings-layer')).toBe(true)
      expect(harness.container.querySelector(`[data-testid="mock-settings-panel"][data-section="${section}"]`)).not.toBeNull()
    }
  })
  it.each(['connectors', 'channels'] as const)('a %s Settings route uses the phone Marketplace', async section => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section } })) })
    expect(layerOpen('mobile-settings-layer')).toBe(true)
    expect(harness.container.querySelector(`[data-testid="mock-settings-panel"][data-section="${section}"]`)).not.toBeNull()
  })
  // The assistant is retired: no pinned row in 消息 — its private chat is a chat in the list like any other.
  it('pins no 咕咕 row in 消息', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    expect(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileAssistantNav}"]`)).toBeNull()
  })
  it('has no 咕咕 row where the assistant cannot be opened', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    const pages = [...harness.container.querySelectorAll<HTMLElement>('[data-mobile-tab-pager] > [data-mobile-tab-page]')]
    expect(pages.map((page) => page.dataset.mobileTabPage)).toEqual(MOBILE_TABS.filter((tab) => tab !== 'team'))
    expect(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileAssistantNav}"]`)).toBeNull()
  })
  it('keeps global notifications independent of the assistant without prepending attention rows', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    const read = vi.spyOn(needsYouTasks, 'useNeedsYouSessions').mockReturnValue({ rows: [], error: null, hosts: [] })
    try {
      await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
      expect(read).toHaveBeenCalled()
      expect(harness.container.querySelector('[data-mobile-tab-page="chats"] [data-needs-you-list-slot]')).toBeNull()
      expect(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileAssistantNav}"]`)).toBeNull()
    } finally { read.mockRestore() }
  })
  // #446 列表底栏不因聚焦收放;键盘是否遮住它只认原生 IME 信号。
  it('keeps the root tab bar mounted when an editable control gains focus without a keyboard signal', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    expect(harness.container.querySelector('nav')).toBeTruthy()
    expect(document.activeElement?.tagName).not.toBe('TEXTAREA')
    const input = document.createElement('textarea')
    harness.container.querySelector('[data-mobile-tab-page="chats"]')!.appendChild(input)
    await act(async () => { input.focus() })
    expect(harness.container.querySelector('nav')).toBeTruthy()
    await act(async () => { input.blur(); await Promise.resolve() })
    expect(harness.container.querySelector('nav')).toBeTruthy()
    const nav = harness.container.querySelector('nav')
    await act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: true })) })
    expect(harness.container.querySelector('nav')).toBe(nav)
    input.remove()
  })
  it('switches tab only once the pager settles on a whole page, and aligns the pager when a tab is tapped', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    const pager = harness.container.querySelector('[data-mobile-tab-pager]') as HTMLElement
    const page = (tab: string) => harness.container.querySelector(`[data-mobile-tab-page="${tab}"]`) as HTMLElement
    pager.getBoundingClientRect = () => ({ width: 390 }) as DOMRect
    let scrollLeft = 0
    Object.defineProperty(pager, 'scrollLeft', { configurable: true, get: () => scrollLeft, set: (value: number) => { scrollLeft = value } })
    const scrollTo = async (value: number) => {
      scrollLeft = value
      await act(async () => { pager.dispatchEvent(new Event('scroll')) })
    }
    await scrollTo(195)
    expect(page('contacts').hasAttribute('inert'), 'half-way between pages is not a switch').toBe(true)
    expect(page('chats').hasAttribute('inert')).toBe(false)
    // owner 10-07:选中态不切,tab 栏的亮暗却已经跟着手指走到两格中间。
    const position = () => (harness.container.querySelector('nav') as HTMLElement).style.getPropertyValue('--gg-tab-position')
    expect(position(), 'the tab bar gets the continuous position while dragging').toBe('0.5')
    await scrollTo(390)
    expect(page('contacts').hasAttribute('inert')).toBe(false)
    expect(page('chats').hasAttribute('inert')).toBe(true)
    expect(position()).toBe('1')
    await scrollTo(780)
    expect(page('settings').hasAttribute('inert')).toBe(false)
    expect(position()).toBe('2')
    await clickElement(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.mobileMessagesNav}"]`) as HTMLElement)
    expect(scrollLeft, 'a tab tap jumps the pager to that page').toBe(0)
    expect(page('chats').hasAttribute('inert')).toBe(false)
    expect(position(), 'a tab tap lights that tab at once').toBe('0')
  })
  it('locks horizontal paging while a full-screen sub-page is open', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: 'chat-1' }]
    chatStoreMock.activeChatId = 'chat-1'
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    const pager = harness.container.querySelector('[data-mobile-tab-pager]') as HTMLElement
    expect(pager.style.overflowX).toBe('auto')
    await clickElement(harness.container.querySelector('[data-testid="mock-chat-row"]') as HTMLElement)
    expect(pager.style.overflowX, 'inside a conversation the gesture belongs to that page').toBe('hidden')
    await act(async () => {
      window.dispatchEvent(new CustomEvent('gugu:native-back'))
      await Promise.resolve()
    })
    expect(pager.style.overflowX).toBe('auto')
  })
  // 「我的」常驻只藏:充值回到有积分卡的账户页,不能留在上次看的统计页。
  it('reopens the retained settings layer on the section a deep link asks for', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    const settings = () => harness.container.querySelector('[data-testid="mobile-settings-layer"] [data-testid="mock-settings-panel"]') as HTMLElement
    const recharge = () => act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: platformMock.kind === 'capacitor' ? 'account' : 'subscriptions' } })) })
    await recharge()
    expect(settings().getAttribute('data-section')).toBe('account')
    await clickElement(harness.container.querySelector('[data-testid="mock-settings-pick-about"]') as HTMLElement)
    expect(settings().getAttribute('data-section'), 'positive control: the user moved on inside the panel').toBe('about')
    await nativeBack()
    // Entered straight at a detail page: one back leaves 「我的」 for where the link was, ❌ first the settings home it never showed.
    expect(layerOpen('mobile-settings-layer'), 'one back leaves the settings layer').toBe(false)
    expect(settings().getAttribute('data-section'), 'closing resets the controlled phone settings page').toBe('account')
    await recharge()
    expect(settings().getAttribute('data-section')).toBe('account')
  })
  it('opens desktop subscriptions from the low-balance recharge action (#986)', async () => {
    await renderMainLayoutWithToast()
    await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: platformMock.kind === 'capacitor' ? 'account' : 'subscriptions' } })) })
    expect(document.querySelector('[data-testid="mock-settings-panel"]')?.getAttribute('data-section')).toBe('subscriptions')
  })
  // 桌面壳不分页:两层包裹都是 display:contents,聊天面照旧直接参与主区 flex 布局。
  it('keeps the desktop layout flat around the pager wrappers', async () => {
    platformMock.kind = 'web'
    platformMock.capabilities.sessionHost = false
    await renderMainLayoutWithToast()
    expect(harness.container.querySelector('[data-mobile-tab-pager]')).toBeNull()
    const list = harness.container.querySelector<HTMLElement>('.gg-shell-chat-list')!
    const pagerPage = list.parentElement!
    expect(pagerPage.style.display).toBe('contents')
    expect(pagerPage.parentElement!.style.display).toBe('contents')
    expect(chatSurfaceOf(harness.container)?.parentElement).toBe(pagerPage.parentElement!.parentElement)
  })
  it('reports the selected chat as on screen on the desktop chats tab only', async () => {
    chatStoreMock.chats = [{ id: 'chat-1' }]
    chatStoreMock.activeChatId = 'chat-1'
    await renderMainLayoutWithToast()
    expect(chatOnScreen(), 'boot lands on the tasks tab').toBeNull()
    await clickElement(harness.container.querySelector('[data-testid="mock-open-chats"]') as HTMLElement)
    expect(chatOnScreen()).toBe('chat-1')
    await clickElement(harness.container.querySelector('[data-testid="mock-open-tasks"]') as HTMLElement)
    expect(chatOnScreen()).toBeNull()
  })
})

// gugu.files.openWith from wherever the page is (an App's own page, a session's tab, another chat's panel): the chat shell
// brings the file's chat up and hands its panel the file with the host's answer — the one route, as a link to the file.
describe('MainLayout: files.openWith', () => {
  const detail = { chatId: 'g-open', itemId: 'F1', name: 'F1.md', typedName: 'F1.md', choice: { kind: 'none' } }

  it.each([false, true])('a topic file opens the shared source slot before the request is taken (blocks=%s)', async (blocks) => {
    platformMock.capabilities.sessionHost = blocks
    chatStoreMock.chats = [{ id: 'source', kind: 'group' }, { id: 'topic-file', kind: 'topic', source_chat_id: 'source', name: 'Topic' }] as never
    const restore = vi.fn()
    await renderMainLayoutWithToast()
    fileOwner.mockResolvedValue({ data: { chat_id: 'topic-file' }, error: null })
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: 'F1' }, { restore }) })
    if (blocks) expect(sessionPageViewRequests.openChat).toHaveBeenCalledWith('source', false, 'resource')
    else expect(chatStoreMock.setActiveChatId).toHaveBeenCalledWith('source')
    expect(takeChatAsk('source')).toEqual({ itemId: 'F1', opener: fileAnswer('F1', 'topic-file'), restore })
    expect(takeChatAsk('topic-file')).toBeNull()
  })

  // A file opened from a topic's message opens in that topic, on the phone as on the desktop: the topic stays the
  // conversation on screen (closing the file returns to it), and its panel takes the request; the file is still the source's.
  it.each(['phone', 'desktop'] as const)('a file opened from a topic message opens in that topic (%s)', async (shell) => {
    if (shell === 'phone') { platformMock.kind = 'capacitor'; platformMock.capabilities.sessionHost = false }
    takeChatAsk('source'); takeChatAsk('topic-file') // the chats' mailboxes outlive a case
    chatStoreMock.chats = [{ id: 'source', kind: 'group' }, { id: 'topic-file', kind: 'topic', source_chat_id: 'source', name: 'Topic' }] as never
    const message = { id: 'message-in-topic', chat_id: 'topic-file', content: 'page.html', retracted_at: null }
    const restore = vi.fn()
    await renderMainLayoutWithToast()
    fileOwner.mockResolvedValue({ data: { chat_id: 'source' }, error: null })
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: 'F1' }, { message: message as never, restore }) })
    if (shell === 'phone') {
      expect(chatStoreMock.setActiveChatId, 'the topic stays on screen').toHaveBeenCalledWith('topic-file')
      expect(chatStoreMock.setActiveChatId, 'never its source group').not.toHaveBeenCalledWith('source')
    } else expect(sessionPageViewRequests.openChat).toHaveBeenCalledExactlyOnceWith('topic-file', false, 'resource')
    expect(takeChatAsk('topic-file')).toMatchObject({ itemId: 'F1', opener: { itemId: 'F1', chatId: 'topic-file' }, message, restore })
    expect(takeChatAsk('source')).toBeNull()
  })

  it('the file\'s chat comes up and its panel is asked for the file, with the host\'s answer', async () => {
    chatStoreMock.chats = [{ id: 'g-open', kind: 'group', name: 'G' } as never]
    await renderMainLayoutWithToast()
    await act(async () => { window.dispatchEvent(new CustomEvent(APP_OPEN_WITH_EVENT, { detail })) })
    // 桌面上对话是会话页这屏的一块:请会话页把它摆出来。
    expect(sessionPageViewRequests.openChat).toHaveBeenCalledWith('g-open', false, 'resource')
    expect(takeChatAsk('g-open'), 'a page asked: what it opens has that page as its 上一页').toEqual({ itemId: 'F1', opener: detail })
  })

  it('a message file request keeps its originating message for the native preview actions', async () => {
    chatStoreMock.chats = [{ id: 'g-open', kind: 'group', name: 'G' } as never]
    const message = { id: 'message-origin', content: 'attachment', retracted_at: null }
    await renderMainLayoutWithToast()
    const restore = vi.fn()
    fileOwner.mockResolvedValue({ data: { chat_id: 'g-open' }, error: null })
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: 'F1' }, { message: message as never, restore }) })
    expect(takeChatAsk('g-open')).toEqual({ itemId: 'F1', opener: fileAnswer('F1', 'g-open'), message, restore })
  })

  it('a chat the person is not in: said, and nothing asked of any panel', async () => {
    chatStoreMock.chats = []
    const { toast } = await renderMainLayoutWithToast()
    await act(async () => { window.dispatchEvent(new CustomEvent(APP_OPEN_WITH_EVENT, { detail })) })
    expect(toast).toHaveBeenCalledTimes(1)
    expect(chatStoreMock.setActiveChatId).not.toHaveBeenCalled()
    expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
    expect(takeChatAsk('g-open')).toBeNull()
  })
})


it.each(['owned', 'group'] as const)('opens a %s file on its file host and preserves the authorized source message', async kind => {
  const chatId = 'file-chat'
  const source = message({ id: 'receipt', chat_id: chatId, file_item_id: 'F1' })
  chatStoreMock.chats = [{ id: chatId, kind: kind === 'owned' ? 'dm' : 'group', peer_user_id: kind === 'owned' ? 'agent' : null }] as never
  if (kind === 'owned') { sessionRoute.contacts = [{ id: 'agent', type: 'agent', owner_user_id: 'user-1' }]; sessionRoute.remote = true }
  fileOwner.mockResolvedValue({ data: { chat_id: chatId }, error: null })
  openNativeConversation.mockClear()
  await renderMainLayoutWithToast()
  // Named as the attachment's card names it: a file known not to be a picture waits in its chat (a picture opens the viewer).
  await act(async () => { await openLinkTarget({ kind: 'file', itemId: 'F1' }, { message: source, fileName: 'F1.md' }) })
  if (kind === 'owned') {
    expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
    expect(openNativeConversation).toHaveBeenCalledWith({ kind: 'session', sessionId: 'task-session', projectId: 'project', deviceId: 'host' })
    expect(resourceHosts.host).toHaveBeenCalledWith('user-1', chatId, expect.objectContaining({ sessionId: 'task-session', projectId: 'project' }))
  } else {
    expect(sessionPageViewRequests.openChat).toHaveBeenCalledExactlyOnceWith(chatId, false, 'resource')
    expect(openNativeConversation).not.toHaveBeenCalled()
  }
  // Its waiting page was asked of the message's chat first: the answer turns that page into the file.
  expect(takeChatAsk(chatId)).toEqual({ itemId: 'F1', opener: { ...fileAnswer('F1', chatId), wait: expect.any(String) }, message: source })
})

// An agent's file goes up beside its task (which may take a while): the host refusing it before that leaves no waiting
// ask behind for the task page to open later.
it.each(['owned', 'group'] as const)('a %s file the host refuses: nothing is left waiting in its chat', async kind => {
  const chatId = 'refused-file-chat'
  const source = message({ id: 'receipt-refused', chat_id: chatId, file_item_id: 'F9' })
  chatStoreMock.chats = [{ id: chatId, kind: kind === 'owned' ? 'dm' : 'group', peer_user_id: kind === 'owned' ? 'agent' : null }] as never
  if (kind === 'owned') { sessionRoute.contacts = [{ id: 'agent', type: 'agent', owner_user_id: 'user-1' }]; sessionRoute.remote = true }
  fileOwner.mockResolvedValue({ data: null, error: null })
  await renderMainLayoutWithToast()
  await act(async () => { await expect(openLinkTarget({ kind: 'file', itemId: 'F9' }, { message: source })).rejects.toThrow() })
  expect(takeChatAsk(chatId)).toBeNull()
})

// A link with no message of its own (one in a task page's text): no chat to wait in, nothing asked before the answer.
it('a file link clicked outside any message: nothing waits; the answer opens the file\'s chat', async () => {
  chatStoreMock.chats = [{ id: 'file-group', kind: 'group' }] as never
  fileOwner.mockResolvedValue({ data: { chat_id: 'file-group' }, error: null })
  await renderMainLayoutWithToast()
  let opened!: Promise<unknown>
  act(() => { opened = openLinkTarget({ kind: 'file', itemId: 'F7' }); void opened.catch(() => undefined) })
  expect(takeChatAsk('file-group')).toBeNull()
  await act(async () => { await opened })
  expect(takeChatAsk('file-group')).toEqual({ itemId: 'F7', opener: fileAnswer('F7', 'file-group') })
})

it('opens an owned agent\'s file beside its task on the phone, as on a computer', async () => {
  platformMock.kind = 'capacitor'
  platformMock.capabilities.sessionHost = false
  const chatId = 'phone-file-chat'
  chatStoreMock.chats = [{ id: chatId, kind: 'dm', peer_user_id: 'agent' }] as never
  sessionRoute.contacts = [{ id: 'agent', type: 'agent', owner_user_id: 'user-1' }]; sessionRoute.remote = true
  fileOwner.mockResolvedValue({ data: { chat_id: chatId }, error: null })
  resourceHosts.host.mockClear()
  await renderMainLayoutWithToast()
  await act(async () => { void openLinkTarget({ kind: 'file', itemId: 'F1' }).catch(() => undefined) })
  await vi.waitFor(() => expect(resourceHosts.host).toHaveBeenCalledWith('user-1', chatId, expect.objectContaining({ sessionId: 'task-session', projectId: 'project' })))
  expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
  expect(takeChatAsk(chatId)).toMatchObject({ itemId: 'F1' })
})

it('opens an App card beside the owned agent session without an IM block', async () => {
  sessionRoute.remote = true
  chatStoreMock.chats = [{ id: 'owned-app', kind: 'dm', peer_user_id: 'agent' }] as never
  sessionRoute.contacts = [{ id: 'agent', type: 'agent', owner_user_id: 'user-1' }]
  openNativeConversation.mockClear()
  await renderMainLayoutWithToast()
  await act(async () => { await openLinkTarget({ kind: 'app', extensionId: 'board', tab: 'main', path: '', query: {}, place: { chat: 'owned-app' } }) })
  expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
  expect(openNativeConversation).toHaveBeenCalledWith({ kind: 'session', sessionId: 'task-session', projectId: 'project', deviceId: 'host' })
  expect(resourceHosts.host).toHaveBeenCalledWith('user-1', 'owned-app', expect.objectContaining({ sessionId: 'task-session' }))
  expect(takeChatAsk('owned-app')).toEqual({ app: 'board', tab: 'main' })
})

it('rejects file navigation when the task bridge is absent, and toasts a failed Open With event', async () => {
  chatStoreMock.chats = [{ id: 'file-chat', kind: 'dm' }] as never
  fileOwner.mockResolvedValue({ data: { chat_id: 'file-chat' }, error: null })
  const toast = vi.fn()
  await renderMainLayoutWithToast(toast)
  delete (window as unknown as Record<string, unknown>).__GUGU_SESSIONPAGE_VIEW_REQUESTS__
  await act(async () => { await expect(openLinkTarget({ kind: 'file', itemId: 'F1' })).rejects.toThrow() })
  expect(takeChatAsk('file-chat')).toBeNull()
  await act(async () => { window.dispatchEvent(new CustomEvent(APP_OPEN_WITH_EVENT, { detail: {
    chatId: 'file-chat', itemId: 'F1', name: 'proof.txt', typedName: 'proof.txt', choice: { kind: 'none' },
  } })) })
  expect(toast).toHaveBeenCalledWith(expect.any(String), 'error')
  expect(takeChatAsk('file-chat')).toBeNull()
})

describe('MainLayout: personal assistant destinations', () => {
  const shell = { ownerId: null, ownerName: 'User', ownerAvatar: null,
    retiredAssistant: { id: 'personal-agent', display_name: '咕咕', avatar: null },
    retiredAssistantState: 'found' as const, retiredAssistantChatId: 'personal-dm' }

  beforeEach(() => { installShellIdentityBridge(); publishShellIdentity(shell) })
  afterEach(() => { publishShellIdentity({ ...shell, retiredAssistant: null, retiredAssistantState: 'none', retiredAssistantChatId: null }) })

  // The assistant is retired: every route into its chat is that chat as any chat, with the requested action kept: file, draft,
  // notification, chat link (verify-pass1 D10).
  const PERSONAL_DM = '0b1e7c1a-0000-4000-8000-0000000000aa'
  it.each([
      ['resource-file', { chatId: PERSONAL_DM, itemId: 'personal-file' }],
      [APP_OPEN_WITH_EVENT, { chatId: PERSONAL_DM, itemId: 'personal-file', name: 'budget.md', typedName: 'budget.md', choice: { kind: 'none' } }],
      [APP_COMPOSE_EVENT, { chatId: PERSONAL_DM, text: 'follow-up' }],
      [UI_EVENTS.notificationClicked, { chatId: PERSONAL_DM }],
      ['chat-link', { chatId: PERSONAL_DM }],
    ])('opens %s as any chat, and preserves the requested action', async (name, detail) => {
      chatStoreMock.chats = [{ id: PERSONAL_DM, kind: 'dm', peer_user_id: 'personal-agent' } as never]
      fileOwner.mockResolvedValue({ data: { chat_id: PERSONAL_DM }, error: null })
      const navigate = vi.spyOn(appState.navigation, 'navigate').mockImplementation(() => undefined)
      try {
        await renderMainLayoutWithToast()
        await act(async () => {
          publishShellIdentity({ ...shell, ownerId: 'user-1', retiredAssistantChatId: PERSONAL_DM })
        })
        await act(async () => {
          if (name === 'resource-file' && 'itemId' in detail) await openLinkTarget({ kind: 'file', itemId: detail.itemId })
          else if (name === 'chat-link') await clickLink(conversationLink(PERSONAL_DM))
          else window.dispatchEvent(new CustomEvent(name, { detail }))
        })
        // Not the App's page: no entry leads there.
        expect(navigate).not.toHaveBeenCalledWith('app', { appId: ASSISTANT_APP_ID })
        expect(sessionPageViewRequests.openChat.mock.calls[0]?.[0]).toBe(PERSONAL_DM)
        if ('itemId' in detail) expect((takeChatAsk(PERSONAL_DM) as { itemId?: string } | null)?.itemId).toBe('personal-file')
        if ('text' in detail) expect(chatStoreMock.writeDraft).toHaveBeenCalledWith(PERSONAL_DM, { at: 'end', text: 'follow-up' })
      } finally { navigate.mockRestore() }
    })
})

it.each(['group', 'topic', 'owned', 'assistant'] as const)('places an annotated image in its %s destination while another chat is active, without quoting anything', async kind => {
  const target = '0b1e7c1a-0000-4000-8000-000000000002', parent = '0b1e7c1a-0000-4000-8000-000000000001'
  const dm = kind === 'owned' || kind === 'assistant'
  chatStoreMock.activeChatId = 'other-chat'
  chatStoreMock.chats = [{ id: parent, kind: 'group' }, { id: target, kind: dm ? 'dm' : kind, source_chat_id: kind === 'topic' ? parent : null, peer_user_id: dm ? 'agent' : null }] as never
  if (kind === 'owned') sessionRoute.contacts = [{ id: 'agent', type: 'agent', owner_user_id: 'user-1' }]
  if (kind === 'assistant') { installShellIdentityBridge(); publishShellIdentity({ retiredAssistant: { id: 'agent' }, retiredAssistantState: 'found', retiredAssistantChatId: target } as never) }
  await renderMainLayoutWithToast()
  await act(async () => { window.dispatchEvent(new CustomEvent(APP_COMPOSE_EVENT, { detail: {
    chatId: target, text: '① Check this', images: [{ name: 'edited.png', type: 'image/png', bytes: new ArrayBuffer(3) }],
  } })) })
  // The owned agent's own composer takes the image; a quote left in that chat's draft is dropped, not sent with it.
  if (kind === 'owned') expect(chatStoreMock.setDraftQuote).toHaveBeenCalledWith(target, null)
  else expect(chatStoreMock.setDraftQuote).not.toHaveBeenCalled()
  expect(chatStoreMock.writeDraft).toHaveBeenCalledWith(target, kind === 'owned' ? '① Check this' : { at: 'end', text: '① Check this' })
  expect(chatStoreMock.setDraftAttachments).toHaveBeenCalledWith(target, [expect.objectContaining({ file: expect.objectContaining({ name: 'edited.png', type: 'image/png' }) })])
  expect(chatStoreMock.sendMessageToChat).not.toHaveBeenCalled()
  if (kind === 'assistant') await act(async () => publishShellIdentity({ retiredAssistant: null, retiredAssistantChatId: null } as never))
})

it.each(['group', 'topic'] as const)('keeps a private annotated image private in its %s destination draft', async kind => {
  const target = '0b1e7c1a-0000-4000-8000-000000000002', parent = '0b1e7c1a-0000-4000-8000-000000000001'
  chatStoreMock.activeChatId = 'other-chat'
  chatStoreMock.chats = [{ id: parent, kind: 'group' }, { id: target, kind, source_chat_id: kind === 'topic' ? parent : null }] as never
  await renderMainLayoutWithToast()
  await act(async () => { window.dispatchEvent(new CustomEvent(APP_COMPOSE_EVENT, { detail: {
    chatId: target, text: '① Check this', whisperTo: 'agent', images: [{ name: 'edited.png', type: 'image/png', bytes: new ArrayBuffer(3) }],
  } })) })
  expect(chatStoreMock.setDraftWhisper).toHaveBeenCalledWith(target, 'agent')
  expect(chatStoreMock.setDraftQuote).not.toHaveBeenCalled()
  expect(chatStoreMock.setDraftAttachments).toHaveBeenCalledWith(target, [expect.objectContaining({ file: expect.objectContaining({ name: 'edited.png' }), onlyTo: 'agent' })])
})

// Links and notifications retain the topic address. A file with no conversation to open from opens in the shared source
// slot; one opened from a conversation (a group or a topic, on the desktop and the phone) opens there.

describe('MainLayout: opening a topic on the desktop', () => {
  // 对话链接只认 UUID 形的对话 id(真对话就是这样)。
  const SRC = '0b1e7c1a-0000-4000-8000-000000000001'
  const TOPIC = '0b1e7c1a-0000-4000-8000-000000000002'
  const ways: Array<[string, () => void, string]> = [
    ['a conversation link', () => { clickLink(conversationLink(TOPIC)) }, TOPIC],
    ['a notification', () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.notificationClicked, { detail: { chatId: TOPIC } })) }, TOPIC],
    ['a phone notification', () => { notificationClicks.listener!({ chatId: TOPIC }) }, TOPIC],
    ['an App naming it', () => { window.dispatchEvent(new CustomEvent(APP_OPEN_WITH_EVENT, { detail: { chatId: TOPIC, itemId: 'F1', name: 'F1.md', typedName: 'F1.md', choice: { kind: 'none' } } })) }, TOPIC],
  ]
  // A topic is a main conversation of its own (#62): every way in opens the topic itself, never its source.
  it.each(ways)('from %s, through the one door', async (_way, open, target) => {
    chatStoreMock.chats = [{ id: SRC, kind: 'group', name: '咕咕内测群' }, { id: TOPIC, kind: 'topic', name: '登录页白屏', source_chat_id: SRC }] as never
    await renderMainLayoutWithToast()
    await act(async () => {
      open()
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
    })
    expect(sessionPageViewRequests.openChat.mock.calls[0]).toEqual(_way === 'an App naming it' ? [target, false, 'resource'] : [target, false])
  })
  it('unsubscribes notification clicks when MainLayout unmounts', async () => {
    await renderMainLayoutWithToast()
    expect(platformMock.subscribeNotificationClicks).toHaveBeenCalled()
    notificationClicks.unsubscribe.mockClear()
    await harness.render(null)
    expect(notificationClicks.unsubscribe).toHaveBeenCalledOnce()
  })
  it('keeps one phone notification subscription across startup rerenders', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await renderMainLayoutWithToast(vi.fn(), false)
    for (const effectsActive of [true, false, true]) {
      await renderMainLayoutWithToast(vi.fn(), effectsActive)
    }
    expect(platformMock.subscribeNotificationClicks).toHaveBeenCalledOnce()
    expect(notificationClicks.unsubscribe).not.toHaveBeenCalled()
    await harness.render(null)
    expect(notificationClicks.unsubscribe).toHaveBeenCalledOnce()
  })
  it('delivers the retained cold tap to the latest open and still handles warm clicks', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await renderMainLayoutWithToast(vi.fn(), false)
    // The plugin consumes its retained tap for the first listener, even if JS receives it later.
    const coldClick = notificationClicks.listener!
    const initialOpen = chatStoreMock.setActiveChatId
    chatStoreMock.setActiveChatId = vi.fn()
    for (const effectsActive of [true, false, true]) {
      await renderMainLayoutWithToast(vi.fn(), effectsActive)
    }
    await act(async () => { coldClick({ chatId: 'cold-chat' }) })
    expect(chatStoreMock.setActiveChatId).toHaveBeenCalledExactlyOnceWith('cold-chat')
    expect(initialOpen).not.toHaveBeenCalled()
    chatStoreMock.setActiveChatId.mockClear()
    await act(async () => { notificationClicks.listener!({ chatId: 'warm-chat' }) })
    expect(chatStoreMock.setActiveChatId).toHaveBeenCalledExactlyOnceWith('warm-chat')
    chatStoreMock.setActiveChatId.mockClear()
    await act(async () => {
      window.dispatchEvent(new CustomEvent(UI_EVENTS.notificationClicked, { detail: { chatId: 'window-chat' } }))
    })
    expect(chatStoreMock.setActiveChatId).toHaveBeenCalledExactlyOnceWith('window-chat')
    await harness.render(null)
    chatStoreMock.setActiveChatId.mockClear()
    await act(async () => { coldClick({ chatId: 'after-unmount' }) })
    expect(chatStoreMock.setActiveChatId).not.toHaveBeenCalled()
  })
  it('does not navigate for a phone notification without a chatId', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    await renderMainLayoutWithToast()
    chatStoreMock.setActiveChatId.mockClear()
    sessionPageViewRequests.openChat.mockClear()
    await act(async () => { notificationClicks.listener!({ chatId: null }) })
    expect(chatStoreMock.setActiveChatId).not.toHaveBeenCalled()
    expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
  })
  it('a tap on a message notification opens its conversation at that message, and leaves the list as it was filtered', async () => {
    platformMock.kind = 'capacitor'
    platformMock.capabilities.sessionHost = false
    chatStoreMock.chats = [{ id: SRC, kind: 'group', name: '咕咕内测群' }, { id: TOPIC, kind: 'topic', name: '登录页白屏', source_chat_id: SRC }] as never
    await renderMainLayoutWithToast()
    chatStoreMock.setActiveChatId.mockClear()
    chatServiceMock.getMessageById.mockClear()
    revealRoute.asked.mockClear()
    const filters = '__GUGU_SIDEBAR_SELECTED_FILTERS__'
    vi.stubGlobal(filters, ['group'])
    await act(async () => { notificationClicks.listener!({ chatId: TOPIC, messageId: '0b1e7c1a-0000-4000-8000-000000000003' }) })
    expect(chatStoreMock.setActiveChatId).toHaveBeenCalledExactlyOnceWith(TOPIC)
    expect(revealRoute.asked).toHaveBeenCalledExactlyOnceWith(TOPIC, '0b1e7c1a-0000-4000-8000-000000000003', 'chats')
    // Nothing is read before the conversation opens: a tap on a slow or lost line still moves at once.
    expect(chatServiceMock.getMessageById).not.toHaveBeenCalled()
    expect((window as unknown as Record<string, unknown>)[filters]).toEqual(['group'])
    // What an agent said on its own is no message of the conversation: the tap opens it and looks for none.
    revealRoute.asked.mockClear()
    await act(async () => { notificationClicks.listener!({ chatId: SRC }) })
    expect(chatStoreMock.setActiveChatId).toHaveBeenLastCalledWith(SRC)
    expect(revealRoute.asked).not.toHaveBeenCalled()
  })
})


describe('MainLayout: an App requested from a topic uses the shared source slot', () => {
  it('ignores App events without a payload', async () => {
    const { toast } = await renderMainLayoutWithToast()
    resourceChat.mockClear()
    await act(async () => {
      for (const event of [APP_COMPOSE_EVENT, APP_OPEN_WITH_EVENT, APP_OPEN_IN_CHAT_EVENT, UI_EVENTS.openApp]) {
        window.dispatchEvent(new CustomEvent(event))
      }
    })
    expect(chatStoreMock.writeDraft).not.toHaveBeenCalled()
    expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
    expect(resourceChat).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('opens the destination group, appends a cited file and image in order and focuses the draft without sending', async () => {
    const group = { id: 'draft-citation-chat', kind: 'group' }
    const chatId = group.id
    const link = 'gugu-file://0c000000-0000-4000-8000-0000000000a1'
    const existing: DraftAttachment = {
      id: 'existing', kind: 'image', file: new File(['original'], 'existing.png', { type: 'image/png' }),
    }
    chatStoreMock.chats = [group]
    chatStoreMock.draftAttachments[chatId] = [existing]
    draftValues.set(chatId, 'Keep this. ')
    const focus = vi.fn()
    const hook = vi.spyOn(await import('../../../../apps/desktop/src/layouts/mainLayout/useComposerFocusForUserEntry'), 'useComposerFocusForUserEntry').mockReturnValue(focus)
    try {
      await renderMainLayoutWithToast()
      await act(async () => {
        window.dispatchEvent(new CustomEvent(APP_COMPOSE_EVENT, { detail: {
          chatId, text: 'Review this', refs: [{ label: 'Evidence', link }],
          images: [{ bytes: new ArrayBuffer(3), type: 'image/png', name: 'new.png' }],
        } }))
      })
      expect(draftValues.get(chatId)).toBe(`Keep this. \nReview this\n@[Evidence](${link})`)
      expect(chatStoreMock.setDraftAttachments).toHaveBeenCalledExactlyOnceWith(chatId, [
        existing, expect.objectContaining({ kind: 'image', file: expect.objectContaining({ name: 'new.png', size: 3 }) }),
      ])
      expect(sessionPageViewRequests.openChat.mock.calls[0]?.[0]).toBe(chatId)
      expect(focus).toHaveBeenCalledWith('quote-attached', chatId)
      expect(chatStoreMock.sendMessageToChat).not.toHaveBeenCalled()
    } finally { hook.mockRestore() }
  })

  it('toasts an App route lookup error without opening a chat', async () => {
    using warnings = vi.spyOn(console, 'warn')
    const chatId = 'failed-app-route'
    chatStoreMock.activeChatId = chatId
    chatStoreMock.chats = [{ id: chatId }]
    resourceChat.mockRejectedValueOnce(Object.assign(new Error('App route failed'), { code: '42501' }))
    const { toast } = await renderMainLayoutWithToast()
    await act(async () => {
      window.dispatchEvent(new CustomEvent(APP_OPEN_IN_CHAT_EVENT, { detail: { extensionId: 'board' } }))
    })
    expect(resourceChat).toHaveBeenLastCalledWith('layout-token', chatId, 'user-1')
    expect(toast).toHaveBeenCalledExactlyOnceWith('无法打开对话，请检查网络后重试', 'error')
    expect(warnings).toHaveBeenCalledWith('[chat/open-app] operation failed', { name: 'Error', code: '42501' })
    expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
    expect(takeChatAsk(chatId)).toBeNull()
  })

  it.each([UI_EVENTS.openApp, APP_OPEN_IN_CHAT_EVENT])('%s resolves a topic absent from the local list to its source', async (eventName) => {
    chatStoreMock.chats = [{ id: 'source-app', kind: 'group' }] as never
    resourceChat.mockResolvedValueOnce('source-app')
    await renderMainLayoutWithToast()
    await act(async () => {
      window.dispatchEvent(new CustomEvent(eventName, { detail: { chatId: 'topic-app', extensionId: 'board' } }))
    })
    expect(resourceChat).toHaveBeenLastCalledWith('layout-token', 'topic-app', 'user-1')
    expect(sessionPageViewRequests.openChat).toHaveBeenCalledWith('source-app', false, 'resource')
    expect(takeChatAsk('source-app')).toEqual({ app: 'board' })
    expect(takeChatAsk('topic-app')).toBeNull()
  })
})

// The returned route must name the mounted topic/task viewport, including phone presentation.
describe('MainLayout: message link presentation identity', () => {
  it.each([false, true])('routes a topic message to the topic itself (phone=%s)', async (phone) => {
    if (phone) { platformMock.kind = 'capacitor'; platformMock.capabilities.sessionHost = false }
    const source = '0b1e7c1a-0000-4000-8000-000000000001', topic = '0b1e7c1a-0000-4000-8000-000000000002'
    chatServiceMock.getMessageById.mockResolvedValue({ id: MESSAGE_ID, chat_id: topic })
    chatStoreMock.chats = [{ id: source, kind: 'group' }, { id: topic, kind: 'topic', source_chat_id: source }] as never
    await renderMainLayoutWithToast()
    await act(async () => { clickLink(conversationLink(topic, MESSAGE_ID)); for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(revealRoute.asked).toHaveBeenLastCalledWith(topic, MESSAGE_ID, phone ? 'chats' : `chat:${topic}`)
  })
  it('opens an activity address by public number and reveals only a live message belonging to that conversation', async () => {
    const chat = '0b1e7c1a-0000-4000-8000-000000000001'
    const target = { kind: 'chat', chatId: '123456' } as const
    const chats = [{ id: chat, public_id: 123456, kind: 'group', ...unread(0) }]
    chatStoreMock.chats = chats
    await renderMainLayoutWithToast()
    publishChatSummaries(chats)
    try {
      await act(async () => { await openLinkTarget(target) })
      expect(sessionPageViewRequests.openChat).toHaveBeenLastCalledWith(chat, false)
      chatServiceMock.getMessageById.mockResolvedValueOnce({ id: MESSAGE_ID, chat_id: chat })
      await act(async () => { await openLinkTarget({ ...target, messageId: MESSAGE_ID }) })
      expect(revealRoute.asked).toHaveBeenLastCalledWith(chat, MESSAGE_ID, `chat:${chat}`)
      revealRoute.asked.mockClear()
      for (const message of [{ chat_id: 'another-group' }, { chat_id: chat, retracted_at: '2026-01-01' }]) {
        chatServiceMock.getMessageById.mockResolvedValueOnce({ id: MESSAGE_ID, ...message })
        await act(async () => { await expect(openLinkTarget({ ...target, messageId: MESSAGE_ID })).rejects.toThrow() })
      }
      await act(async () => { await expect(openLinkTarget({ ...target, chatId: '987654' })).rejects.toThrow() })
      expect(revealRoute.asked).not.toHaveBeenCalled()
    } finally {
      publishChatSummaries([])
    }
  })
})


describe('MainLayout: initial private-chat drafts', () => {
  it.each([true, false])('writes the draft through the shared entry when existing=%s', async (existing) => {
    platformMock.kind = 'web'
    platformMock.capabilities.sessionHost = false
    if (existing) chatStoreMock.chats = [{ id: 'private-chat', kind: 'dm', peer_user_id: 'recipient' }] as never
    chatServiceMock.getOrCreateDM.mockResolvedValue('private-chat')
    await harness.render(createNode(MainLayout, { user: { id: 'user-1', email: 'user@example.com', nickname: 'User' } }))
    await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="mock-open-contacts"]')!)
    // 桌面联系人是弹窗(@@@page-modal),画在 document.body 上。
    await clickElement(document.querySelector<HTMLElement>('[data-testid="mock-contact-draft"]')!)
    expect(chatStoreMock.writeDraft).toHaveBeenCalledWith('private-chat', 'initial private draft')
    expect(draftValues.get('private-chat')).toBe('initial private draft')
  })
})


describe('MainLayout: 「发消息」 to someone who is not a friend', () => {
  it('gives the reason instead of blaming the network, and 添加好友 opens the request sheet for that person', async () => {
    platformMock.kind = 'web'
    platformMock.capabilities.sessionHost = false
    chatServiceMock.getOrCreateDM.mockRejectedValue(Object.assign(new Error('dm_friendship_required'), { code: 'dm_friendship_required' }))
    const { toast } = await renderMainLayoutWithToast()
    await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="mock-chat-area-profile-chat"]')!)
    expect(toast).not.toHaveBeenCalled()
    const [notice] = vi.mocked(notify).mock.lastCall!
    expect(notice).toMatchObject({ tier: 'error', title: i18n.t('session:humanDm.friendshipRequired'), action: { label: i18n.t('messaging:humanDm.addFriend') } })
    await act(async () => { notice.action!.onClick() })
    await waitForCondition(() => document.querySelector('[data-testid="friend-request-sheet"]')?.textContent?.includes('Recipient') === true, 'request sheet not opened for the person')
  })
})

describe('MainLayout: agent sender-name entry', () => {
  it.each(['owned', 'existing-external', 'new-external'] as const)('uses the contact chat action and its access rules for %s', async scenario => {
    const peer = { id: 'sender-agent', type: 'agent', display_name: 'Sender agent', owner_user_id: scenario === 'owned' ? 'user-1' : 'other-owner' }
    sessionRoute.contacts = [peer]
    installIdentityDirectoryBridge()
    publishIdentityDirectory({ [peer.id]: peer as never }, null)
    openNativeConversation.mockClear()
    if (scenario === 'owned') vi.stubGlobal('electronAPI', {
      invoke: vi.fn(async () => ({ projectId: 'native-project', sessionId: 'native-session', view: 'general', platformRecovery: null, projectionError: null })),
      eventOn: () => () => {},
    })
    if (scenario === 'existing-external') chatStoreMock.chats = [{ id: 'sender-dm', kind: 'dm', peer_user_id: peer.id }] as never
    // The server decides who may open an agent's private chat; this is its refusal.
    if (scenario === 'new-external') chatServiceMock.getOrCreateDM.mockRejectedValue(Object.assign(
      new Error('Cannot open a DM with an agent you do not own; use the shared group'), { hint: 'dm_agent_not_open' }))
    else chatServiceMock.getOrCreateDM.mockResolvedValue('sender-dm')
    const { toast } = await renderMainLayoutWithToast()
    await act(async () => { await openLinkTarget({ kind: 'sender', userId: peer.id }) })
    if (scenario === 'new-external') {
      expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
      // The refusal's sentence comes from the one error table.
      expect(toast).toHaveBeenCalledExactlyOnceWith(translateSessionMessage('agentDm.notOpen'), 'error')
    } else if (scenario === 'owned') {
      expect(sessionPageViewRequests.openChat).not.toHaveBeenCalled()
      expect(openNativeConversation).toHaveBeenCalledWith({ kind: 'session', sessionId: 'native-session', projectId: 'native-project' })
      expect(chatServiceMock.getOrCreateDM).toHaveBeenCalledWith('user-1', peer.id)
    } else {
      // A sender's name is clicked inside a conversation on the screen: the DM opens within that screen's entry.
      expect(sessionPageViewRequests.openChat).toHaveBeenCalledWith('sender-dm', false, undefined, true)
      expect(chatServiceMock.getOrCreateDM).not.toHaveBeenCalled()
    }
  })
})

// 在新窗口打开 on an agent's row: its task opens in a window of its own (the session row's 在新窗口打开), ❌ in front.
it('opens an owned agent\'s task in a window of its own when asked for one', async () => {
  const { openOwnedAgentEntry } = await import('../../../../apps/desktop/src/lib/ownedAgentConversation')
  const { auxWindows } = await import('../../../../apps/desktop/src/session/renderer/app/aux-windows')
  sessionRoute.contacts = [{ id: 'window-agent', type: 'agent', owner_user_id: 'user-1' }]
  chatStoreMock.chats = [{ id: 'window-dm', kind: 'dm', peer_user_id: 'window-agent' }] as never
  vi.stubGlobal('electronAPI', {
    invoke: vi.fn(async () => ({ projectId: 'native-project', sessionId: 'native-session', view: 'general', platformRecovery: null, projectionError: null })),
    eventOn: () => () => {},
  })
  openNativeConversation.mockClear()
  await renderMainLayoutWithToast()
  try {
    await act(async () => { expect(openOwnedAgentEntry('window-dm', 'window-agent', undefined, undefined, undefined, 'window')).toBe(true) })
    await vi.waitFor(() => expect(auxWindows.windowOfSession('native-session')?.content).toEqual({ kind: 'session', projectId: 'native-project', sessionId: 'native-session' }))
    expect(openNativeConversation).not.toHaveBeenCalled()
  } finally {
    for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id)
  }
})

it('does not create private conversations or refresh their timestamps when owned agents appear at startup', async () => {
  sessionRoute.contacts = [
    { id: 'unused-owned-agent', type: 'agent', owner_user_id: 'user-1' },
    { id: 'existing-owned-agent', type: 'agent', owner_user_id: 'user-1' },
  ]
  const existing = { id: 'existing-private', kind: 'dm', peer_user_id: 'existing-owned-agent', created_at: '2026-10-01T00:00:00Z', last_message_at: '2026-10-28T00:00:00Z' }
  chatStoreMock.chats = [existing] as never
  chatServiceMock.getOrCreateDM.mockResolvedValue('unwanted-empty-private')
  await renderMainLayoutWithToast()
  expect(chatServiceMock.getOrCreateDM).not.toHaveBeenCalled()
  expect(chatStoreMock.upsertChat).not.toHaveBeenCalled()
  expect(chatStoreMock.refreshChats).not.toHaveBeenCalled()
  expect(chatStoreMock.chats).toEqual([existing])
})
