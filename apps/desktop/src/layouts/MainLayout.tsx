import { messageForUser } from '@/lib/userFacingError';
import { MemberPicker, MEMBER_PICKER_SHEET } from '../components/member-picker/MemberPicker'
import { commandLabel } from '@renderer/lib/commands/command-copy'
import { PAGE_MODAL_FRAME, Sheet } from '../components/ui/Sheet'
import { ModalClose } from '../components/ui/ModalClose'
import { PaneHeader } from '../components/ui/Pane'
import { RightPanelBackButton } from '../components/chat/RightPanel'
import { SessionAppFrame } from '../components/appSlot/SessionAppFrame'
import { peekInstalledApps } from '../session/renderer/features/apps/installed-apps'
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
import { SessionExpiredNotice } from '../components/SessionExpiredNotice'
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
import { AppConsentSheet } from '../components/appBundle/AppConsentSheet'
import { AppForwardHost } from '../components/appBundle/AppForwardHost'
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
import { AgentSettingsHost } from '../components/AgentSettingsHost'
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
import { createOptimisticDmChat, createOptimisticGroupChat } from '@gugu/core/shared/ui/chatModels'
import { UI_EVENTS } from '../lib/uiEvents'
import { platform } from '../platform'
import { SessionModalHost } from '../components/SessionModalHost'
import { useToast } from '../components/toastContext'
import { askChat, askChatFile } from '../session/renderer/features/chats/chat-tabs/chat-layouts'
import { openOwnedAgentResource } from '../lib/ownedAgentConversation'
import { hostOwnedAgentResources } from '../lib/ownedAgentResources'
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
import { chatShowingFile, folderChatOf, followLink, openLink, openWithPlace } from '../lib/guguLinks'
import { privateChatFolderChat } from '../lib/sessionConversation'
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

interface MainLayoutProps {
  user: AuthUser
  effectsActive?: boolean
  onShellCommitted?: () => void
}

const ignoreShellCommit = () => {}

// ── InnerLayout ────────────────────────────────────────────────────────────────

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
type BringUpAppChat = (
  chatId: string | null,
  ask: (chatId: string, viewportKey?: string) => void,
  resource?: boolean,
) => boolean
/** The folder each of these conversations shows (`folderChatOf`), the unlisted ones read first. */
type FolderLookup = (chatIds: ReadonlyArray<string | null | undefined>) => Promise<(chatId: string) => string | null>

/**
 * `folderChatOf` over the shell's chat list. A conversation not in it yet (just opened, just joined) is read first; one
 * that cannot be read fails, said — ❌ taken for another group's and jumped to.
 */
function shellFolderLookup(readChats: ReadChats): FolderLookup {
  return async (chatIds) => {
    const wanted = [...new Set(chatIds.filter((id): id is string => !!id))]
    const listed = new Map(readChats().chats.filter((chat) => wanted.includes(chat.id)).map((chat) => [chat.id, chat] as const))
    const missing = wanted.filter((id) => !listed.has(id))
    if (missing.length) for (const row of await readChats().readChatRows(missing)) if (row) listed.set(row.id, row)
    if (wanted.some((id) => !listed.has(id))) throw new Error('This conversation could not be read here, so where the file shows is not known')
    return (chatId) => folderChatOf(listed.get(chatId), privateChatFolderChat)
  }
}

/**
 * A chat just brought up the way its row brings it up: its last screen is back (a topic of it, a split). The conversation
 * that screen is focused on, when it shows the chat's folder; the chat itself otherwise (and when the focused block is
 * no conversation, an agent's task page).
 */
function shownSameFolder(chatId: string, readChats: ReadChats): string {
  const shown = readSessionpageViewRequestBridge()?.focusedChat?.() ?? null
  if (!shown || shown === chatId) return chatId
  const rowOf = (id: string) => readChats().chats.find((chat) => chat.id === id)
  const folder = folderChatOf(rowOf(chatId), privateChatFolderChat) ?? chatId
  return folderChatOf(rowOf(shown), privateChatFolderChat) === folder ? shown : chatId
}

type AppDraftActions = Pick<ShellChatStore, 'writeDraft' | 'setDraftAttachments' | 'setDraftQuote' | 'setDraftWhisper'> & {
  openOwnedAgent: OpenOwnedAgent
  focusComposerForUserEntry: FocusComposer
  readChats: ReadChats
}

// a gugu.dispatch draft into a chat — from a page anywhere, the phone's too: after that chat's draft, the chat
// up and its composer focused (the slot of that chat, if open, gets out of the way: useSlotMakesWay).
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
  folderOf: FolderLookup,
  bringUp: BringUpAppChat,
): void {
  const detail = (event as CustomEvent<AppOpenInChatDetail>).detail
  const named = detail?.chatId ?? activeChatIdRef.current
  if (!named || !detail) return
  const token = getRendererAccessToken()
  if (!token) { toast(t('groupFile.notInGroup'), 'error'); return }
  void resourceChatIdOf(token, named, ownerId())
    .then(async (chatId) => {
      // The host has already resolved `named`'s folder (`chatId`): when `named` cannot be shown here (a topic not in the
      // list), its folder's chat opens the App — the same folder, not another group's.
      const shown = await folderOf([named, chatId]).then((folders) => chatShowingFile(named, chatId, folders), () => chatId)
      return bringUp(shown, (id) => askChat(id, { app: detail.extensionId, ...(detail.from && id === named ? { from: detail.from } : {}) }), true)
    })
    .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), 'error'))
}

