import { messageForUser } from '@/lib/userFacingError';
import { MemberPicker, MEMBER_PICKER_SHEET } from '../components/member-picker/MemberPicker'
import { commandLabel } from '@renderer/lib/commands/command-copy'
import { PAGE_MODAL_FRAME, Sheet } from '../components/ui/Sheet'
import { ModalClose } from '../components/ui/ModalClose'
import { PaneHeader } from '../components/ui/Pane'
import { RightPanelBackButton } from '../components/chat/RightPanel'
import { SessionAppFrame } from '../components/appSlot/SessionAppFrame'
import { peekInstalledApps } from '../session/renderer/features/extensions/installed-extensions'
import { LISTED_HOST } from '../components/appSlot/hereHost'
import { ResourceMonitorHost } from '@/session/renderer/features/settings/components/resource-monitor-host'
import { CustomModelRouteRepairHost } from '@/components/settings/CustomModelRouteRepairHost'
import { reopenGlobalSearch } from '@/session/renderer/features/global-search/search-session'
import { useCallback, useState, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentProps, type Dispatch, type RefObject, type SetStateAction } from 'react'
import '@/styles/desktop-shell.css'
import '@/session/renderer/features/apps/app-conversation.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { useMobileShellDiagnostics } from '@/mobile/useMobileListDiagnostics'
import { PhoneTabBar as MobileTabBar } from '@/mobile/PhoneTabBar'
import { MeHost } from '../components/me/MeMenu'
import { installPhoneScreen, phoneChatUnder, returnToScreen, showChatOnPhone } from '@/session/renderer/app/screen-layout-actions'
import { UpdateBanner } from '../components/UpdateBanner'
import { WindowControls } from '../components/WindowControls'
import { MOBILE_TABS, SIDEBAR_TABS, type SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import { useTeamSession } from '@/features/team/context'
import { useTeamNavigation } from '@/features/team/navigation'
import { hasTeamAccountMarker } from '@/features/team/accountKind'
import { AgentWatchPage, AgentWatchRoot } from '@/mobile/agent-watch/AgentWatchPage'
import { PhoneDeviceRoot } from '@/mobile/phone-device/PhoneDeviceRoot'
import { useAppShowSession } from '@/mobile/agent-watch/useAppShowSession'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { MobileTabPager } from '@/mobile/MobileTabPager'
import { navigateMobile } from '@/mobile/navigateMobile'
import { PhoneLayer } from '@/mobile/PhoneLayer'
import { PhoneChatPage, type PhoneChatPageHandle } from '@/mobile/PhoneChatPage'
import { PhoneMeButton } from '@/mobile/PhoneMeButton'
import { PhonePartnersPage } from '@/mobile/partners/PhonePartnersPage'
import { useAppActive, useReportChatOnScreen } from '@/lib/onScreenChat'
import { useLinkNavigation } from '../hooks/useLinkNavigation'
import { ChatListPanel } from '../components/ChatListPanel'
import { ChatAreaPanel } from '../components/ChatAreaPanel'
import type { MemberProfileChatTarget } from '../components/MemberProfileCard'
import { ContactsPanel } from '../components/ContactsPanel'
import { SettingsPanel } from '../components/SettingsPanel'
import { isSheetOpen, NATIVE_BACK_EVENT, pressBack, useBackLayer } from '../components/ui/sheetStack'
import { EmdashSessionFrame } from '../components/sessionpage/EmdashSessionFrame'
import { useSessionpageAgentInstallNavigation } from '../components/sessionpage/sessionpageAgentInstallNavigation'
import { useOpenNewSessionOnDeviceHost } from '../components/sessionpage/openNewSessionOnDeviceHost'
import { MobileCreatePage } from '../components/MobileAgentCreatePage'
import type { ActiveSection } from '@gugu/core/shared/enums/settingsSectionModels'
import { AuthUser } from '../store/auth'
import { useActiveChatListedSource, useChatStore, useChatStoreReader } from '../store/chatContext'
import { ExtensionConsentSheet } from '../components/extensionBundle/ExtensionConsentSheet'
import { ExtensionForwardHost } from '../components/extensionBundle/ExtensionForwardHost'
import { ChatFileForwardHost } from '../components/chat/ChatFileForwardHost'
import { GroupAddMembersHost } from '../components/chat/GroupAddMembersSheet'
import { MessageForwardHost } from '../components/chat/MessageForwardHost'
import { useSessionpageReveal } from '../hooks/useSessionpageReveal'
import { useOwnedAgentConversationEntry } from '../hooks/useOwnedAgentConversationEntry'
import { OutboxHost } from '../hooks/useOutboxHost'
import { SentMessageBodyHost } from '../components/chat/SentMessageBodyHost'
import { NeedsYouHost } from '../components/needsYou/NeedsYouHost'
import { AgentFailureSlotHost } from '../components/AgentTurnFailureBar'
import { readSessionpageViewRequestBridge } from '../lib/sessionpageViewRequestBridge'
import { AgentShareHost } from '../components/AgentShareHost'
import { ContactsProvider } from '../store/contacts'
import { DevicesProvider } from '../store/devices'
import { ServerLoginApproveHost } from '../mobile/server-login/ServerLoginApproveHost'
import { PasswordDeviceHost } from '../components/password/PasswordDeviceHost'
import { PhoneMessageSearch } from '../mobile/chat/PhoneMessageSearch'
import { ShellIdentityHost } from '../components/ShellIdentityHost'
import { OwnedAgentResourcesHost } from '../components/appSlot/OwnedAgentResourcesHost'
import { ChatSlotHost } from '../components/ChatSlotHost'
import { AppConversationSurfaceHost } from '../components/appSlot/AppConversationSurfaceHost'
import { appConversationSurfaceShows } from '../lib/appConversationSurfaceBridge'
import { ChatListSlotHost } from '../components/ChatListSlotHost'
import { FeedbackHost } from '../components/FeedbackHost'
import { useBackgroundUsageSync } from '../components/usage/useBackgroundUsageSync'
import { useContactsReader, usePendingRequestCount } from '../store/contactsContext'
import { chatService } from '../lib/chat'
import { readAgentCreateDefaults, rememberAgentCreateProject } from '../lib/agentCreateDefaults'
import { rememberedChatProject } from '@gugu/core/shared/ui/agentCreateDefaultsModels'
import { createOptimisticDmChat, createOptimisticGroupChat } from '@gugu/core/shared/ui/chatModels'
import { UI_EVENTS } from '../lib/uiEvents'
import { platform } from '../platform'
import { SessionModalHost } from '../components/SessionModalHost'
import { useToast } from '../components/toastContext'
import { askChat, askChatFile } from '../session/renderer/features/chats/chat-tabs/chat-layouts'
import { openOwnedAgentResource } from '../lib/ownedAgentConversation'
import { filePillText } from '../components/markdown/filePills'
import { draftWithPills } from '@gugu/session-shared/markdown'
import { APP_COMPOSE_EVENT, APP_OPEN_IN_CHAT_EVENT, APP_OPEN_WITH_EVENT, type AppComposeDetail, type AppOpenInChatDetail, type AppOpenWithDetail } from '../session/shared/extensions/app-runtime-protocol'
import { chatSlotKey } from '../lib/shellSlots'
import { resourceChatIdOf } from '../session/shared/extensions/app-files-core'
import { getRendererAccessToken } from '../lib/sessionPublication'
import { CameraPermissionSheet } from '../components/CameraPermissionSheet'
import { useQrScan } from './mainLayout/useQrScan'
import { RemoteMachinesHost } from '../components/sessionpage/RemoteMachinesHost'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { IconButton } from '../components/ui/IconButton'
import { Settings } from '@/lib/icons'
import { parseExtensionTabKind } from '../session/shared/extensions/manifest'
import { chatShowingFile, followLink, openLink, openWithPlace } from '../lib/guguLinks'
import { useMobileShell, readMobileShell } from '../hooks/useMobileShell'
import { useMobileChatOpenNonce } from '../hooks/useMobileChatOpenNonce'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import type { SessionpageMessageHost } from '@shared/sessionpage-message-host'
import type { ComposerFocusReason } from '../lib/focusComposer'
import { useComposerFocusForUserEntry } from './mainLayout/useComposerFocusForUserEntry'
import { RETAINED_SURFACE_HIDDEN_STYLE } from '../lib/retainedSurface'
import { createShellTabStore, ShellTabContext, useShellTabOf, useShellTabStore } from '../lib/shellTab'
import { useStableHandler } from '../hooks/useStableHandler'
import { rendererLogger } from '../lib/log'
import { appState } from '../session/renderer/lib/stores/app-state'
import { setComposerVerb } from '../lib/composerVerbBridge'
import { pageModalOpen } from '../session/renderer/app/page-modal'
import { useEmbeddedSessionPage } from './mainLayout/useEmbeddedSessionPage'
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider'
import { useOpenSettingsSection } from './mainLayout/useOpenSettingsSection'

const openChatLog = rendererLogger('chat/open-dm')

const ignoreShellCommit = () => {}

interface MainLayoutProps {
  user: AuthUser
  effectsActive?: boolean
  onShellCommitted?: () => void
}

/** The chat page counts as hidden while the window is not in front: only this reads window activity, not the shell. */
function ActiveChatArea({ hidden, ...props }: ComponentProps<typeof ChatAreaPanel>) {
  const active = useAppActive()
  return <ChatAreaPanel {...props} hidden={hidden || !active} />
}

type TranslateShell = TFunction<'main'>
type ShellToast = ReturnType<typeof useToast>['toast']
type ReadChats = ReturnType<typeof useChatStoreReader>
type ShellChatStore = ReturnType<ReadChats>
type FocusComposer = ReturnType<typeof useComposerFocusForUserEntry>
type OpenOwnedAgent = ReturnType<typeof useOwnedAgentConversationEntry>
type OpenChatTarget = (chatId: string, purpose?: 'resource', beside?: boolean) => string
type BringUpAppChat = (chatId: string | null, ask: (chatId: string) => void, resource?: boolean) => boolean

type AppDraftActions = Pick<ShellChatStore, 'writeDraft' | 'setDraftAttachments' | 'setDraftQuote' | 'setDraftWhisper'> & {
  openOwnedAgent: OpenOwnedAgent
  focusComposerForUserEntry: FocusComposer
  readChats: ReadChats
}

// Open the App's destination with its draft and focus the composer.
function composeFromApp(
  event: Event,
  { openOwnedAgent, focusComposerForUserEntry, readChats, writeDraft, setDraftAttachments, setDraftQuote, setDraftWhisper }: AppDraftActions,
  bringUp: BringUpAppChat,
): void {
  const detail = (event as CustomEvent<AppComposeDetail>).detail
  if (!detail) return
  // #1925 Drawn beside an App's page right now: its composer there takes the draft, nothing else comes up.
  const besideApp = appConversationSurfaceShows(detail.chatId)
  const text = draftWithPills(detail.text, (detail.refs ?? []).map(filePillText).join('\n'))
  if (!besideApp && openOwnedAgent(detail.chatId, undefined, {
    text,
    files: detail.images?.map(image => new File([image.bytes], image.name, { type: image.type })), append: true,
  })) { setDraftQuote(detail.chatId, null); return }
  const placed = (chatId: string) => {
    if (detail.whisperTo) setDraftWhisper(chatId, detail.whisperTo)
    if (text) writeDraft(chatId, { at: 'end', text })
    if (detail.images?.length) {
      const images = detail.images.map((image) => ({
        id: crypto.randomUUID(),
        file: new File([image.bytes], image.name, { type: image.type }),
        kind: 'image' as const,
      }))
      setDraftAttachments(chatId, [...(readChats().draftAttachments[chatId] ?? []), ...images])
    }
  }
  if (besideApp) { placed(detail.chatId); return }
  if (bringUp(detail.chatId, placed)) focusComposerForUserEntry('quote-attached', detail.chatId)
}

// A card's Open action names a chat: it comes up, and its panel opens the App (ChatAreaPanel takes it).
function openAppInChat(
  event: Event,
  activeChatIdRef: RefObject<string | null>,
  ownerId: () => string,
  t: TranslateShell,
  toast: ShellToast,
  folderOf: (id: string) => string | null,
  bringUp: BringUpAppChat,
): void {
  const detail = (event as CustomEvent<AppOpenInChatDetail>).detail
  const named = detail?.chatId ?? activeChatIdRef.current
  if (!named || !detail) return
  const token = getRendererAccessToken()
  if (!token) { toast(t('groupFile.notInGroup'), 'error'); return }
  void resourceChatIdOf(token, named, ownerId())
    .then((chatId) => bringUp(chatShowingFile(named, chatId, folderOf), (id) =>
      askChat(id, { app: detail.extensionId, ...(detail.from && id === named ? { from: detail.from } : {}) }), true))
    .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), 'error'))
}

function bindShellAppEvents(actions: AppDraftActions & {
  activeChatIdRef: RefObject<string | null>
  openChatTarget: OpenChatTarget
  t: TranslateShell
  toast: ShellToast
  ownerId: () => string
}): () => void {
  const { activeChatIdRef, openChatTarget, readChats, t, toast, ownerId } = actions
  const bringUp: BringUpAppChat = (chatId, ask, resource = false) => {
    // The chat named is the one that comes up (a topic stays a topic: `chatShowingFile` already chose it).
    const chat = readChats().chats.find((candidate) => candidate.id === chatId)
    if (!chat) {
      toast(t('groupFile.notInGroup'), 'error')
      return false
    }
    try {
      openChatTarget(chat.id, resource ? 'resource' : undefined)
      ask(chat.id)
    } catch (error) { toast(messageForUser(error), 'error'); return false }
    window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId: chat.id } }))
    return true
  }
  const onCompose = (event: Event) => composeFromApp(event, actions, bringUp)
  // The chat whose folder a chat shows (a topic's source; a chat itself); null when it is not in the list.
  const folderOf = (id: string) => { const row = readChats().chats.find((candidate) => candidate.id === id); return row ? (row.kind === 'topic' ? row.source_chat_id ?? null : row.id) : null }
  // Use the asking view if it shows the file's folder; otherwise open the file's chat.
  const onOpenWith = (event: Event) => {
    const detail = (event as CustomEvent<AppOpenWithDetail>).detail
    if (!detail) return
    const { chatId: shownIn, from } = openWithPlace(detail, folderOf)
    bringUp(shownIn, (chatId) => askChat(chatId, { itemId: detail.itemId, opener: { ...detail, chatId }, ...(from ? { from } : {}) }), true)
  }
  const onOpenInChat = (event: Event) => openAppInChat(event, activeChatIdRef, ownerId, t, toast, folderOf, bringUp)
  const listeners = [
    [APP_COMPOSE_EVENT, onCompose], [APP_OPEN_WITH_EVENT, onOpenWith],
    [APP_OPEN_IN_CHAT_EVENT, onOpenInChat], [UI_EVENTS.openApp, onOpenInChat],
  ] as const
  for (const [type, listener] of listeners) window.addEventListener(type, listener)
  return () => listeners.forEach(([type, listener]) => window.removeEventListener(type, listener))
}

type SetState<State> = Dispatch<SetStateAction<State>>
type ActiveTabSetter = ReturnType<typeof useShellTabStore>['set']
type ReadContacts = ReturnType<typeof useContactsReader>
type PhoneApp = { kind: string; name: string }
type EnterChat = (chatId: string) => void
type ShowChatPage = (chatId: string, focus: ComposerFocusReason) => void
type OpenChatBlock = (
  chatId: string, focus?: ComposerFocusReason, peerId?: string, draft?: string, sourceChatId?: string,
  purpose?: 'resource', within?: boolean, beside?: boolean,
) => string | null
type OpenSettingsSection = ReturnType<typeof useOpenSettingsSection>
type SwitchToChat = ReturnType<typeof useSwitchToChat>
type OpenLinkSender = NonNullable<Parameters<typeof useLinkNavigation>[0]['openSender']>

function useShellLinkRoutes({
  user, readChats, readContacts, openChatTarget,
  setOpenedPhoneApp, setActiveTab, openSender, openSettings,
}: {
  user: Pick<AuthUser, 'id'>
  readChats: ReadChats
  readContacts: ReadContacts
  openChatTarget: OpenChatTarget
  setOpenedPhoneApp: SetState<PhoneApp | null>
  setActiveTab: ActiveTabSetter
  openSender: OpenLinkSender
  openSettings: OpenSettingsSection
}) {
  const [appDetail, setAppDetail] = useState<import('@gugu/core/shared/ui/guguLink').ExtensionAppDetailLink>()
  const clearAppDetail = useCallback(() => setAppDetail(undefined), [])
  useLinkNavigation({ ownerId: user.id, chats: () => readChats().chats, contacts: () => readContacts().contacts,
    readChat: async chatId => (await readChats().readChatRows([chatId]))[0],
    openSender,
    openAppDetail: target => {
      if (target.deviceId || target.variant) throw new Error(translateSessionMessage('extensions.appLinkOnPhone'))
      setAppDetail(target)
      openSettings('apps')
    },
    openFile: async (chatId, target, source, opener) => {
      if (!await openOwnedAgentResource(chatId)) openChatTarget(chatId, 'resource')
      await askChatFile(chatId, { itemId: target.itemId, opener, ...(target.at ? { at: target.at } : {}), ...(source.message ? { message: source.message } : {}), ...(source.restore ? { restore: source.restore } : {}) })
    },
    openApp: (chatId, extensionId, tab) => { openChatTarget(chatId, 'resource'); askChat(chatId, { app: extensionId, ...(tab ? { tab } : {}) }) },
    openOwnApp: (extensionId, tab) => {
      const page = peekInstalledApps(LISTED_HOST)?.allTabContributions.find((entry) => entry.kind === `${extensionId}.${tab}`)
      if (!page) throw new Error('App tab is unavailable')
      setOpenedPhoneApp({ kind: page.kind, name: page.extensionName })
    },
    openProject: (projectId) => { setOpenedPhoneApp(null); setActiveTab('tasks'); appState.navigation.navigate('project', { projectId }) },
    openChat: (chatId, beside) => openChatTarget(chatId, undefined, beside),
  })
  return { appDetail, clearAppDetail }
}