function bindShellAppEvents({
  activeChatIdRef, focusComposerForUserEntry, openOwnedAgent, openChatTarget,
  readChats, writeDraft, setDraftAttachments, setDraftQuote, setDraftWhisper, t, toast, ownerId,
}: AppDraftActions & {
  activeChatIdRef: RefObject<string | null>
  openChatTarget: OpenChatTarget
  t: TranslateShell
  toast: ShellToast
  ownerId: () => string
}): () => void {
  const folderOf = shellFolderLookup(readChats)
  const bringUp = (chatId: string | null, ask: (chatId: string, viewportKey?: string) => void, resource = false): boolean => {
    // The chat named is the one that comes up (a topic stays a topic: `chatShowingFile` already chose it).
    const chat = readChats().chats.find((candidate) => candidate.id === chatId)
    if (!chat) {
      toast(t('groupFile.notInGroup'), 'error')
      return false
    }
    let asked = chat.id
    try {
      const viewportKey = openChatTarget(chat.id, resource ? 'resource' : undefined)
      // Brought up the way its row brings it up: the screen it last had comes back (a topic of it, a split). What it opens
      // shows in the conversation on screen when that one shows the same folder (❌ the group pulled back to its timeline).
      if (resource) asked = shownSameFolder(chat.id, readChats)
      ask(asked, viewportKey)
    }
    catch (error) { toast(messageForUser(error), 'error'); return false }
    window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId: asked } }))
    return true
  }
  const compose = { openOwnedAgent, focusComposerForUserEntry, readChats, writeDraft, setDraftAttachments, setDraftQuote, setDraftWhisper }
  const onCompose = (event: Event) => composeFromApp(event, compose, bringUp)
  // gugu.files.openWith, wherever the page is (a chat's panel, a message's card, an App's own page, a session's tab): it
  // shows where the page asked when that chat shows the file's folder, else the file's chat comes up — the one on screen
  // stays — and its panel opens it as the host resolved it, the way a link to it opens.
  const onOpenWith = (event: Event) => {
    const detail = (event as CustomEvent<AppOpenWithDetail>).detail
    if (!detail) return
    void folderOf([detail.askedIn, detail.chatId]).then((folders) => {
      const { chatId: shownIn, from } = openWithPlace(detail, folders)
      bringUp(shownIn, (chatId) => askChat(chatId, { itemId: detail.itemId, opener: { ...detail, chatId }, ...(from && chatId === shownIn ? { from } : {}) }), true)
    }, (error: unknown) => toast(messageForUser(error), 'error'))
  }
  const onOpenInChat = (event: Event) => openAppInChat(event, activeChatIdRef, ownerId, t, toast, folderOf, bringUp)
  window.addEventListener(APP_COMPOSE_EVENT, onCompose)
  window.addEventListener(APP_OPEN_WITH_EVENT, onOpenWith)
  window.addEventListener(APP_OPEN_IN_CHAT_EVENT, onOpenInChat)
  window.addEventListener(UI_EVENTS.openApp, onOpenInChat)
  return () => {
    window.removeEventListener(APP_COMPOSE_EVENT, onCompose)
    window.removeEventListener(APP_OPEN_WITH_EVENT, onOpenWith)
    window.removeEventListener(APP_OPEN_IN_CHAT_EVENT, onOpenInChat)
    window.removeEventListener(UI_EVENTS.openApp, onOpenInChat)
  }
}

type SetState<State> = Dispatch<SetStateAction<State>>
type ActiveTabSetter = ReturnType<typeof useShellTabStore>['set']
type ReadContacts = ReturnType<typeof useContactsReader>
type PhoneApp = { kind: string; name: string }
type EnterChat = (chatId: string) => void
type OpenChatBlock = (
  chatId: string, focus?: ComposerFocusReason, peerId?: string, draft?: string, sourceChatId?: string,
  purpose?: 'resource', within?: boolean, beside?: boolean,
) => string | null
type OpenSettingsSection = ReturnType<typeof useOpenSettingsSection>
type SwitchToChat = ReturnType<typeof useSwitchToChat>
type OpenLinkSender = NonNullable<Parameters<typeof useLinkNavigation>[0]['openSender']>

function useShellLinkRoutes({
  user, readChats, readContacts, openChatTarget,
  setOpenedPhoneApp, openSender, openSettings,
}: {
  user: Pick<AuthUser, 'id'>
  readChats: ReadChats
  readContacts: ReadContacts
  openChatTarget: OpenChatTarget
  setOpenedPhoneApp: SetState<PhoneApp | null>
  openSender: OpenLinkSender
  openSettings: OpenSettingsSection
}) {
  const [appDetail, setAppDetail] = useState<import('@gugu/core/shared/ui/guguLink').ExtensionAppDetailLink>()
  const clearAppDetail = useCallback(() => setAppDetail(undefined), [])
  useLinkNavigation({ ownerId: user.id, chats: () => readChats().chats, contacts: () => readContacts().contacts,
    readChat: async chatId => (await readChats().readChatRows([chatId]))[0],
    openSender,
    openAppDetail: target => {
      if (target.deviceId || target.variant) throw new Error(translateSessionMessage('apps.appLinkOnPhone'))
      setAppDetail(target)
      openSettings('apps')
    },
    openFile: async (chatId, target, source, opener) => {
      // Clicked on a session page: the chat's files show in that page's own tab beside it, ❌ the chat in place of the page.
      const page = source.from && 'kind' in source.from ? source.from : undefined
      if (page) {
        hostOwnedAgentResources(user.id, chatId, { projectId: page.projectId, sessionId: page.sessionId })
        await askChatFile(chatId, { itemId: target.itemId, opener, asked: page, ...(target.at ? { at: target.at } : {}), ...(source.restore ? { restore: source.restore } : {}) })
        return
      }
      let asked = chatId
      if (!await openOwnedAgentResource(chatId)) {
        openChatTarget(chatId, 'resource')
        // As a row click brings it up; it opens in the conversation on screen when that one shows the same folder.
        asked = shownSameFolder(chatId, readChats)
        if (asked !== chatId) opener = { ...opener, chatId: asked }
      }
      await askChatFile(asked, { itemId: target.itemId, opener, ...(target.at ? { at: target.at } : {}), ...(source.message ? { message: source.message } : {}), ...(source.restore ? { restore: source.restore } : {}) })
    },
    openApp: (chatId, appId, tab) => { openChatTarget(chatId, 'resource'); askChat(chatId, { app: appId, ...(tab ? { tab } : {}) }) },
    openOwnApp: (appId, tab) => {
      const page = peekInstalledApps(LISTED_HOST)?.allTabContributions.find((entry) => entry.kind === `${appId}.${tab}`)
      if (!page) throw new Error('App tab is unavailable')
      setOpenedPhoneApp({ kind: page.kind, name: page.extensionName })
    },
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
      setComposerVerb(chatId, 'task', undefined, { name, joinable: true })
      openChatBlock(chatId)
    }
    window.addEventListener(UI_EVENTS.createAgentInGroup, onCreateInGroup)
    return () => window.removeEventListener(UI_EVENTS.createAgentInGroup, onCreateInGroup)
  }, [mobile, openChatBlock, readChats, t])
}