function useShellNotificationsAndGroupCreation({
  mobile, openChatBlock, setActiveChatId, enterChat, focusComposerForUserEntry,
  readChats, t,
}: {
  mobile: boolean
  openChatBlock: OpenChatBlock
  setActiveChatId: ShellChatStore['setActiveChatId']
  enterChat: EnterChat
  focusComposerForUserEntry: FocusComposer
  readChats: ReadChats
  t: TranslateShell
}) {
  const openNotification = useCallback((chatId: unknown) => {
    if (typeof chatId !== 'string' || chatId.length === 0) return
    if (openChatBlock(chatId, 'notification-open')) return

    setActiveChatId(chatId)
    enterChat(chatId)
    focusComposerForUserEntry('notification-open')
  }, [enterChat, focusComposerForUserEntry, openChatBlock, setActiveChatId])
  const openNotificationRef = useRef(openNotification)
  openNotificationRef.current = openNotification
  useEffect(() => {
    const handler = (event: Event) => openNotification((event as CustomEvent<{ chatId?: unknown }>).detail?.chatId)
    window.addEventListener(UI_EVENTS.notificationClicked, handler)
    return () => window.removeEventListener(UI_EVENTS.notificationClicked, handler)
  }, [openNotification])
  // Keep the first native listener alive: the plugin delivers the retained cold-start tap only once.
  useEffect(() => platform.subscribeNotificationClicks?.(({ chatId }) => openNotificationRef.current(chatId)), [])


  // On phones the visible group handles the creation event in its own sheet.
  useEffect(() => {
    if (mobile) return
    const onCreateInGroup = (event: Event) => {
      const { chatId } = (event as CustomEvent<{ chatId?: unknown }>).detail ?? {}
      if (typeof chatId !== 'string' || chatId.length === 0) return
      const name = readChats().chats.find((chat) => chat.id === chatId)?.name || t('group.settings.groupFallback', { ns: 'messaging' })
      setComposerVerb(chatId, 'task', undefined, { name, joinable: true, inGroup: true })
      openChatBlock(chatId)
    }
    window.addEventListener(UI_EVENTS.createAgentInGroup, onCreateInGroup)
    return () => window.removeEventListener(UI_EVENTS.createAgentInGroup, onCreateInGroup)
  }, [mobile, openChatBlock, readChats, t])
}

function useSwitchToChat({
  readChats, openOwnedAgent, openChatBlock, showChatPage, writeDraft, refreshChats, user, t, toast, upsertChat,
}: Pick<ShellChatStore, 'writeDraft' | 'refreshChats' | 'upsertChat'> & {
  readChats: ReadChats
  openOwnedAgent: OpenOwnedAgent
  openChatBlock: OpenChatBlock
  showChatPage: ShowChatPage
  user: Pick<AuthUser, 'id'>
  t: TranslateShell
  toast: ShellToast
}) {
  const switchingRef = useRef(false)
  return async (target: ContactUser, draft?: string, sourceChatId?: string, within = false, beside = false) => {
    const existing = readChats().chats.find((chat) => chat.kind === 'dm' && chat.peer_user_id === target.id)
    // A group participant already owns its session; no DM record or network creation is needed to open it.
    if (!existing && sourceChatId && openOwnedAgent(undefined, target.id, draft, sourceChatId)) return
    const showChat = (chatId: string) => {
      if (draft) writeDraft(chatId, draft)
      if (!openChatBlock(chatId, 'profile-chat', target.id, draft, sourceChatId, undefined, within, beside)) {
        showChatPage(chatId, 'profile-chat')
      }
      void refreshChats()
    }
    if (existing) return showChat(existing.id)

    // @@@no-unowned-agent-dm — Shared group entry can open these agents; a private DM cannot (#509).
    if (target.type === 'agent' && target.owner_user_id != null && target.owner_user_id !== user.id) {
      console.warn('[chat] DM with an agent you do not own is not allowed; use the shared group', target.id)
      toast(t('shell.toast.unownedAgentDm'), 'error')
      return
    }

    if (switchingRef.current) return
    switchingRef.current = true
    try {
      const chatId = await chatService.getOrCreateDM(user.id, target.id)
      upsertChat(createOptimisticDmChat(chatId, target.id))
      showChat(chatId)
    } catch (err) {
      // 点了「发消息」却开不了会话(断网、库拒绝…):❌ 留一个没人接的 rejection 让按钮看着像坏了(#6832)。
      openChatLog.error({ targetId: target.id, error: String(err) }, 'getOrCreateDM failed')
      toast(t('shell.toast.openChatFailed'), 'error', messageForUser(err))
    } finally {
      switchingRef.current = false
    }
  }
}

function useShellContactChatHandlers({
  readContacts, handleSwitchToChat, openChatBlock, showChatPage, upsertChat, refreshChats, t,
}: Pick<ShellChatStore, 'upsertChat' | 'refreshChats'> & {
  readContacts: ReadContacts
  handleSwitchToChat: SwitchToChat
  openChatBlock: OpenChatBlock
  showChatPage: ShowChatPage
  t: TranslateShell
}) {
  const handleOpenProfileChat = (target: MemberProfileChatTarget) => {
    if (target.session) return void followLink({ kind: 'session', sessionId: target.session.sessionId })
    const contact = readContacts().contacts.find((item) => item.id === target.id)
    return handleSwitchToChat({
      id: target.id,
      display_name: target.displayName,
      avatar: target.avatar,
      email: target.email,
      bio: target.bio,
      type: target.type,
      alias: contact?.alias ?? null,
    }, undefined, undefined, true)
  }

  // 手机上从群成员里建好 agent:回到那个群。
  const handleReturnToGroup = (chatId: string) => {
    if (!openChatBlock(chatId, 'group-chat')) showChatPage(chatId, 'group-chat')
  }

  const contactsSwitchToChat = useStableHandler(handleSwitchToChat)
  const handleOpenGroupChat = (group: ContactGroupChat) => {
    upsertChat(createOptimisticGroupChat(group.id, group.name))
    handleReturnToGroup(group.id)
    void refreshChats()
  }
  const contactsOpenGroupChat = useStableHandler(handleOpenGroupChat)

  const slotOpenProfileChat = useStableHandler(handleOpenProfileChat)
  const handleOpenSessionpageAgentFile = useCallback(async (
    agentUserId: string,
    path: string,
  ): Promise<void> => {
    const api = (window as unknown as {
      electronAPI?: { invoke?: (channel: string, ...args: unknown[]) => Promise<unknown> }
    }).electronAPI
    if (!api?.invoke) throw new Error(t('shell.errors.taskBridgeUnavailable'))
    if (!(await openLink({ kind: 'session', agentId: agentUserId }))) throw new Error(t('shell.errors.taskBridgeUnavailable'))
    await api.invoke('sessionpage:open-agent-file', agentUserId, path)
  }, [t])
  return { handleOpenProfileChat, handleReturnToGroup, contactsSwitchToChat, handleOpenGroupChat, contactsOpenGroupChat, slotOpenProfileChat, handleOpenSessionpageAgentFile }
}

type ShellTabs = ReturnType<typeof useShellTabStore>

function enterShellChat(
  chatId: string, mobile: boolean, setActiveTab: ActiveTabSetter, shellTab: ShellTabs,
  activeChatIdRef: RefObject<string | null>,
): void {
  if (!mobile) return setActiveTab('chats')
  const onPage = activeChatIdRef.current
  const from = shellTab.root()
  setActiveTab(from)
  shellTab.openChat(from, phoneChatUnder(onPage, chatId))
}

function openShellChatBlock(
  { openOwnedAgent, chatsAreBlocks, t, setSettingsModalOpen, setActiveTab, focusComposerForUserEntry }: {
    openOwnedAgent: OpenOwnedAgent
    chatsAreBlocks: boolean
    t: TranslateShell
    setSettingsModalOpen: SetState<boolean>
    setActiveTab: ActiveTabSetter
    focusComposerForUserEntry: FocusComposer
  },
  chatId: string, focus?: ComposerFocusReason, peerId?: string, draft?: string, sourceChatId?: string,
  purpose?: 'resource', within = false, beside = false,
): string | null {
  if (openOwnedAgent(chatId, peerId, draft, sourceChatId, purpose, undefined, undefined, beside ? 'beside' : undefined)) return 'tasks'
  if (!chatsAreBlocks) return null
  const sessionPage = readSessionpageViewRequestBridge()
  if (!sessionPage) throw new Error(t('shell.errors.taskBridgeUnavailable'))
  setSettingsModalOpen(false)
  setActiveTab('tasks')
  if (sourceChatId) {
    if (!sessionPage.openGroupChat) throw new Error(t('shell.errors.taskBridgeUnavailable'))
    sessionPage.openGroupChat(sourceChatId, chatId)
  } else if (purpose) sessionPage.openChat(chatId, false, purpose)
  // `within`: opened from inside a conversation on the screen (its profile card, a sender's name): that screen's entry keeps it.
  else if (within) sessionPage.openChat(chatId, false, undefined, true)
  else sessionPage.openChat(chatId, beside)
  if (focus) focusComposerForUserEntry(focus, chatId)
  return chatSlotKey(chatId)
}