function useSwitchToChat({
  readChats, openOwnedAgent, openChatBlock, writeDraft, refreshChats,
  setActiveChatId, enterChat, focusComposerForUserEntry, user, t,
  toast, upsertChat,
}: {
  readChats: ReadChats
  openOwnedAgent: OpenOwnedAgent
  openChatBlock: OpenChatBlock
  writeDraft: ShellChatStore['writeDraft']
  refreshChats: ShellChatStore['refreshChats']
  setActiveChatId: ShellChatStore['setActiveChatId']
  enterChat: EnterChat
  focusComposerForUserEntry: FocusComposer
  user: Pick<AuthUser, 'id'>
  t: TranslateShell
  toast: ShellToast
  upsertChat: ShellChatStore['upsertChat']
}) {
  const switchingRef = useRef(false)
  return async (target: ContactUser, draft?: string, sourceChatId?: string, within = false, beside = false) => {
    const existing = readChats().chats.find((chat) => (
      chat.kind === 'dm' && chat.peer_user_id === target.id
    ))
    // Which way a 「发消息」 went (its row, a new DM, or dropped while another is opening) is otherwise invisible.
    openChatLog.info({ targetId: target.id, existingChatId: existing?.id ?? null, sourceChatId: sourceChatId ?? null, switching: switchingRef.current }, 'open chat with contact')
    // A group participant already owns its session; no DM record or network creation is needed to open it.
    if (!existing && sourceChatId && openOwnedAgent(undefined, target.id, draft, sourceChatId)) return
    if (existing) {
      if (draft) writeDraft(existing.id, draft)
      if (openChatBlock(existing.id, 'profile-chat', target.id, draft, sourceChatId, undefined, within, beside)) {
        void refreshChats()
        return
      }

      setActiveChatId(existing.id)
      enterChat(existing.id)
      focusComposerForUserEntry('profile-chat')
      void refreshChats()
      return
    }

    // @@@no-unowned-agent-dm (#509) - a user may not open a private DM with an agent
    // you do not own. #1735: 原先仅 console.warn = 用户视角的静默 no-op（发现页点别人的公开
    // agent「什么都不发生」）——规则不变，反馈从静默升级为可见 toast（fail-loud）。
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
      if (draft) writeDraft(chatId, draft)
      if (openChatBlock(chatId, 'profile-chat', target.id, draft, sourceChatId, undefined, within, beside)) {
        void refreshChats()
        return
      }
      setActiveChatId(chatId)
      enterChat(chatId)
      focusComposerForUserEntry('profile-chat')
      void refreshChats()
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
  readContacts, handleSwitchToChat, openChatBlock, setActiveChatId, enterChat,
  focusComposerForUserEntry, upsertChat, refreshChats, t,
}: {
  readContacts: ReadContacts
  handleSwitchToChat: SwitchToChat
  openChatBlock: OpenChatBlock
  setActiveChatId: ShellChatStore['setActiveChatId']
  enterChat: EnterChat
  focusComposerForUserEntry: FocusComposer
  upsertChat: ShellChatStore['upsertChat']
  refreshChats: ShellChatStore['refreshChats']
  t: TranslateShell
}) {
  const handleOpenProfileChat = (target: MemberProfileChatTarget) => {
    // The session may be on another machine: the one session entry decides how to open it (#626).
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
    if (openChatBlock(chatId, 'group-chat')) return
    setActiveChatId(chatId)
    enterChat(chatId)
    focusComposerForUserEntry('group-chat')
  }

  const contactsSwitchToChat = useStableHandler(handleSwitchToChat)
  const handleOpenGroupChat = (group: ContactGroupChat) => {
    upsertChat(createOptimisticGroupChat(group.id, group.name))
    if (openChatBlock(group.id, 'group-chat')) {
      void refreshChats()
      return
    }
    setActiveChatId(group.id)
    enterChat(group.id)
    focusComposerForUserEntry('group-chat')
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
    // The session opens the one way; then its file there.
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
    setActiveTab('tasks')
    setWatchCreateRequest((n) => n + 1)
    return
  }
  setActiveTab('tasks')
  appState.navigation.navigate('new-session')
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
    if (mobile) {
      settingsLinkedRef.current = false
      navigateMobile(() => {
        setSettingsPane('nav')
        setActiveTab('settings')
      }, 'push')
      return
    }
    setSettingsModalOpen(true)
    return
  }
  setSettingsModalOpen(false)
  setActiveTab(tab)
  // 点 / 滑到一个根 tab 落在它的根页上。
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
    // 有层开着时返回键归栈顶那一层(同 Escape,见 ui/sheetStack.ts),这一层不动下面的页面。
    if (isSheetOpen()) return
    // 推进来的一层退到它自己的根(咕咕聊天段、我的、项目的根页由它自己的那层接)就整层退回列表首页。
    if (phoneLayerOpen) {
      (window as Window & { __guguNativeBackHandled?: boolean }).__guguNativeBackHandled = true
      exitPhoneLayer()
      return
    }
    if (!phoneChatShown) return
    (window as Window & { __guguNativeBackHandled?: boolean }).__guguNativeBackHandled = true
    backFromPhoneChat()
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

type ShellView = {
  user: AuthUser
  t: TranslateShell
  mobile: boolean
  effectsActive: boolean
  shellRootRef: RefObject<HTMLDivElement | null>
  tabBarRef: RefObject<HTMLElement | null>
  selectTab: (tab: SidebarTab) => void
  pendingRequestCount: number
  sessionHostAvailable: boolean
  screenTab: SidebarTab
  tabs: typeof MOBILE_TABS | typeof SIDEBAR_TABS
  pagerTab: SidebarTab
  phoneLayerOpen: boolean
  phoneChatShown: boolean
  tabBarVisible: boolean
  tabBarMounted: boolean
  chatsAreBlocks: boolean
  activeTab: SidebarTab
  showCreateSurface: boolean
  chatListHidden: boolean
  setSessionCreateOpen: SetState<boolean>
  shellTab: ShellTabs
  focusComposerForUserEntry: FocusComposer
  openAgentCreateDraftFromContacts: () => void
  showSessionCreate: boolean
  phoneRootTab: SidebarTab
  watchParentTab: SidebarTab | null
  externalContactId: string | undefined
  setPartnersPushed: SetState<boolean>
  handleSwitchToChat: SwitchToChat
  settingsSection: ActiveSection
  settingsPane: 'nav' | 'detail'
  setSettingsPane: SetState<'nav' | 'detail'>
  phoneChatPage: RefObject<PhoneChatPageHandle | null>
  activeChatId: string | null
  leavePhoneChat: () => void
  shownChatId: string | null
  chatOpenNonce: ReturnType<typeof useMobileChatOpenNonce>
  exitPhoneSessions: () => void
  watchCreateRequest: number
  watchCreateFromCurrentRoute: boolean
  watchOpenRequest: ReturnType<typeof useAppShowSession>
  addCustomModel: boolean
  setAddCustomModel: SetState<boolean>
  setSettingsSection: SetState<ActiveSection>
  settingsLinkedRef: RefObject<boolean>
  exitPhoneLayer: () => void
  chooseDmContact: boolean
  setChooseDmContact: SetState<boolean>
  contactsModal: boolean
  pageUnderContacts: RefObject<SidebarTab>
  settingsModalOpen: boolean
  setSettingsModalOpen: SetState<boolean>
  openSettingsSection: OpenSettingsSection
  openedPhoneApp: PhoneApp | null
  setOpenedPhoneApp: SetState<PhoneApp | null>
  openChatBlock: OpenChatBlock
  setActiveChatId: ShellChatStore['setActiveChatId']
} & ReturnType<typeof useEmbeddedSessionPage> & ReturnType<typeof useQrScan> & ReturnType<typeof useShellLinkRoutes> & ReturnType<typeof useShellContactChatHandlers>

function renderPagerChatList({
  chatsAreBlocks, mobile, activeTab, showCreateSurface, chatListHidden, user,
  selectTab, setSessionCreateOpen, shellTab, focusComposerForUserEntry, handleScan, openAgentCreateDraftFromContacts,
  showSessionCreate, composerSlotRef, t,
}: ShellView) {
  return (
    !chatsAreBlocks && (
      <div key="chat" className="gg-shell-chat-list" data-mobile={mobile || undefined} data-active={activeTab === 'chats' || mobile || undefined}
        style={activeTab === 'chats' || mobile ? undefined : RETAINED_SURFACE_HIDDEN_STYLE}>
          {/* #2525 移动端全屏创建页:列表/会话/底部 tab 岛全部让位(display 隐藏而非卸载 ——
              返回时列表滚动位置与会话状态原样还在),真正的 composer 由下面那份 fixed overlay
              盖到本页正文槽上。 */}
          {/* Only the phone shell gets here (desktop chats are blocks of the session page): the list is the page. */}
          <div data-testid={AUTOMATION_TEST_IDS.chatListPane} className="relative flex min-h-0 w-full min-w-0 flex-1" style={mobile && showCreateSurface ? { display: 'none' } : undefined}>
            <ChatListPanel
              mobile={mobile}
              hidden={chatListHidden}
              headerLeading={mobile ? <PhoneMeButton user={user} onOpen={() => selectTab('settings')} /> : undefined}
              onChatSelected={(focusTarget = 'composer') => {
                // The conversation page brings its own slide (PhoneChatPage); a page transition here was only cancelled by it.
                setSessionCreateOpen(false)
                shellTab.setChatFrom('chats')
                if (focusTarget === 'composer') focusComposerForUserEntry('chat-entry')
              }}
              onScan={handleScan}
              onOpenSessionCreate={mobile ? openAgentCreateDraftFromContacts : undefined}
            />
          </div>
          {mobile && showSessionCreate && (
            <MobileCreatePage
              slotRef={composerSlotRef}
              onBack={() => setSessionCreateOpen(false)}
              backLabel={t('shell.back')}
              title={t('shell.newTask')}
              testId="mobile-session-create-page"
            />
          )}
        </div>
    )
  )
}