function openShellChatTarget(
  { setOpenedPhoneApp, openChatBlock, enterChat, setActiveChatId }: {
    setOpenedPhoneApp: SetState<PhoneApp | null>
    openChatBlock: OpenChatBlock
    enterChat: EnterChat
    setActiveChatId: ShellChatStore['setActiveChatId']
  },
  chatId: string, purpose?: 'resource', beside = false,
): string {
  setOpenedPhoneApp(null)
  // A topic is a main conversation like any other (#62): it opens as itself, never beside its source.
  const viewportKey = openChatBlock(chatId, undefined, undefined, undefined, undefined, purpose, false, beside)
  if (!viewportKey) {
    enterChat(chatId)
    setActiveChatId(chatId)
  }
  return viewportKey ?? 'chats'
}

function leaveShellPhoneChat(shellTab: ShellTabs, setActiveChatId: ShellChatStore['setActiveChatId']): void {
  const under = shellTab.popChat()
  if (under && 'chatId' in under) return setActiveChatId(under.chatId)
  shellTab.setChatFrom(null)
  if (under) reopenGlobalSearch()
}

function openAgentDraftFromContacts({
  mobile, shellTab, setActiveTab, setWatchParentTab, setWatchCreateFromCurrentRoute, setWatchCreateRequest,
}: {
  mobile: boolean
  shellTab: ShellTabs
  setActiveTab: ActiveTabSetter
  setWatchParentTab: SetState<SidebarTab | null>
  setWatchCreateFromCurrentRoute: SetState<boolean>
  setWatchCreateRequest: SetState<number>
}): void {
  if (mobile) {
    const from = shellTab.under()
    if (from !== 'tasks') setWatchParentTab(from)
    setWatchCreateFromCurrentRoute(from === 'tasks')
  }
  setActiveTab('tasks')
  if (mobile) setWatchCreateRequest((n) => n + 1)
  else appState.navigation.navigate('new-session')
}

function selectShellTab(tab: SidebarTab, {
  setSettingsSection, mobile, settingsLinkedRef, setSettingsPane, setActiveTab, setSettingsModalOpen,
  shellTab, activeChatId, focusComposerForUserEntry,
}: {
  setSettingsSection: SetState<ActiveSection>
  mobile: boolean
  settingsLinkedRef: RefObject<boolean>
  setSettingsPane: SetState<'nav' | 'detail'>
  setActiveTab: ActiveTabSetter
  setSettingsModalOpen: SetState<boolean>
  shellTab: ShellTabs
  activeChatId: string | null
  focusComposerForUserEntry: FocusComposer
}): void {
  if (tab === 'settings') {
    setSettingsSection('account')
    // 手机上「我的」整屏推进来(owner 10-26,页头左上角自己的头像);桌面仍走设置弹窗
    if (!mobile) return setSettingsModalOpen(true)
    settingsLinkedRef.current = false
    return navigateMobile(() => {
      setSettingsPane('nav')
      setActiveTab('settings')
    }, 'push')
  }
  setSettingsModalOpen(false)
  setActiveTab(tab)
  if (MOBILE_TABS.includes(tab)) shellTab.setChatFrom(null)
  if (tab === 'chats' && activeChatId) focusComposerForUserEntry('tab-return')
}

function installShellSessionpageMessages(
  sessionHostAvailable: boolean, sendMessageToChat: ShellChatStore['sendMessageToChat'],
): (() => void) | undefined {
  if (!sessionHostAvailable) return
  const w = window as typeof window & { __GUGU_SESSIONPAGE_MESSAGES__?: SessionpageMessageHost }
  const host: SessionpageMessageHost = {
    // Through the outbox like any message: durable, retried, idempotent on its id.
    async sendCardToChat(chatId, content) { await sendMessageToChat(chatId, content, { contentType: 'card' }) },
    rememberedSessionProject: async (chatId, localDeviceId) => rememberedChatProject(await readAgentCreateDefaults(), chatId, localDeviceId),
    rememberSessionProject: async (chatId, deviceId, projectId) => { await rememberAgentCreateProject(deviceId, projectId, chatId) },
  }
  w.__GUGU_SESSIONPAGE_MESSAGES__ = host
  return () => {
    if (w.__GUGU_SESSIONPAGE_MESSAGES__ === host) delete w.__GUGU_SESSIONPAGE_MESSAGES__
  }
}

function installShellNativeBack(
  mobile: boolean, phoneChatShown: boolean, phoneLayerOpen: boolean,
  exitPhoneLayer: () => void, backFromPhoneChat: () => void,
): (() => void) | undefined {
  if (!mobile) return
  const handleNativeBack = () => {
    // An open sheet owns Back. Otherwise, dismiss the pushed page before navigating its underlying chat.
    if (isSheetOpen() || (!phoneLayerOpen && !phoneChatShown)) return
    const nativeWindow = window as Window & { __guguNativeBackHandled?: boolean }
    nativeWindow.__guguNativeBackHandled = true
    if (phoneLayerOpen) exitPhoneLayer()
    else backFromPhoneChat()
  }
  window.addEventListener(NATIVE_BACK_EVENT, handleNativeBack)
  return () => window.removeEventListener(NATIVE_BACK_EVENT, handleNativeBack)
}

function shellScreenTab(activeTab: SidebarTab, mobile: boolean, pageUnderContacts: RefObject<SidebarTab>) {
  if (activeTab !== 'contacts') pageUnderContacts.current = activeTab
  const contactsModal = !mobile && activeTab === 'contacts'
  const screenTab = contactsModal ? pageUnderContacts.current : activeTab
  return { contactsModal, screenTab }
}

function shownShellChat(
  activeTab: SidebarTab, showCreateSurface: boolean, mobile: boolean, phoneChatShown: boolean, activeChatId: string | null,
): string | null {
  return activeTab === 'chats' && !showCreateSurface && (!mobile || phoneChatShown) ? activeChatId : null
}

type ShellView = ReturnType<typeof useShellView>

function renderPagerChatList({
  chatsAreBlocks, mobile, activeTab, showCreateSurface, chatListHidden, user,
  selectTab, setSessionCreateOpen, shellTab, focusComposerForUserEntry, handleScan, openAgentCreateDraftFromContacts,
  composerSlotRef, t,
}: ShellView) {
  if (chatsAreBlocks) return false
  return <div key="chat" className="gg-shell-chat-list" data-mobile={mobile || undefined} data-active={activeTab === 'chats' || mobile || undefined}
    style={activeTab === 'chats' || mobile ? undefined : RETAINED_SURFACE_HIDDEN_STYLE}>
      {/* The full-screen creation page hides the retained list and uses the frame's composer slot. */}
      <div data-testid={AUTOMATION_TEST_IDS.chatListPane} className="relative flex min-h-0 w-full min-w-0 flex-1" style={mobile && showCreateSurface ? { display: 'none' } : undefined}>
        <ChatListPanel
          mobile={mobile}
          hidden={chatListHidden}
          headerLeading={mobile ? <PhoneMeButton user={user} onOpen={() => selectTab('settings')} /> : undefined}
          onChatSelected={(focusTarget = 'composer') => navigateMobile(() => {
            setSessionCreateOpen(false)
            shellTab.setChatFrom('chats')
            if (focusTarget === 'composer') focusComposerForUserEntry('chat-entry')
          }, 'push')}
          onScan={handleScan}
          onOpenSessionCreate={mobile ? openAgentCreateDraftFromContacts : undefined}
        />
      </div>
      {mobile && showCreateSurface && (
        <MobileCreatePage
          slotRef={composerSlotRef}
          onBack={() => setSessionCreateOpen(false)}
          backLabel={t('shell.back')}
          title={t('shell.newTask')}
          testId="mobile-session-create-page"
        />
      )}
    </div>
}

function renderPagerPages(view: ShellView) {
  const {
    mobile, activeTab, user, phoneChatShown, phoneRootTab, watchParentTab,
    externalContactId, scanSeed, selectTab, setPartnersPushed, handleSwitchToChat, handleOpenGroupChat,
    settingsSection, settingsPane, setSettingsPane,
  } = view
  return {
    // Keep pager pages mounted so changing tabs preserves drafts and scroll position (#6158).
    chats: renderPagerChatList(view),
    // 联系人面与聊天面同法常驻(lib/retainedSurface.ts):手机壳里它是分页器的一页。桌面上是弹窗(@@@page-modal,见下)。
    contacts: mobile && (
      <div key="contacts" style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          <PhonePartnersPage
            user={user}
            active={activeTab === 'contacts' || (phoneChatShown && phoneRootTab === 'contacts') || (activeTab === 'tasks' && watchParentTab === 'contacts')}
            externalContactId={externalContactId}
            scanSeed={scanSeed}
            onOpenMe={() => selectTab('settings')}
            onPushedChange={setPartnersPushed}
            onSwitchToChat={handleSwitchToChat}
            onOpenGroupChat={handleOpenGroupChat}
          />
        </div>
      </div>
    ),
    // 桌面上 'settings' 落不到这里(下面那个 effect 改开设置弹窗);手机上「我的」是推进来的一层(见下)。
    settings: !mobile && activeTab === 'settings' && (
      <div key="settings" style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex' }}>
          <SettingsPanel
            key={settingsSection}
            inline
            initialSection={settingsSection}
            pane={settingsPane}
            onPaneChange={setSettingsPane}
          />
        </div>
      </div>
    ),
  }
}

function renderShellChatPage({
  chatsAreBlocks, phoneChatPage, mobile, phoneChatShown, showCreateSurface, phoneLayerOpen,
  screenTab, shellTab, activeChatId, leavePhoneChat, shownChatId, chatOpenNonce,
  handleOpenProfileChat, sessionHostAvailable, handleOpenSessionpageAgentFile,
}: ShellView) {
  if (chatsAreBlocks) return false
  return <PhoneChatPage ref={phoneChatPage} mobile={mobile}
    shown={phoneChatShown && !showCreateSurface}
    covered={phoneLayerOpen}
    desktopShown={screenTab === 'chats'}
    enabled={mobile && !phoneLayerOpen && !showCreateSurface && !shellTab.peekChat()}
    place={activeChatId} onBack={leavePhoneChat}>
    <div className="flex min-h-0 min-w-0 flex-[1_1_auto]" style={showCreateSurface ? RETAINED_SURFACE_HIDDEN_STYLE : undefined}>
      <ActiveChatArea imPage chatId={activeChatId} navigationTarget
        hidden={showCreateSurface || shownChatId !== activeChatId} mobile={mobile} openNonce={chatOpenNonce}
        onBack={mobile ? pressBack : undefined} onOpenUserChat={handleOpenProfileChat}
        onOpenSessionpageAgentFile={!mobile && sessionHostAvailable ? handleOpenSessionpageAgentFile : undefined} />
    </div>
  </PhoneChatPage>
}

function renderPhoneShellLayers({
  mobile, activeTab, exitPhoneSessions, watchCreateRequest, watchCreateFromCurrentRoute, watchOpenRequest,
  handleReturnToGroup, appDetail, clearAppDetail, addCustomModel, setAddCustomModel, settingsSection,
  setSettingsSection, settingsPane, settingsLinkedRef, exitPhoneLayer, setSettingsPane,
}: ShellView) {
  if (!mobile) return false
  return <>
    {/* 看管 agent(项目 → 会话 → 时间线),❌ 不是桌面那张会话页 IDE 面(那个 <720px 真不适配,它的槽在上面照旧 display:none)。 */}
    <PhoneLayer open={activeTab === 'tasks'} testId="mobile-sessions-layer">
      <div className="gg-aw-tab-slot">
        <AgentWatchPage
          active={activeTab === 'tasks'}
          onExit={exitPhoneSessions}
          createRequest={watchCreateRequest}
          createFromCurrentRoute={watchCreateFromCurrentRoute}
          openRequest={watchOpenRequest}
          onOpenGroupChat={handleReturnToGroup}
        />
      </div>
    </PhoneLayer>
    {/* 「我的」:页头左上角自己的头像点进来;nav 层左上返回回列表首页,detail 再推一层。 */}
    <PhoneLayer open={activeTab === 'settings'} testId="mobile-settings-layer">
      <SettingsPanel
        mobile
        appDetail={appDetail}
        onHandledAppDetail={clearAppDetail}
        addCustomModel={addCustomModel}
        onCustomModelDialogClose={() => setAddCustomModel(false)}
        inline
        section={settingsSection}
        onSectionChange={setSettingsSection}
        pane={settingsPane}
        onPaneChange={(next) => {
          if (next === 'nav' && settingsLinkedRef.current) { settingsLinkedRef.current = false; return exitPhoneLayer() }
          navigateMobile(() => setSettingsPane(next), next === 'nav' ? 'pop' : 'push')
        }}
        onClose={exitPhoneLayer}
      />
    </PhoneLayer>
  </>
}

function renderShellBody(view: ShellView) {
  const {
    mobile, sessionHostAvailable, sessionSlotRef, screenTab, tabs, pagerTab,
    phoneLayerOpen, phoneChatShown, tabBarVisible, selectTab, tabBarRef, emdashFrameHomeRef,
    effectsActive, user, openScanRoute, pendingRequestCount,
  } = view
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        margin: 0,
        borderRadius: 'var(--radius-page)',
        overflow: 'hidden',
        position: 'relative',
        display: 'flex',
        flexDirection: mobile ? 'column' : 'row',
        boxShadow: 'none',
        background: mobile ? 'transparent' : 'var(--shell-bg)',
      }}
    >
      {/* Fixed frame and both slots stay mounted; measuring the visible slot moves the frame (#2549). */}
      {sessionHostAvailable && (
        <div ref={sessionSlotRef} style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: !mobile && screenTab === 'tasks' ? 'flex' : 'none' }} />
      )}

      <MobileTabPager
        mobile={mobile}
        tabs={tabs}
        activeTab={pagerTab}
        covered={phoneLayerOpen || phoneChatShown}
        swipeable={tabBarVisible}
        onSettle={selectTab}
        tabBarRef={tabBarRef}
        pages={renderPagerPages(view)}
      />

      {/* Keep the same chat tree above its origin list, including after a resize. */}
      {renderShellChatPage(view)}

      {/* Phone layers stay mounted and keep their draft, scroll, and navigation state. */}
      {renderPhoneShellLayers(view)}

      {/* Hide the frame until the slot is measured without reparenting it or losing its layout. */}
      {sessionHostAvailable && (
        <div
          ref={emdashFrameHomeRef}
          style={{ position: 'fixed', top: 0, left: 0, width: 0, height: 0, overflow: 'hidden', contentVisibility: 'hidden', transform: 'scale(0)', zIndex: 5 }}
        >
          <EmdashSessionFrame />
        </div>
      )}

      <SentMessageBodyHost />{effectsActive && <OutboxHost accountId={user.id} />}{mobile && <AgentWatchRoot />}
      <ServerLoginApproveHost active={effectsActive} onScanRoute={openScanRoute} />
      {effectsActive && <PasswordDeviceHost />}
      {mobile && platform.kind === 'capacitor' && <PhoneDeviceRoot />}

      {tabBarVisible && (
        <MobileTabBar
          activeTab={pagerTab}
          onTabChange={selectTab}
          pendingContactsCount={pendingRequestCount}
          barRef={tabBarRef}
          tabs={tabs}
        />
      )}

    </div>
  )
}

function renderDirectChatPicker({
  chooseDmContact, setChooseDmContact, contactsSwitchToChat, t,
}: ShellView) {
  if (!chooseDmContact) return false
  const close = () => setChooseDmContact(false)
  const title = commandLabel('chat.newDirect')
  return <Sheet {...MEMBER_PICKER_SHEET} onClose={close} ariaLabel={title}>
    <MemberPicker title={title} onClose={close} confirmLabel={() => t('contacts:common.sendMessage')} onPick={async person => {
      close()
      await contactsSwitchToChat(person)
    }} />
  </Sheet>
}

function renderContactsDialog({
  contactsModal, selectTab, pageUnderContacts, t, externalContactId, scanSeed,
  contactsSwitchToChat, contactsOpenGroupChat, openAgentCreateDraftFromContacts,
}: ShellView) {
  if (!contactsModal) return false
  const close = () => selectTab(pageUnderContacts.current)
  return <Sheet onClose={close} {...PAGE_MODAL_FRAME} testId="contacts-modal" ariaLabel={t('shell.contacts')}>
    {/* The ✕ takes the modal's top-right corner (--pane-corner-reserve): headers at the edge and the drawer's close leave
        it that room (tokens.css, ContactsPageFrame). */}
    <div data-contacts-modal="" className="relative flex min-h-0 flex-1 flex-col [--pane-corner-reserve:calc(var(--control-h-lg)+var(--spacing-lg)+4px-var(--pane-pad-x))]">
      <ContactsPanel externalContactId={externalContactId} mobile={false} scanSeed={scanSeed} onSwitchToChat={contactsSwitchToChat} onOpenGroupChat={contactsOpenGroupChat} onOpenAgentCreateDraft={openAgentCreateDraftFromContacts} />
      <ModalClose floating onClose={close} />
    </div>
  </Sheet>
}

function renderPhoneAppSheet({
  openedPhoneApp, setOpenedPhoneApp,
}: ShellView) {
  if (!openedPhoneApp) return null
  const close = () => setOpenedPhoneApp(null)
  return (
    <Sheet fullScreenMobile onClose={close} testId="app-link-page" ariaLabel={openedPhoneApp.name}>
      <PaneHeader
        mobile
        divider
        title={openedPhoneApp.name}
        leading={<RightPanelBackButton onBack={close} />}
        actions={(
          <IconButton
            size="lg"
            data-testid="app-link-page-settings"
            aria-label={translateSessionMessage('extensions.appSettings')}
            onClick={() => {
              close()
              void followLink({ kind: 'app-detail', extensionId: parseExtensionTabKind(openedPhoneApp.kind)!.extensionId })
            }}
          >
            <Settings />
          </IconButton>
        )}
      />
      <SessionAppFrame kind={openedPhoneApp.kind} />
    </Sheet>
  )
}