function renderPagerPages(view: ShellView) {
  const {
    mobile, activeTab, user, phoneChatShown, phoneRootTab, watchParentTab,
    externalContactId, scanSeed, selectTab, setPartnersPushed, handleSwitchToChat, handleOpenGroupChat,
    settingsSection, settingsPane, setSettingsPane,
  } = view
  return {
    // #6158 聊天面常驻(与上面会话页那格同法):切到别的 tab 只隐藏(见 lib/retainedSurface.ts),❌ 条件卸载、❌ 换 key 重挂 ——
    // 选中会话/滚动/草稿全是本地状态。隐藏期间快捷键与「看见即已读」由 ChatAreaPanel/ChatListPanel 按 activeTab 门控(#6089)。
    // 手机壳里它是分页器的一页,不隐藏(横滑时相邻页要看得见),只 inert(MobileTabPager)。
    // gugu-dev#181 桌面上(有会话页)没有单独的聊天页:对话是会话页这屏的一块,列表在会话页侧栏「对话」里。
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
  return (
    !chatsAreBlocks && <PhoneChatPage ref={phoneChatPage} mobile={mobile}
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
  )
}

function renderPhoneShellLayers({
  mobile, activeTab, exitPhoneSessions, watchCreateRequest, watchCreateFromCurrentRoute, watchOpenRequest,
  handleReturnToGroup, appDetail, clearAppDetail, addCustomModel, setAddCustomModel, settingsSection,
  setSettingsSection, settingsPane, settingsLinkedRef, exitPhoneLayer, setSettingsPane,
}: ShellView) {
  return (
    mobile && (
      <>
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
    )
  )
}

function renderShellBody(view: ShellView) {
  const {
    mobile, sessionHostAvailable, sessionSlotRef, screenTab, tabs, pagerTab,
    phoneLayerOpen, phoneChatShown, tabBarVisible, tabBarMounted, selectTab, tabBarRef, emdashFrameHomeRef,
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
      {/* 会话页常驻不卸载:会话页子应用启动重(14MB bundle + 运行时初始化),切走即销毁 →
          切回=整套重启(owner 实测 30s)。改为 display 隐藏,子应用/终端/agent 会话跨切换存活。
          挂不挂只看 sessionHost 能力(构建目标),不看 shell 宽度:桌面 Electron 永不进移动 shell(#3566),
          移动 shell(web 目标窄视口 / Capacitor)靠无头 sessionHost 承载 #2525 的全屏创建页,所以照挂不误。
          #2549:这份唯一实例现在也承载对话页创建草稿态——sessionSlotRef/composerSlotRef 是两个永远挂载
          (只 display 切换、绝不条件卸载)的空槽,只当位置量尺;真正的 <EmdashSessionFrame/> 挂在下面
          emdashFrameHomeRef 这个稳定 JSX 位置、DOM 节点自始至终不移动,由 useEmbeddedSessionPage 里的 useLayoutEffect 用
          position:fixed + getBoundingClientRect 把它视觉盖到当前该去的那个槽上——❌ ReactDOM.
          createPortal 换 target(卸载重挂)、❌ 裸 appendChild 搬家(会在原父节点插入新兄弟时炸
          insertBefore),两条都在真流式会话上实测过,见 #2549。 */}
      {/* 移动 shell 下这个槽永远 display:none(移动端没有任务 tab)——正是「隐藏槽 = 零 rect =
          overlay 也隐藏」这条规则,让"创建页关掉后 frame 该藏起来"不需要任何额外分支。 */}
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

      {/* The list pages' navigation: shell chrome, not state of a retained tab subtree. It belongs to the list layer, so an
          open conversation slides over it and off it again (it stays mounted underneath, inert, and moves with the list). */}
      {tabBarMounted && (
        <MobileTabBar
          activeTab={pagerTab}
          onTabChange={selectTab}
          pendingContactsCount={pendingRequestCount}
          barRef={tabBarRef}
          tabs={tabs}
          covered={!tabBarVisible}
        />
      )}

      {/* The one chat tree stays outside the pager: the actual origin list remains underneath,
          including a conversation entered from Partners. Resizing never reparents/remounts it. */}
      {renderShellChatPage(view)}

      {/* 手机上推在「消息 / 伙伴」首页上的三层(owner 10-26,OpenDCAI/gugu#446):整屏、没有底栏,返回回到推它之前那一格。
          常驻只藏(PhoneLayer):草稿、滚动位置、各自往下钻的层级都在,同从前它们是分页器里的一页。 */}
      {renderPhoneShellLayers(view)}

      {/* #2549 — position:fixed overlay, sized/positioned by the useLayoutEffect in useEmbeddedSessionPage to cover
          whichever of sessionSlotRef/composerSlotRef is current. Base state here (0×0, hidden,
          unclickable) is what's visible before that effect's first run — never a flex participant,
          so this JSX position can stay fixed forever without any conditional-sibling insertBefore
          crash (see the effect's comment for why that matters). content-visibility over display:none so the
          page keeps its layout while hidden; skipped and scaled to nothing, the hidden frame takes no clicks
          meant for whatever's actually on screen. */}
      {/* 门只看 sessionHost 能力,不看 shell 宽度(见 @@@web-target-gate;❌ 不是旧说法的「没有会话页
          资产」)。桌面 Electron 永不进移动 shell(#3566);移动 shell 里(web 目标窄视口 / Capacitor,
          sessionHost 在场时)这份实例要承载 #2525 的全屏创建页,也绝不能因为一次视口变化就被卸载
          (冷启动 ~30s、正在跑的会话/终端随之全灭)。 */}
      {sessionHostAvailable && (
        <div
          ref={emdashFrameHomeRef}
          style={{ position: 'fixed', top: 0, left: 0, width: 0, height: 0, overflow: 'hidden', contentVisibility: 'hidden', transform: 'scale(0)', zIndex: 5 }}
        >
          <EmdashSessionFrame />
        </div>
      )}

      <SentMessageBodyHost />{effectsActive && <OutboxHost accountId={user.id} />}{mobile && <AgentWatchRoot />}
      {/* 批准页的机器移除与设置共用 DevicesProvider 那份设备数据;系统交给 App 的邀请短链与相机扫码同一条路。 */}
      <ServerLoginApproveHost active={effectsActive} onScanRoute={openScanRoute} />
      {effectsActive && <PasswordDeviceHost />}
      {mobile && platform.kind === 'capacitor' && <PhoneDeviceRoot />}


    </div>
  )
}

function renderDirectChatPicker({
  chooseDmContact, setChooseDmContact, contactsSwitchToChat, t,
}: ShellView) {
  return (
    chooseDmContact && (
      <Sheet {...MEMBER_PICKER_SHEET} onClose={() => setChooseDmContact(false)} ariaLabel={commandLabel('chat.newDirect')}>
        <MemberPicker title={commandLabel('chat.newDirect')} onClose={() => setChooseDmContact(false)}
          confirmLabel={() => t('contacts:common.sendMessage')} onPick={async person => {
            setChooseDmContact(false)
            await contactsSwitchToChat(person)
          }} />
      </Sheet>
    )
  )
}

function renderContactsDialog({
  contactsModal, selectTab, pageUnderContacts, t, externalContactId, scanSeed,
  contactsSwitchToChat, contactsOpenGroupChat, openAgentCreateDraftFromContacts,
}: ShellView) {
  return (
    contactsModal && (
      <Sheet onClose={() => selectTab(pageUnderContacts.current)} {...PAGE_MODAL_FRAME} testId="contacts-modal" ariaLabel={t('shell.contacts')}>
        {/* The ✕ takes the modal's top-right corner (--pane-corner-reserve): headers at the edge and the drawer's close leave
            it that room (tokens.css, ContactsPageFrame). */}
        <div data-contacts-modal="" className="relative flex min-h-0 flex-1 flex-col [--pane-corner-reserve:calc(var(--control-h-lg)+var(--spacing-lg)+4px-var(--pane-pad-x))]">
          <ContactsPanel externalContactId={externalContactId} mobile={false} scanSeed={scanSeed} onSwitchToChat={contactsSwitchToChat} onOpenGroupChat={contactsOpenGroupChat} onOpenAgentCreateDraft={openAgentCreateDraftFromContacts} />
          <ModalClose floating onClose={() => selectTab(pageUnderContacts.current)} />
        </div>
      </Sheet>
    )
  )
}

function renderPhoneAppSheet({
  openedPhoneApp, setOpenedPhoneApp,
}: ShellView) {
  return (
    openedPhoneApp && (
      <Sheet fullScreenMobile onClose={() => setOpenedPhoneApp(null)} testId="app-link-page" ariaLabel={openedPhoneApp.name}>
        <PaneHeader
          mobile
          divider
          title={openedPhoneApp.name}
          leading={<RightPanelBackButton onBack={() => setOpenedPhoneApp(null)} />}
          actions={(
            <IconButton
              size="lg"
              data-testid="app-link-page-settings"
              aria-label={translateSessionMessage('apps.appSettings')}
              onClick={() => {
                setOpenedPhoneApp(null)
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
  const desktopSessionHost = !mobile && sessionHostAvailable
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
        flexDirection: mobile ? 'column' : 'row',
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
      {(mobile || !sessionHostAvailable) && <PhoneMessageSearch />}
      {mobile && <UpdateBanner />}
      <SessionExpiredNotice mobile={mobile} />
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
      <AgentSettingsHost />
      {renderPhoneAppSheet(view)}
      <AppForwardHost />
      <ChatFileForwardHost />
      <GroupAddMembersHost />
      <MessageForwardHost />
      {/* 摩擦单 F6: an install is consented to here, over whatever view is on screen. */}
      <AppConsentSheet />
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
      {desktopSessionHost && (
        <ShellIdentityHost />
      )}
      {/* gugu-dev#181 项目块、对话块里的对话:会话页留格子(lib/shellSlots.ts 的 chat:<id>),这里画进去。 */}
      {(mobile || sessionHostAvailable) && <OwnedAgentResourcesHost ownerId={user.id} mobile={mobile} />}
      {desktopSessionHost && (
        <ChatSlotHost
          onOpenUserChat={slotOpenProfileChat}
          onOpenSessionpageAgentFile={handleOpenSessionpageAgentFile}
        />
      )}
      {/* #1925 An App's main page beside its bound conversation: the session page leaves the column, the native conversation is drawn here. */}
      {desktopSessionHost && (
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
  // gugu-dev#181:「消息」=会话页侧栏里的「项目 | 对话」;没有会话页的形态落在聊天页。两个都是外壳的命令,
  // 键位登记在 COMMANDS(app.goMessages / app.goContacts),由唯一的分发器接。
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

function useRememberedAssistantTab(
  activeTab: SidebarTab, setActiveTab: ActiveTabSetter,
): void {
  // The phone's assistant tab is gone (the assistant is retired): a remembered one opens the chats.
  useEffect(() => {
    if (activeTab === 'assistant') setActiveTab('chats')
  }, [setActiveTab, activeTab])
}

function useShellFollowedChat(activeChatId: string | null, mobile: boolean, shellTab: ShellTabs): void {
  // 选中变化 ⇒ shell 让位(收草稿面、移动壳下钻)。这条集中反应兜住只写得到 store 的入口(App 层的宿主),
  // 从前靠 agent 运行态广播代劳;各入口内联的同名调用保留,免掉一帧闪烁。
  // ⚠️ 只对**变化**反应:挂载时恰好有一条选中的会话 ≠ 用户此刻要进去。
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
  // @@@create-entry-is-not-a-task-host-capability (#4287) — sessionHost 只选**用哪套装配**(常驻会话页 composer /
  // ACP-only composer),❌ 不回答「这里能不能建 agent」:并成一个布尔就凭空多出「两套都不给」的第三档,而安卓
  // 出货面正是掉进那一档才整段时间没有入口(#3809 归并顺手带走的)。「没有在线设备」由 composer 自己 fail loud。
  // 任务创建面是真·会话页专属(它建的是会话页 task/session),照旧由能力位把关。
  const showSessionCreate = sessionHostAvailable && sessionCreateOpen && activeTab === 'chats'
  const showCreateSurface = showSessionCreate
  return { showSessionCreate, showCreateSurface }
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
  // 手机上会话列表被打开的会话 / 全屏创建页整页盖住(隐藏不卸载)。
  const chatListHidden = mobile && (phoneChatShown || showCreateSurface)
  // 底栏只在「消息 / 伙伴」两张列表首页(owner 10-26,#446):打开的对话、全屏创建页、推进来的一层(咕咕 / 项目 / 我的)都没有它,
  // 返回一步回到有底栏的那层。列表页上键盘弹起时保留原锚点,由键盘盖住,❌ 跟着滚动 / 聚焦另外收放。
  // 横滑切 tab 用同一份判据(#6730):tab 栏在,点和滑都能换 tab;钻进全屏子页两样都不行 —— 横滑归子页所有,
  // 全屏创建页的出口只有左上返回箭头(#2525),横滑会把草稿连页一起掀掉。
  // An open conversation covers the list instead of replacing it: the bar stays mounted under it (inert), so it is already
  // there while the conversation slides off on Back, and is not removed mid-way through the slide in (owner 12-06).
  const tabBarMounted = mobile && !showCreateSurface && !phoneLayerOpen && !partnersPushed
  const tabBarVisible = tabBarMounted && !phoneChatShown
  useMobileShellDiagnostics(mobile, user.id, shellRootRef, { activeTab, pagerTab, mobilePane: phoneChatShown ? 'chat' : 'list', phoneLayerOpen, chatListHidden, tabBarVisible })
  return { chatListHidden, tabBarVisible, tabBarMounted }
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

function InnerLayout({
  user,
  effectsActive = true,
  onShellCommitted = ignoreShellCommit,
}: MainLayoutProps) {
  const { t } = useTranslation('main')
  const sessionHostAvailable = platform.capabilities.sessionHost
  const shellRootRef = useRef<HTMLDivElement>(null)
  const tabBarRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (shellRootRef.current) onShellCommitted()
  }, [onShellCommitted])
  // 首屏默认进「任务」——owner 定的第一个 tab。事件驱动的 setActiveTab('chats')
  // （新会话/通知点击）仍会切到聊天，只有冷启动的落地页改成会话页。
  // @@@web-target-gate - web 构建不呈现会话页,落地页回聊天。理由只有一条:会话页要驱动本机 agent
  // 进程与 pty,通道来自 preload 注入的桌面 API,浏览器给不了。⚠️「rollup 不产出入口」是这条
  // 的后果不是理由。
  // 移动 shell 同理:它的底部 tab 没有「任务」入口,落地在 'tasks' 会是一个进得去出不来的页。下面
  // 那条 effect 本来就会把它拨回 'chats',但 effect 在**首帧绘制之后**才跑 → 冷启动会真闪一帧空白
  // 内容区,所以在初始值这一层就判掉,❌ 不留给 effect 补救。判据与 useMobileShell 同一份
  // (readMobileShell):桌面 Electron 永远不是手机 shell(#3566),❌ 别在这里再量一次 innerWidth。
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
  // @@@1507 设置面板初始 section;侧栏「额度」直接开到 quota,齿轮入口回 account。
  const [settingsSection, setSettingsSection] = useState<ActiveSection>('account')
  const [addCustomModel, setAddCustomModel] = useState(false)
  usePersonalUsageSync(user, effectsActive)
  // 手机上「我的」是推进来的一层(owner 10-26:页头左上角自己的头像进),nav / detail 两层都没有底栏;桌面走设置弹窗。
  const [settingsPane, setSettingsPane] = useState<'nav' | 'detail'>('nav')
  // 手机上从别处直达设置的某一格(openSettingsSection):进来的是那一格,返回就退出「我的」,❌ 先落到没进过的设置首页。
  const settingsLinkedRef = useRef(false)
  const [watchCreateRequest, setWatchCreateRequest] = useState(0)
  const [watchCreateFromCurrentRoute, setWatchCreateFromCurrentRoute] = useState(false)
  // 手机上群输入框的「新任务」:与 watchCreateRequest 一起递进去,null = 不进群。
  const [openedPhoneApp, setOpenedPhoneApp] = useState<PhoneApp | null>(null)
  const [watchParentTab, setWatchParentTab] = useState<SidebarTab | null>(null)
  const watchOpenRequest = useAppShowSession(() => showAppSession(mobile, shellTab, setWatchParentTab, setOpenedPhoneApp, setActiveTab))
  const [chooseDmContact, setChooseDmContact] = useState(false)
  const readContacts = useContactsReader()
  const pendingRequestCount = usePendingRequestCount()
  const readChats = useChatStoreReader()
  const {
    activeChatId,
    setActiveChatId,
    refreshChats,
    upsertChat,
    writeDraft,
    setDraftAttachments,
    setDraftQuote, setDraftWhisper, sendMessageToChat,
  } = useChatStore('activeChatId', 'setActiveChatId', 'refreshChats', 'upsertChat', 'writeDraft', 'setDraftAttachments', 'setDraftQuote', 'setDraftWhisper', 'sendMessageToChat')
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
  // 进一条会话:桌面切到对话 tab;手机退掉推上来的层(咕咕 / 项目 / 我的),从底下的根 tab 推会话页,返回回到那个 tab。
  // 会话页开着时进另一条(资料卡「发消息」、消息里的群卡片、通知):压在屏上那条上面,返回先回到它;同一个群里切话题换掉这一屏(phoneChatUnder);从搜索结果进的,返回回到搜索(@@@phone-chat-trail)。
  const enterChat = useCallback((chatId: string) => enterShellChat(chatId, mobile, setActiveTab, shellTab, activeChatIdRef), [mobile, setActiveTab, shellTab])
  const chatOpenNonce = useMobileChatOpenNonce(mobile, phoneChatShown ? 'chat' : 'list')
  const [sessionCreateOpen, setSessionCreateOpen] = useState(false)
  const { showSessionCreate, showCreateSurface } = useSessionCreateSurface(
    sessionHostAvailable, mobile, activeTab, setActiveTab, setSettingsModalOpen, sessionCreateOpen, setSessionCreateOpen,
  )
  // gugu-dev#181 桌面上没有单独的聊天页:对话是会话页这屏的一块,打开一条对话 = 请会话页把它那块摆出来
  // (那边判)。返回真实呈现槽标识;没有块宿主时返回 null,照旧落在聊天页。
  const chatsAreBlocks = !mobile && sessionHostAvailable
  const focusComposerForUserEntry = useComposerFocusForUserEntry(mobile)
  const openOwnedAgent = useOwnedAgentConversationEntry({ ownerId: user.id, chats: () => readChats().chats, contacts: () => readContacts().contacts, mobile, onOpen: () => { if (!mobile) setActiveTab('tasks') } })
  const openChatBlock = useCallback((chatId: string, focus?: ComposerFocusReason, peerId?: string, draft?: string, sourceChatId?: string, purpose?: 'resource', within = false, beside = false): string | null => openShellChatBlock(
    { openOwnedAgent, chatsAreBlocks, t, setSettingsModalOpen, setActiveTab, focusComposerForUserEntry },
    chatId, focus, peerId, draft, sourceChatId, purpose, within, beside,
  ), [setActiveTab, chatsAreBlocks, focusComposerForUserEntry, openOwnedAgent, t])
  const openChatTarget = useCallback((chatId: string, purpose?: 'resource', beside = false): string => openShellChatTarget(
    { setOpenedPhoneApp, openChatBlock, enterChat, setActiveChatId }, chatId, purpose, beside,
  ), [enterChat, openChatBlock, setActiveChatId])
  const { appDetail, clearAppDetail } = useShellLinkRoutes({
    user, readChats, readContacts, openChatTarget, setOpenedPhoneApp,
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
  // showSessionCreate already derives "closed" the instant activeTab leaves 'chats', but the underlying state must
  // reset too — otherwise switching back to chats later silently resurrects a create page the user never reopened.
  useEffect(() => {
    if (activeTab !== 'chats' && sessionCreateOpen) setSessionCreateOpen(false)
  }, [activeTab, sessionCreateOpen])
  // 联系人页的「新建 Agent」。手机:去会话页建 agent 的那条路(先选机器),与会话页右上 + 同一条。
  // 桌面:gugu-dev#181 只有一个「新建会话」—— 会话页的新建会话页(不进群)。
  const openAgentCreateDraftFromContacts = useCallback(() => openAgentDraftFromContacts({
    mobile, shellTab, setActiveTab, setWatchParentTab, setWatchCreateFromCurrentRoute, setWatchCreateRequest,
  }), [setActiveTab, mobile, shellTab])
  const { sessionSlotRef, composerSlotRef, emdashFrameHomeRef } = useEmbeddedSessionPage({ sessionHostAvailable, mobile, activeTab, setActiveTab, screenTab, showCreateSurface, showSessionCreate, phoneChatShown })
  const { toast } = useToast()
  const { scanSeed, cameraPermissionSheetOpen, setCameraPermissionSheetOpen, openScanRoute, handleScan } = useQrScan(setActiveTab, toast, t)

  const openSettingsSection = useOpenSettingsSection({ mobile, setActiveTab, setSettingsModalOpen, setSettingsSection, setSettingsPane, setAddCustomModel, settingsLinkedRef })

  const selectTab = useCallback((tab: SidebarTab) => selectShellTab(tab, {
    setSettingsSection, mobile, settingsLinkedRef, setSettingsPane, setActiveTab, setSettingsModalOpen,
    shellTab, activeChatId, focusComposerForUserEntry,
  }), [setActiveTab, shellTab, activeChatId, focusComposerForUserEntry, mobile])
  useTeamNavigation(useCallback((section) => {
    if (team.status === 'ready') openSettingsSection(section === 'usage' ? 'usage' : 'team')
  }, [team.status, openSettingsSection]))

  useRememberedAssistantTab(activeTab, setActiveTab)
  const { chatListHidden, tabBarVisible, tabBarMounted } = usePhoneShellVisibility({
    mobile, user, shellRootRef, activeTab, pagerTab, phoneChatShown, phoneLayerOpen, partnersPushed, showCreateSurface,
  })
  // 手机上四个 tab 页常驻在分页器里,横滑时相邻页整页可见 ⇒ 离开的 tab 回到它的根上(与从前「切走即卸载、
  // 回来是根」同一个结果),拖过去看到的总是那个 tab 的浏览层。会话页随根 tab 收起(lib/shellTab),联系人页按 activeTab 复位。
  // 「我的」连 section 一起复位:手机设置由壳受控,离开时回到 account,
  // 再次直达 account(充值)也能覆盖面板里上次看的页,不依赖不同 section 才换 key。
  // 推进来的一层盖在对话上时(通知、链接从对话里打开项目)底下的对话不动,返回回到它。
  useEffect(() => {
    if (!mobile) return
    if (activeTab !== 'settings') {
      setSettingsPane('nav')
      setSettingsSection('account')
    }
  }, [mobile, activeTab])

  useShellNotificationsAndGroupCreation({ mobile, openChatBlock, setActiveChatId, enterChat, focusComposerForUserEntry, readChats, t })
  useEffect(() => bindShellAppEvents({
    activeChatIdRef, focusComposerForUserEntry, openOwnedAgent, openChatTarget,
    readChats, writeDraft, setDraftAttachments, setDraftQuote, setDraftWhisper, t, toast, ownerId: () => user.id,
  }), [focusComposerForUserEntry, mobile, openOwnedAgent, openChatTarget, readChats, writeDraft, setDraftAttachments, setDraftQuote, setDraftWhisper, t, toast, user.id])

  useShellFollowedChat(activeChatId, mobile, shellTab)
  const handleSwitchToChat = useSwitchToChat({
    readChats, openOwnedAgent, openChatBlock, writeDraft, refreshChats, setActiveChatId, enterChat,
    focusComposerForUserEntry, user, t, toast, upsertChat,
  })
  const { handleOpenProfileChat, handleReturnToGroup, contactsSwitchToChat, handleOpenGroupChat, contactsOpenGroupChat, slotOpenProfileChat, handleOpenSessionpageAgentFile } = useShellContactChatHandlers({ readContacts, handleSwitchToChat, openChatBlock, setActiveChatId, enterChat, focusComposerForUserEntry, upsertChat, refreshChats, t })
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
    return () => {
      delete w.__GUGU_SESSION_CREATED__
    }
  }, [t, sessionHostAvailable, toast, shellTab])

  useShellCommands(sessionHostAvailable, mobile, selectTab, setChooseDmContact)
  // 手机壳里盖在页面上的层与 Sheet 同一个返回栈(ui/sheetStack.ts);任务 tab 那一层在 AgentWatchPage 里。
  useBackLayer(() => setSettingsModalOpen(false), mobile && settingsModalOpen)
  useBackLayer(() => setSessionCreateOpen(false), mobile && showSessionCreate)

  // 页面那一层:栈里没有层时,聊天详情退回列表。
  useEffect(() => installShellNativeBack(mobile, phoneChatShown, phoneLayerOpen, exitPhoneLayer, backFromPhoneChat), [mobile, phoneChatShown, phoneLayerOpen, exitPhoneLayer, backFromPhoneChat])

  // 「我的」tab 只存在于移动 shell;resize 跨到桌面时回落会话页、以设置弹窗承接
  useEffect(() => {
    if (!mobile && activeTab === 'settings') {
      setActiveTab(sessionHostAvailable ? 'tasks' : 'chats')
      setSettingsModalOpen(true)
    }
  }, [setActiveTab, mobile, activeTab, sessionHostAvailable])

  return renderMainShell({
    user, t, mobile, effectsActive, shellRootRef, tabBarRef,
    selectTab, pendingRequestCount, sessionHostAvailable, screenTab, tabs, pagerTab,
    phoneLayerOpen, phoneChatShown, tabBarVisible, tabBarMounted, chatsAreBlocks, activeTab, showCreateSurface,
    chatListHidden, setSessionCreateOpen, shellTab, focusComposerForUserEntry, openAgentCreateDraftFromContacts, showSessionCreate,
    phoneRootTab, watchParentTab, externalContactId, setPartnersPushed, handleSwitchToChat, settingsSection,
    settingsPane, setSettingsPane, phoneChatPage, activeChatId, leavePhoneChat, shownChatId,
    chatOpenNonce, exitPhoneSessions, watchCreateRequest, watchCreateFromCurrentRoute, watchOpenRequest, addCustomModel,
    setAddCustomModel, setSettingsSection, settingsLinkedRef, exitPhoneLayer, chooseDmContact, setChooseDmContact,
    contactsModal, pageUnderContacts, settingsModalOpen, setSettingsModalOpen, openSettingsSection, openedPhoneApp,
    setOpenedPhoneApp, openChatBlock, setActiveChatId, sessionSlotRef, composerSlotRef, emdashFrameHomeRef,
    scanSeed, cameraPermissionSheetOpen, setCameraPermissionSheetOpen, openScanRoute, handleScan, appDetail,
    clearAppDetail, handleOpenProfileChat, handleReturnToGroup, contactsSwitchToChat, handleOpenGroupChat, contactsOpenGroupChat,
    slotOpenProfileChat, handleOpenSessionpageAgentFile,
  })
}

// ── MainLayout ─────────────────────────────────────────────────────────────────

export function MainLayout({
  user,
  effectsActive = true,
  onShellCommitted,
}: MainLayoutProps) {
  const mobile = useMobileShell()
  const chatList = useActiveChatListedSource()
  // The initial tab is decided here, before the first paint (see InnerLayout): the phone shell has no task tab.
  const [shellTab] = useState(() => createShellTabStore(!platform.capabilities.sessionHost || readMobileShell() ? 'chats' : 'tasks', chatList))
  return (
    <ShellTabContext.Provider value={shellTab}>
    <ContactsProvider active={effectsActive}>
      <DevicesProvider active={effectsActive}>
        <InnerLayout
          user={user}
          effectsActive={effectsActive}
          onShellCommitted={onShellCommitted}
        />
        {/* gugu-dev#181 会话页侧栏「对话」那一格(lib/shellSlots.ts 的 chat-list)和两枚页签上的未读数。
            在 InnerLayout 外面:切 tab 时 InnerLayout 整个重画,这张表不跟着重画。 */}
        {!mobile && platform.capabilities.sessionHost && <ChatListSlotHost />}
      </DevicesProvider>
    </ContactsProvider>
    </ShellTabContext.Provider>
  )
}