function renderShellWindowControls({
  activeTab, activeChatId, sessionHostAvailable, selectTab, openChatBlock, setActiveChatId,
  openAgentCreateDraftFromContacts, openSettingsSection,
}: ShellView) {
  return (
    <WindowControls activeTab={activeTab} activeChatId={activeChatId} sessionHostAvailable={sessionHostAvailable} onSelectTab={selectTab} onOpenChat={(chatId) => { if (!chatId || !openChatBlock(chatId)) setActiveChatId(chatId) }} onNewAgent={openAgentCreateDraftFromContacts} onOpenSettings={openSettingsSection} />
  )
}

function shellViewportGeometry(mobile: boolean): Pick<NonNullable<ComponentProps<typeof PhoneViewportShell>['style']>, 'height' | 'position' | 'left' | 'background' | 'paddingTop'> {
  return {
    height: mobile ? undefined : '100vh',
    position: mobile ? 'fixed' : undefined,
    left: mobile ? 0 : undefined,
    background: mobile ? 'var(--ta-panel-bg)' : 'var(--shell-bg)',
    paddingTop: mobile ? 'env(safe-area-inset-top)' : undefined,
  }
}

function renderMainShell(view: ShellView) {
  const {
    mobile, shellRootRef, effectsActive, selectTab, pendingRequestCount, settingsModalOpen,
    settingsSection, setSettingsSection, addCustomModel, setAddCustomModel, setSettingsModalOpen, cameraPermissionSheetOpen,
    setCameraPermissionSheetOpen, sessionHostAvailable, openSettingsSection, screenTab, user, slotOpenProfileChat,
    handleOpenSessionpageAgentFile,
  } = view
  const { height, position, left, background, paddingTop } = shellViewportGeometry(mobile)
  return (
    <PhoneViewportShell mobile={mobile}
      ref={shellRootRef}
      data-phone-shell={mobile ? '' : undefined}
      data-gugu-shell-phase={effectsActive ? 'active' : 'committed-inert'}
      data-desktop-shell={mobile ? undefined : ''}
      // 手机全线一个中性纯色底,壳上挂 data-ta-scope 让 --ta-* 处处可用。
      data-ta-scope={mobile ? '' : undefined}
      style={{
        display: 'flex',
        width: '100vw',
        height,
        position,
        left,
        overflow: 'hidden',
        background,
        // @@@mobile-safe-area-top (#1227) — Android 15+ (targetSdk 36) 强制 edge-to-edge：WebView
        //   绘到状态栏下，顶栏会被遮。整个移动 shell 顶部留状态栏安全区（box-sizing:border-box
        //   全局，100dvh 内收不溢出；env=0 在无刘海/桌面安全回退）。即 paddingTop:env(safe-area-inset-top)。
        paddingTop,
      }}
    >
      {mobile && <UpdateBanner />}
      {!mobile && (
        // 界面减法: no far-left rail; its places are in my menu, at the foot of the session page's sidebar.
        <MeHost onTabChange={selectTab} pendingContactsCount={pendingRequestCount} />
      )}

      {renderShellBody(view)}

      <ResourceMonitorHost />
      <CustomModelRouteRepairHost />
      {renderDirectChatPicker(view)}
      {renderContactsDialog(view)}
      {settingsModalOpen && <SettingsPanel mobile={mobile} section={settingsSection} onSectionChange={setSettingsSection}
        addCustomModel={addCustomModel} onCustomModelDialogClose={() => setAddCustomModel(false)}
        onClose={() => { setAddCustomModel(false); setSettingsModalOpen(false) }} />}
      {cameraPermissionSheetOpen && <CameraPermissionSheet onClose={() => setCameraPermissionSheetOpen(false)} />}
      <RemoteMachinesHost enabled={sessionHostAvailable} openSettingsSection={openSettingsSection} />

      <AgentShareHost />
      {renderPhoneAppSheet(view)}
      <ExtensionForwardHost />
      <ChatFileForwardHost />
      <GroupAddMembersHost />
      <MessageForwardHost />
      {/* 摩擦单 F6: an install is consented to here, over whatever view is on screen. */}
      <ExtensionConsentSheet />
      <NeedsYouHost />
      <AgentFailureSlotHost />

      {/* @@@822 frameless 自绘窗口控制(Windows/Linux 右上角 min/max/close);Mac/web 自渲染为 null。
          ⚠️ **必须挂在整棵壳的最后** —— Electron 把 Blink 收集到的 drag / no-drag 矩形按 **DOM 序**
          依次 union / subtract 成一块 SkRegion,后来者覆盖先来者。顶栏那条通栏 drag 带
          (`[-webkit-app-region:drag]`,会话页 inset-x-0 top-0 h-10)横跨到窗口右缘、盖住这三颗钮:
          控制条排在它**前面**时,它的 no-drag 会被后面那条 drag 重新并回去 ⇒ 三颗钮所在的点
          WM_NCHITTEST 回 HTCAPTION,系统当标题栏吃掉点击,按钮**完全按不动**。
          实测(chole/Windows 11,真鼠标点击 + WM_NCHITTEST):挂最前 ht=2、点最小化窗口不动;
          挂最后 ht=1、点最小化窗口收起。❌ 别把它移回上面去。 */}
      {renderShellWindowControls(view)}
      {/* 把登录的人(及已下线的个人助理)发布给会话页(lib/shellIdentity.ts)。 */}
      <FeedbackHost />
      {!mobile && sessionHostAvailable && (
        <ShellIdentityHost />
      )}
      {/* gugu-dev#181 项目块、对话块里的对话:会话页留格子(lib/shellSlots.ts 的 chat:<id>),这里画进去。 */}
      {(mobile || sessionHostAvailable) && <OwnedAgentResourcesHost ownerId={user.id} mobile={mobile} />}
      {!mobile && sessionHostAvailable && (
        <ChatSlotHost
          onOpenUserChat={slotOpenProfileChat}
          onOpenSessionpageAgentFile={handleOpenSessionpageAgentFile}
        />
      )}
      {/* #1925 An App's main page beside its bound conversation: the session page leaves the column, the native conversation is drawn here. */}
      {!mobile && sessionHostAvailable && (
        <AppConversationSurfaceHost visible={screenTab === 'tasks'} onOpenUserChat={slotOpenProfileChat} onOpenSessionpageAgentFile={handleOpenSessionpageAgentFile} />
      )}
      {!sessionHostAvailable && <SessionModalHost />}

    </PhoneViewportShell>
  )
}

function useShellCommands(
  sessionHostAvailable: boolean, mobile: boolean, selectTab: (tab: SidebarTab) => void,
  setChooseDmContact: SetState<boolean>,
): void {
  // The Messages command opens the workspace when present; otherwise it opens chats.
  useCommandProvider({
    scopeId: 'app',
    surface: 'shell',
    getCommands: () => [
      { id: 'app.goMessages', execute: () => {
        selectTab(sessionHostAvailable && !mobile ? 'tasks' : 'chats')
        if (sessionHostAvailable && !mobile && pageModalOpen.get()) returnToScreen()
      } },
      { id: 'chat.newDirect', execute: () => setChooseDmContact(true) },
      { id: 'app.goContacts', execute: () => { selectTab('contacts') } },
    ],
  })
}

function useRememberedAssistantTab(activeTab: SidebarTab, setActiveTab: ActiveTabSetter): void {
  useEffect(() => { if (activeTab === 'assistant') setActiveTab('chats') }, [setActiveTab, activeTab])
}

function useShellFollowedChat(activeChatId: string | null, mobile: boolean, shellTab: ShellTabs): void {
  // A store-only chat change can enter the phone surface; the initial selection leaves it closed.
  const shellFollowedChatIdRef = useRef(activeChatId)
  useEffect(() => {
    const previous = shellFollowedChatIdRef.current
    shellFollowedChatIdRef.current = activeChatId
    if (!activeChatId || previous === activeChatId || document.documentElement.dataset.mobileDirection || !mobile) return
    shellTab.setChatFrom(shellTab.root())
  }, [activeChatId, mobile, shellTab])
}

function useSessionCreateSurface(
  sessionHostAvailable: boolean, mobile: boolean, activeTab: SidebarTab, setActiveTab: ActiveTabSetter,
  setSettingsModalOpen: SetState<boolean>, sessionCreateOpen: boolean, setSessionCreateOpen: SetState<boolean>,
) {
  useSessionpageAgentInstallNavigation(sessionHostAvailable, sessionCreateOpen, setSessionCreateOpen, setActiveTab)
  useOpenNewSessionOnDeviceHost(sessionHostAvailable && !mobile, setSettingsModalOpen, setActiveTab)
  // @@@create-entry-is-not-a-task-host-capability — sessionHost gates the task surface, not agent creation.
  return sessionHostAvailable && sessionCreateOpen && activeTab === 'chats'
}

function usePhoneShellVisibility({
  mobile, user, shellRootRef, activeTab, pagerTab, phoneChatShown, phoneLayerOpen, partnersPushed, showCreateSurface,
}: {
  mobile: boolean
  user: Pick<AuthUser, 'id'>
  shellRootRef: RefObject<HTMLDivElement | null>
  activeTab: SidebarTab
  pagerTab: SidebarTab
  phoneChatShown: boolean
  phoneLayerOpen: boolean
  partnersPushed: boolean
  showCreateSurface: boolean
}) {
  const chatListHidden = mobile && (phoneChatShown || showCreateSurface)
  // The root lists share one predicate for tabs and swipes; fullscreen layers own their gestures.
  const tabBarVisible = mobile && !chatListHidden && !phoneLayerOpen && !partnersPushed
  useMobileShellDiagnostics(mobile, user.id, shellRootRef, { activeTab, pagerTab, mobilePane: phoneChatShown ? 'chat' : 'list', phoneLayerOpen, chatListHidden, tabBarVisible })
  return { chatListHidden, tabBarVisible }
}

function shellPagerState(
  mobile: boolean, activeTab: SidebarTab, phoneChatShown: boolean, phoneRootTab: SidebarTab, screenTab: SidebarTab,
) {
  const tabs = mobile ? MOBILE_TABS : SIDEBAR_TABS
  // 手机上 'assistant' / 'tasks' / 'settings' 是推在列表首页上的一层(PhoneLayer,没有底栏);底下的分页器停在推它之前那一格,返回回到那里。
  const phoneLayerOpen = mobile && !MOBILE_TABS.includes(activeTab)
  const pagerTab = phoneChatShown || phoneLayerOpen ? phoneRootTab : screenTab
  return { tabs, phoneLayerOpen, pagerTab }
}

function backFromShellPhoneChat(phoneChatPage: RefObject<PhoneChatPageHandle | null>, leavePhoneChat: () => void): void {
  if (!phoneChatPage.current?.back()) navigateMobile(leavePhoneChat, 'pop')
}

function usePersonalUsageSync(user: AuthUser, effectsActive: boolean): void {
  useBackgroundUsageSync(hasTeamAccountMarker(user) ? null : user?.id ?? null, effectsActive)
}

function usePhoneChatMirroring(mobile: boolean, activeChatId: string | null): void {
  // The phone's chat page is the desktop's one-block screen (showChatOnPhone): it follows the chat drawn, so a topic stands under its group.
  useEffect(() => mobile ? installPhoneScreen() : undefined, [mobile])
  useEffect(() => { if (mobile && activeChatId) showChatOnPhone(activeChatId) }, [mobile, activeChatId])
}

function showAppSession(
  mobile: boolean, shellTab: ShellTabs, setWatchParentTab: SetState<SidebarTab | null>,
  setOpenedPhoneApp: SetState<PhoneApp | null>, setActiveTab: ActiveTabSetter,
): void {
  if (mobile && shellTab.under() !== 'tasks') setWatchParentTab(shellTab.under())
  setOpenedPhoneApp(null)
  setActiveTab('tasks')
}

function useShellView({ user, effectsActive = true, onShellCommitted = ignoreShellCommit }: MainLayoutProps) {
  const { t } = useTranslation('main')
  const sessionHostAvailable = platform.capabilities.sessionHost
  const shellRootRef = useRef<HTMLDivElement>(null)
  const tabBarRef = useRef<HTMLElement>(null)

  useEffect(() => { if (shellRootRef.current) onShellCommitted() }, [onShellCommitted])
  const shellTab = useShellTabStore()
  const activeTab = useShellTabOf(shellTab)
  const setActiveTab = shellTab.set
  // 手机的根 tab、会话页此刻开没开,都由 shellTab 推导(@@@phone-chat-layer);这里只读。
  const phoneRootTab = useSyncExternalStore(shellTab.subscribe, shellTab.root)
  const phoneChatShown = useSyncExternalStore(shellTab.subscribe, shellTab.chatShown)
  const [externalContactId, setExternalContactId] = useState<string>()
  useEffect(() => {
    const open = (event: Event) => { setExternalContactId((event as CustomEvent<string>).detail); setActiveTab('contacts') }
    window.addEventListener(UI_EVENTS.openContact, open)
    return () => window.removeEventListener(UI_EVENTS.openContact, open)
  }, [setActiveTab])
  useSessionpageReveal(setActiveTab)
  const [settingsModalOpen, setSettingsModalOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<ActiveSection>('account')
  const [addCustomModel, setAddCustomModel] = useState(false)
  usePersonalUsageSync(user, effectsActive)
  const [settingsPane, setSettingsPane] = useState<'nav' | 'detail'>('nav')
  // 手机上从别处直达设置的某一格(openSettingsSection):进来的是那一格,返回就退出「我的」,❌ 先落到没进过的设置首页。
  const settingsLinkedRef = useRef(false)
  const [watchCreateRequest, setWatchCreateRequest] = useState(0)
  const [watchCreateFromCurrentRoute, setWatchCreateFromCurrentRoute] = useState(false)
  const [openedPhoneApp, setOpenedPhoneApp] = useState<PhoneApp | null>(null)
  const [watchParentTab, setWatchParentTab] = useState<SidebarTab | null>(null)
  const watchOpenRequest = useAppShowSession(() => showAppSession(mobile, shellTab, setWatchParentTab, setOpenedPhoneApp, setActiveTab))
  const [chooseDmContact, setChooseDmContact] = useState(false)
  const readContacts = useContactsReader()
  const pendingRequestCount = usePendingRequestCount()
  const readChats = useChatStoreReader()
  const { activeChatId, setActiveChatId, refreshChats, upsertChat, writeDraft,
    setDraftAttachments, setDraftQuote, setDraftWhisper, sendMessageToChat } = useChatStore(
    'activeChatId', 'setActiveChatId', 'refreshChats', 'upsertChat', 'writeDraft',
    'setDraftAttachments', 'setDraftQuote', 'setDraftWhisper', 'sendMessageToChat',
  )
  const mobile = useMobileShell()
  // @@@page-modal 桌面上联系人是盖在原页上的弹窗(同设置):下面那一页照旧在屏上(screenTab),关掉回到它。
  const pageUnderContacts = useRef<SidebarTab>(sessionHostAvailable ? 'tasks' : 'chats')
  const { contactsModal, screenTab } = shellScreenTab(activeTab, mobile, pageUnderContacts)
  // @@@phone-root — 弹层挂在壳外,只能从 <html> 认手机;用属性而不是 `:root:has([data-phone-shell])`:桌面用不到它,不该替它付 :has 失效。
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-phone-root', mobile)
    return () => document.documentElement.removeAttribute('data-phone-root')
  }, [mobile])
  const activeChatIdRef = useRef(activeChatId)
  activeChatIdRef.current = activeChatId
  usePhoneChatMirroring(mobile, activeChatId)
  // Phone entry keeps the chat trail so Back knows the origin.
  const enterChat = useCallback((chatId: string) => enterShellChat(chatId, mobile, setActiveTab, shellTab, activeChatIdRef), [mobile, setActiveTab, shellTab])
  const chatOpenNonce = useMobileChatOpenNonce(mobile, phoneChatShown ? 'chat' : 'list')
  const [sessionCreateOpen, setSessionCreateOpen] = useState(false)
  const showCreateSurface = useSessionCreateSurface(
    sessionHostAvailable, mobile, activeTab, setActiveTab, setSettingsModalOpen, sessionCreateOpen, setSessionCreateOpen,
  )
  // Desktop chats open in workspace slots when a session host is present.
  const chatsAreBlocks = !mobile && sessionHostAvailable
  const focusComposerForUserEntry = useComposerFocusForUserEntry(mobile)
  const showChatPage = useCallback<ShowChatPage>((chatId, focus) => {
    setActiveChatId(chatId)
    enterChat(chatId)
    focusComposerForUserEntry(focus)
  }, [setActiveChatId, enterChat, focusComposerForUserEntry])
  const openOwnedAgent = useOwnedAgentConversationEntry({ ownerId: user.id, chats: () => readChats().chats, contacts: () => readContacts().contacts, mobile, onOpen: () => { if (!mobile) setActiveTab('tasks') } })
  const openChatBlock = useCallback<OpenChatBlock>((...args) => openShellChatBlock(
    { openOwnedAgent, chatsAreBlocks, t, setSettingsModalOpen, setActiveTab, focusComposerForUserEntry }, ...args,
  ), [setActiveTab, chatsAreBlocks, focusComposerForUserEntry, openOwnedAgent, t])
  const openChatTarget = useCallback((chatId: string, purpose?: 'resource', beside = false): string => openShellChatTarget(
    { setOpenedPhoneApp, openChatBlock, enterChat, setActiveChatId }, chatId, purpose, beside,
  ), [enterChat, openChatBlock, setActiveChatId])
  const { appDetail, clearAppDetail } = useShellLinkRoutes({
    user, readChats, readContacts, openChatTarget, setOpenedPhoneApp, setActiveTab,
    openSender: (target, sourceChatId, beside) => handleSwitchToChat(target, undefined, sourceChatId, !beside, beside),
    openSettings: section => openSettingsSection(section),
  })
  // 手机底栏的格子:「消息 / 伙伴」(owner 10-26,#446);桌面壳不变。
  // 引用要稳:分页器按它定位(useLayoutEffect 依赖 tabs),每次渲染换一个新数组就会在滑动 / 吸附途中被未读数一类的更新拽回当前页。
  const team = useTeamSession()
  const { tabs, phoneLayerOpen, pagerTab } = shellPagerState(mobile, activeTab, phoneChatShown, phoneRootTab, screenTab)
  const phoneChatPage = useRef<PhoneChatPageHandle>(null)
  const exitPhoneLayer = useCallback(() => navigateMobile(() => setActiveTab(phoneRootTab), 'pop'), [setActiveTab, phoneRootTab])
  const exitPhoneSessions = useCallback(() => navigateMobile(() => {
    setActiveTab(watchParentTab ?? phoneRootTab)
    setWatchParentTab(null)
  }, 'pop'), [setActiveTab, watchParentTab, phoneRootTab])
  // 手机「伙伴」(#446):推进去的页没有底栏;「消息」右上「新项目」推进它的新项目页。
  const [partnersPushed, setPartnersPushed] = useState(false)
  // 返回:会话页上压着别的会话时回到它(@@@phone-chat-trail),否则回到会话页的来处(根 tab)。
  const leavePhoneChat = useCallback(() => leaveShellPhoneChat(shellTab, setActiveChatId), [shellTab, setActiveChatId])
  const backFromPhoneChat = useCallback(() => backFromShellPhoneChat(phoneChatPage, leavePhoneChat), [leavePhoneChat])
  const shownChatId = shownShellChat(activeTab, showCreateSurface, mobile, phoneChatShown, activeChatId)
  useReportChatOnScreen(shownChatId)
  // Clear the closed creation page so a later visit to chats won't reopen it.
  useEffect(() => {
    if (activeTab !== 'chats' && sessionCreateOpen) setSessionCreateOpen(false)
  }, [activeTab, sessionCreateOpen])
  const openAgentCreateDraftFromContacts = useCallback(() => openAgentDraftFromContacts({
    mobile, shellTab, setActiveTab, setWatchParentTab, setWatchCreateFromCurrentRoute, setWatchCreateRequest,
  }), [setActiveTab, mobile, shellTab])
  const { sessionSlotRef, composerSlotRef, emdashFrameHomeRef } = useEmbeddedSessionPage({ sessionHostAvailable, mobile, activeTab, setActiveTab, screenTab, showCreateSurface, showSessionCreate: showCreateSurface, phoneChatShown })
  const { toast } = useToast()
  const scan = useQrScan(setActiveTab, toast, t)

  const openSettingsSection = useOpenSettingsSection({ mobile, setActiveTab, setSettingsModalOpen, setSettingsSection, setSettingsPane, setAddCustomModel, settingsLinkedRef })

  const selectTab = useCallback((tab: SidebarTab) => selectShellTab(tab, {
    setSettingsSection, mobile, settingsLinkedRef, setSettingsPane, setActiveTab, setSettingsModalOpen,
    shellTab, activeChatId, focusComposerForUserEntry,
  }), [setActiveTab, shellTab, activeChatId, focusComposerForUserEntry, mobile])
  useTeamNavigation(useCallback((section) => {
    if (team.status === 'ready') openSettingsSection(section === 'usage' ? 'usage' : 'team')
  }, [team.status, openSettingsSection]))

  useRememberedAssistantTab(activeTab, setActiveTab)
  const { chatListHidden, tabBarVisible } = usePhoneShellVisibility({
    mobile, user, shellRootRef, activeTab, pagerTab, phoneChatShown, phoneLayerOpen, partnersPushed, showCreateSurface,
  })
  // Leaving mobile settings resets its pane and section for the next entry.
  useEffect(() => {
    if (!mobile || activeTab === 'settings') return
    setSettingsPane('nav')
    setSettingsSection('account')
  }, [mobile, activeTab])

  useShellNotificationsAndGroupCreation({ mobile, openChatBlock, setActiveChatId, enterChat, focusComposerForUserEntry, readChats, t })
  useEffect(() => bindShellAppEvents({
    activeChatIdRef, focusComposerForUserEntry, openOwnedAgent, openChatTarget,
    readChats, writeDraft, setDraftAttachments, setDraftQuote, setDraftWhisper, t, toast, ownerId: () => user.id,
  }), [focusComposerForUserEntry, mobile, openOwnedAgent, openChatTarget, readChats, writeDraft, setDraftAttachments, setDraftQuote, setDraftWhisper, t, toast, user.id])

  useShellFollowedChat(activeChatId, mobile, shellTab)
  const handleSwitchToChat = useSwitchToChat({
    readChats, openOwnedAgent, openChatBlock, showChatPage, writeDraft, refreshChats, user, t, toast, upsertChat,
  })
  const contacts = useShellContactChatHandlers({ readContacts, handleSwitchToChat, openChatBlock, showChatPage, upsertChat, refreshChats, t })
  useEffect(() => installShellSessionpageMessages(sessionHostAvailable, sendMessageToChat), [sessionHostAvailable, sendMessageToChat])

  useEffect(() => {
    if (!sessionHostAvailable) return
    const w = window as unknown as {
      __GUGU_SESSION_CREATED__?: (created: { projectId: string; sessionId: string }) => void
    }
    w.__GUGU_SESSION_CREATED__ = () => {
      setSessionCreateOpen(false)
      shellTab.setChatFrom(null)
      toast(t('shell.toast.taskCreated'), 'success')
    }
    return () => { delete w.__GUGU_SESSION_CREATED__ }
  }, [t, sessionHostAvailable, toast, shellTab])

  useShellCommands(sessionHostAvailable, mobile, selectTab, setChooseDmContact)
  // 手机壳里盖在页面上的层与 Sheet 同一个返回栈(ui/sheetStack.ts);任务 tab 那一层在 AgentWatchPage 里。
  useBackLayer(() => setSettingsModalOpen(false), mobile && settingsModalOpen)
  useBackLayer(() => setSessionCreateOpen(false), mobile && showCreateSurface)

  useEffect(() => installShellNativeBack(mobile, phoneChatShown, phoneLayerOpen, exitPhoneLayer, backFromPhoneChat), [mobile, phoneChatShown, phoneLayerOpen, exitPhoneLayer, backFromPhoneChat])

  // 「我的」tab 只存在于移动 shell;resize 跨到桌面时回落会话页、以设置弹窗承接
  useEffect(() => {
    if (mobile || activeTab !== 'settings') return
    setActiveTab(sessionHostAvailable ? 'tasks' : 'chats')
    setSettingsModalOpen(true)
  }, [setActiveTab, mobile, activeTab, sessionHostAvailable])

  return {
    user, t, mobile, effectsActive, shellRootRef, tabBarRef,
    selectTab, pendingRequestCount, sessionHostAvailable, screenTab, tabs, pagerTab,
    phoneLayerOpen, phoneChatShown, tabBarVisible, chatsAreBlocks, activeTab, showCreateSurface,
    chatListHidden, setSessionCreateOpen, shellTab, focusComposerForUserEntry, openAgentCreateDraftFromContacts,
    phoneRootTab, watchParentTab, externalContactId, setPartnersPushed, handleSwitchToChat, settingsSection,
    settingsPane, setSettingsPane, phoneChatPage, activeChatId, leavePhoneChat, shownChatId,
    chatOpenNonce, exitPhoneSessions, watchCreateRequest, watchCreateFromCurrentRoute, watchOpenRequest, addCustomModel,
    setAddCustomModel, setSettingsSection, settingsLinkedRef, exitPhoneLayer, chooseDmContact, setChooseDmContact,
    contactsModal, pageUnderContacts, settingsModalOpen, setSettingsModalOpen, openSettingsSection, openedPhoneApp,
    setOpenedPhoneApp, openChatBlock, setActiveChatId, sessionSlotRef, composerSlotRef, emdashFrameHomeRef,
    appDetail, clearAppDetail, ...scan, ...contacts,
  }
}

function InnerLayout(props: MainLayoutProps) {
  return renderMainShell(useShellView(props))
}

export function MainLayout(props: MainLayoutProps) {
  const { effectsActive = true } = props
  const mobile = useMobileShell()
  const chatList = useActiveChatListedSource()
  const [shellTab] = useState(() => createShellTabStore(!platform.capabilities.sessionHost || readMobileShell() ? 'chats' : 'tasks', chatList))
  return (
    <ShellTabContext.Provider value={shellTab}>
    <ContactsProvider active={effectsActive}>
      <DevicesProvider active={effectsActive}>
        {/* The search panel's host where the task workspace's modal is not on screen: the phone shell, or no workspace at all. */}
        {(mobile || !platform.capabilities.sessionHost) && <PhoneMessageSearch />}
        <InnerLayout {...props} />
        {/* Keep the workspace chat list outside shell view updates so switching tabs leaves it in place. */}
        {!mobile && platform.capabilities.sessionHost && <ChatListSlotHost />}
      </DevicesProvider>
    </ContactsProvider>
    </ShellTabContext.Provider>
  )
}
