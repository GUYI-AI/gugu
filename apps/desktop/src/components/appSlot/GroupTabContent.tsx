import { fileLanguage } from '@gugu/session-shared/file-language'
import { messageForUser } from '@/lib/userFacingError';
import { toast } from '@renderer/lib/hooks/use-toast'
import { showInChatFolder } from '../chat/showInChatFolder'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { toJS } from 'mobx'
import { observer } from 'mobx-react-lite'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, MoreHorizontal, X } from '@/lib/icons'
import { useAuth } from '../../store/auth'
import { useOnChange } from '../../hooks/useOnChange'
import { declaredMenuCommands, declaredToolbarCommands, runAppCommand } from '../../session/renderer/features/apps/app-commands'
import { appSurfaceStore, appTabTitle } from '../../session/renderer/features/apps/app-surface-store'
import { useInstalledApps } from '../../session/renderer/features/apps/installed-apps'
import type { AppOpenWithDetail } from '../../session/shared/extensions/app-runtime-protocol'
import { displayNameOf, openerAhead, openerChoice } from '../../session/shared/extensions/file-openers'
import { installPackageOf, packageKey, type SharedPackage } from '../appBundle/sharedPackages'
import { sharedAppPackages } from '../appBundle/packageReplicas'
import { useReplica } from '../../lib/replica'
import { folderChatOf } from '../../lib/guguLinks'
import { usePrivateChatFolderChat } from '../../lib/sessionConversation'
import { Unknown } from '../ui/Unknown'
import { marketOffers } from './marketOffers'
import { parseExtensionTabKind, type ExtensionManifest } from '../../session/shared/extensions/manifest'
import type { AppOrigin } from '../../session/shared/extensions/upgrade'
import { availableInstallOffers, type AppInstallOffer, type MarketOffer } from '../appBundle/installOffers'
import { groupUpdateFor } from '@renderer/lib/apps/app-card-state'
import { isInstallRefused } from '../../session/shared/extensions/attachment-install'
import { groupPageSlot, isFolderItem, isWaitingItem, type PanelItem } from '../../session/renderer/features/chats/chat-tabs/chat-panel-item'
import { PageLoading } from '../../lib/loading/PageLoading'
import { closeChatTab, panelFull, replacePanelItem, chatPaneOf, chatTabShown, setPanelFull, showChatOnly } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { refusedLine } from '../appBundle/installedHere'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem } from '../ui/Menu'
import { PaneHeader } from '../ui/Pane'
import { useBackLayer } from '../ui/sheetStack'
import { RightPanelBackButton } from '../chat/RightPanel'
import { platform } from '../../platform'
import { FileHostMark } from './FileHostMark'
import { openFileStorageSettings, useFileHost } from '../../lib/fileHost'
import { AppErrorDetails, AppErrorMark } from './AppErrorMark'
import { appsHere } from './appsHere'
import { HERE_HOST } from './hereHost'
import { MessageFilePreview } from '../chat/MessageFilePreview'
import { useChatFolderName } from '../chat/chatFolderName'
import { AppPeekSlot } from './AppPeekSlot'
import { ClaimedPage } from './ClaimedPage'
import { peekStore } from '../../session/renderer/features/apps/peek-store'
import { appViewStore } from '../../session/renderer/features/apps/app-view-store'
import { reloadAppPage } from '../../session/renderer/features/apps/app-page-unsaved'
import { AppTabPane } from '../../session/renderer/features/apps/app-tab-pane'
import { AppTabToolbar } from '../../session/renderer/features/apps/app-tab-toolbar'
import { PhoneAppFrame } from './PhoneAppFrame'
import { updateUnasked } from './updateUnasked'
import { useSlotMakesWay } from './useSlotMakesWay'
import { rendererLogger } from '../../lib/log'
import { useChatStore } from '../../store/chatContext'
import { appNameOf, enabledApps, rememberedOpener } from './openerChoice'

const log = rendererLogger('app-slot/group')

/**
 * An App that opens a file more specifically than anything installed: one shared in this chat (摩擦单 F15), or one of the
 * market's (161 10-15), even when Workspace already opens the file as JSON.
 */
interface Offer {
  appName: string
  from: AppInstallOffer['from']
}

/**
 * The App not installed here (or only older) that would open this file ahead of every installed one — ranked as a tap
 * ranks (`openerAhead`), over this chat's shared packages and then the market's Apps (one shared in the chat is the
 * group's own: the market's copy of the same App is not offered beside it). An installed App is only offered if newer.
 */
function offerFor(typedName: string, shared: readonly SharedPackage[], market: readonly MarketOffer[] | null, installed: ExtensionManifest[], all: readonly ExtensionManifest[], origins: Readonly<Record<string, AppOrigin>>, locale: string): Offer | null {
  const offers = availableInstallOffers(shared, market, all, origins)
  const best = openerAhead(typedName, installed, offers.map(offer => offer.manifest), 'chat')
  if (!best) return null
  const offer = offers.find(candidate => candidate.manifest.id === best.extensionId)
  return offer ? { appName: appNameOf(best, locale), from: offer.from } : null
}

const PHONE_GROUP_FOLDER_MENU = 'gugu.workspace.phone-folder-menu'

function phoneGroupFolderMenu(mobileGroup: boolean, item: PanelItem) {
  return mobileGroup && isFolderItem(item)
}

/** How many toolbar entries fit beside the title in a slot at its narrowest (360); the rest fold into the menu. */
const INLINE_COMMANDS = 2

interface GroupTabContentProps {
  chatId: string
  tabId: string
  item: PanelItem
  /** In a block, whose strip names the tab (its title, its ×): only a slim row for what belongs to the page. */
  tabbed: boolean
  /**
   * In a window of its own: the main window's App layer cannot draw there, so its page is its own webview here (as a
   * task's App tab in a window), the one left idle in the layer let go — one page running at a time.
   */
  inWindow?: boolean
  mobile: boolean
  visible?: boolean
  onForward?: (message: MessageItem) => void
  /** A page here asked to open a file (a phone frame's `files.openWith`): this tab is its 上一页. */
  onOpenWith: (detail: AppOpenWithDetail, from: string) => void
}

/**
 * What one tab beside a chat shows (真源 §2.4: 群右栏槽位, 主人 09-29): the App's page in this chat, a file in the App that
 * opens it, or — no App claims it — the host's preview.
 *
 * - **Desktop**: the page lives in the session page's resident layer (extension-view-layer.tsx) — one page per App per
 *   group, which never changes group (摩擦单 F48). This element only claims it: the layer lays that page over this box.
 * - **Phone** (no Electron): the App runs right here, in an iframe of this page, which is its host (phoneAppHost.ts) — in
 *   an origin of its own (appOrigin.ts), from the phone's App store.
 *
 * Around the page, the same on both: this group's shared packages and the 「用 X 打开 · 安装」 offer (F15), the update bar
 * (F66), the App's commands, badge and error; 「返回」 to the tab whose page opened this one (owner 10-24).
 */
function usesWorkspaceTextHeader(name: string) {
  const language = fileLanguage(name)
  return /\.txt$/i.test(name) || (language != null && language !== 'markdown' && language !== 'plaintext')
}

export const GroupTabContent = observer(function GroupTabContent({ chatId, tabId, item: tabItem, tabbed, inWindow = false, mobile, visible, onForward, onOpenWith }: GroupTabContentProps) {
  const { t } = useTranslation('messaging')
  // A tab's state is deeply observable; the page, its preview and what either hands on (a message to forward, a file to
  // read) get plain objects, never a proxy that cannot be stored or sent to main. The state is replaced, never edited.
  const item = useMemo(() => toJS(tabItem), [tabItem])
  const slot = groupPageSlot(chatId, tabId)
  const folderName = useChatFolderName()
  const { chats } = useChatStore('chats')
  const chat = chats.find((row) => row.id === chatId)
  // The folder this conversation shows (`folderChatOf`): a topic's source's, an agent's private chat its agent's folder.
  const agentFolder = usePrivateChatFolderChat(chat?.kind === 'dm' ? chatId : null)
  const resourceChat = folderChatOf(chat, () => agentFolder) ?? undefined
  const desktop = platform.kind === 'electron'
  const { user } = useAuth()
  const installedReading = useInstalledApps(HERE_HOST)
  const installed = installedReading.state === 'value' ? installedReading.value : null
  const pane = chatPaneOf(chatId, tabId)
  // 「返回」 goes to the tab whose page opened this one (owner 10-24): its own history, else the page it was opened from.
  // Opened straight from the conversation has none (that is the conversation beside it).
  const openedBy = pane?.openerOf(tabId)
  const backIsPanel = (pane?.navigationOf(tabId)?.index ?? 0) > 0 || (!!openedBy && !(pane!.registry.has(openedBy.kind) && pane!.registry.get(openedBy.kind).conversation))
  // On the phone no strip brings a tab back: at its first page, leaving it closes it, which shows its 上一页.
  const back = () => (pane?.navigationOf(tabId)?.index ?? 0) > 0 || (backIsPanel && !mobile) ? pane?.go(tabId, -1) : closeChatTab(chatId, tabId)
  const close = () => closeChatTab(chatId, tabId)
  // 「在群文件夹中显示」: the chat's folder, at the folder holding this file, the file picked (the folder App's `reveal`).
  const showInFolder = item.itemId ? () => void showInChatFolder(chatId, item.itemId!, tabId)
    .catch((error: unknown) => toast({ title: t('chatArea.filePreview.showInFolderFailed'), description: messageForUser(error), variant: 'destructive' })) : undefined
  const [installingOffer, setInstallingOffer] = useState(false)
  /** Why the offered App did not install, said under the offer: E-05's `refusedLine`, or that it failed. */
  const [offerFailed, setOfferFailed] = useState<string | null>(null)
  /** Under an offer the file's raw content is folded away until asked for: the App to install first, not a screen of JSON. */
  const [rawShown, setRawShown] = useState(false)
  /** The App's error spelled out under the header, when the person asked (摩擦单 F63). */
  const [errorShown, setErrorShown] = useState(false)
  // 摩擦单 F15: the file can be in the group before its App's card; the card's arrival reads the chat again (ExtensionForwardHost).
  const sharedReading = useReplica(sharedAppPackages, appsHere && user?.id ? [chatId] : null)
  const shared = sharedReading.state === 'value' ? sharedReading.value : null
  const typedName = item.kind ? item.typedName ?? null : null
  const marketReading = useReplica(marketOffers, appsHere && typedName ? [] : null)
  // The market unreadable (null): offered from what is shared in this chat only.
  const market = marketReading.state === 'value' ? marketReading.value : null
  const marketKnown = marketReading.state !== 'unknown'
  // Decided once all three are known.
  const offer = useMemo(() => appsHere && typedName && shared && marketKnown && installed
    ? offerFor(typedName, shared, market, enabledApps(installed), installed.manifests, installed.origins, installed.locale) : null,
  [typedName, shared, market, marketKnown, installed])
  useEffect(() => setOfferFailed(null), [typedName, chatId])
  useEffect(() => setRawShown(false), [item.itemId, chatId])
  // Held back until its offer is decided (❌ raw JSON then an offer); a failed read decides "no offer" (❌ held back for good).
  const offerUnknown = appsHere !== null && !!item.kind && !!item.itemId
    && (sharedReading.state === 'unknown' || installedReading.state === 'unknown' || (!!typedName && marketReading.state === 'unknown'))
  /** The open file's raw page folds under an offer for it (not under one for a file nobody here opens). */
  const offerFolds = offer !== null && !rawShown

  // An App installed while a file of its kind is open here takes that file over, in place — from the offer above or from
  // a card in the chat alike (摩擦单 F15, L5 S1): the same tab, now in that App.
  // Only a change of the Apps that are on decides it (❌ the list as the tab opens: the person may have picked another App).
  const enabledHere = installed ? enabledApps(installed).map((manifest) => `${manifest.id}@${manifest.version}`).join(' ') : null
  useOnChange(enabledHere, (before) => {
    const typed = item.typedName
    if (!appsHere || !typed || !item.itemId || !installed || before === null) return
    const choice = openerChoice(typed, enabledApps(installed), 'chat', (key) => rememberedOpener(installed, key))
    if (choice.kind === 'one' && choice.candidate.tabKind !== item.kind) {
      replacePanelItem(chatId, tabId, { kind: choice.candidate.tabKind, itemId: item.itemId, typedName: typed, title: displayNameOf(item.fileName ?? item.title, choice.candidate.suffix), fileName: item.fileName })
    }
  })

  // On the phone the tab is a whole page (#6815): its way out is the top-left back, and the back key is that back.
  useBackLayer(back, mobile)
  // An App took the person to this chat (`gugu.compose`): out from over the chat, so what it pointed at is seen — out of
  // fullscreen, or, when this tab sits in front of the chat's own tab in one strip (a topic's), the chat's tab brought forward.
  useSlotMakesWay(chatId, () => {
    if (mobile) showChatOnly(chatId)
    else if (panelFull(chatId, tabId)) setPanelFull(chatId, tabId, false)
    else if (!chatTabShown(chatId)) showChatOnly(chatId)
  })

  const installOffer = async () => {
    if (!offer || !appsHere) return
    setInstallingOffer(true)
    setOfferFailed(null)
    try {
      // The same install as the card's and the Apps page's: consent in place when it asks for anything (摩擦单 F6).
      const result =
        offer.from.kind === 'shared'
          ? await appsHere.installAttachment({ ...installPackageOf(offer.from.card), chatId })
          : await appsHere.installFromMarket({ ref: { extensionId: offer.from.extensionId, version: offer.from.version }, chatId })
      if (!result.success) {
        log.error({ appName: offer.appName, from: offer.from.kind, error: result.error }, 'the App offered for a file did not install')
        setOfferFailed(messageForUser(result.error))
        return
      }
      if (result.data && isInstallRefused(result.data)) {
        log.info({ appName: offer.appName, reason: result.data.reason }, 'the App offered for a file was refused')
        setOfferFailed(refusedLine(result.data))
        return
      }
    } catch (error) {
      log.error({ error }, 'the App offered for a file did not install')
      setOfferFailed(messageForUser(error))
    } finally {
      setInstallingOffer(false)
    }
  }

  const kind = item.kind
  // 摩擦单 F66 (S17): the App on screen is older here than a package of it shared in this group. From its publisher and
  // asking nothing new, it updates itself (`updateUnasked`) and the page reloads in place; otherwise — it asks for more,
  // or someone else sent it — a bar under the header says so, never in the way, and one click asks the person.
  const shownApp = kind ? parseExtensionTabKind(kind)?.extensionId ?? null : null
  // #7050 左栏「退出」了这里开着的 App:它的这一枚跟着关掉。
  // Only the turn to quit closes it (❌ quit as it opens: main takes the quit back when its page is asked for).
  const shownQuit = shownApp && installed ? installed.quit.includes(shownApp) : null
  useOnChange(shownQuit, (before) => { if (shownQuit === true && before === false) closeChatTab(chatId, tabId) })
  const sharedHere = shownApp && shared ? shared.find((pkg) => pkg.appId === shownApp) : undefined
  const shownVersion = shownApp && installed ? installed.manifestFor(shownApp)?.version : undefined
  const update =
    appsHere && shownApp && sharedHere && installed
      ? groupUpdateFor(shownVersion === undefined ? null : { version: shownVersion, origin: installed.origins[shownApp] }, sharedHere)
      : null
  /** What the update without a click came to, for which package (`installed` false: refused — the bar asks the person). */
  const [held, setHeld] = useState<{ key: string; installed: boolean } | null>(null)
  const updateKey = update ? packageKey(update.card) : null
  useEffect(() => {
    if (!update || !updateKey) return undefined
    let live = true
    void updateUnasked(installPackageOf(update.card)).then((installed) => live && setHeld({ key: updateKey, installed }))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- updateKey is the package's identity
  }, [updateKey])
  /** The bar's place is held from the first frame an update is known (PLAN-REVIEW §3: it never pushes the page down later). */
  const updateAsk = update && held?.key === updateKey ? (held.installed ? null : 'ask') : update ? 'deciding' : null
  const [updating, setUpdating] = useState(false)
  /** Why the bar's update did not go in, said under it: E-05's `refusedLine`, or that it failed. */
  const [updateFailed, setUpdateFailed] = useState<string | null>(null)
  const installUpdate = async (pkg: SharedPackage) => {
    if (!appsHere) return
    setUpdating(true)
    setUpdateFailed(null)
    try {
      const result = await appsHere.installAttachment({ ...installPackageOf(pkg.card), chatId })
      if (!result.success || !result.data) {
        log.error({ package: packageKey(pkg.card), error: result.error }, "the group's App update did not install")
        setUpdateFailed(messageForUser(result.error))
      } else if (isInstallRefused(result.data)) {
        log.info({ package: packageKey(pkg.card), reason: result.data.reason }, "the group's App update was refused")
        setUpdateFailed(refusedLine(result.data))
      }
    } catch (error) {
      log.error({ error }, "the group's App update did not install")
      setUpdateFailed(messageForUser(error))
    } finally {
      setUpdating(false)
    }
  }
  /** The phone's visible frame takes commands itself (set by it). */
  const frameCommand = useRef<((commandId: string) => void) | null>(null)
  const runCommand = (commandId: string) => {
    // On the desktop the page drawing this tab is found as a task tab's is (the layer notes its webContents under the slot).
    if (desktop) runAppCommand(null, slot, commandId)
    else {
      frameCommand.current?.(commandId)
    }
  }
  // The phone's page header draws them; in a strip the task's command bar does, in a window the page's own pane (ExtensionTabPane).
  const toolbar = kind && !inWindow ? declaredToolbarCommands(kind) : []
  const usesPhoneTextHeader = (value: PanelItem) => mobile && chat?.kind === 'group' && value.kind === 'workspace.file'
    && !!value.itemId && usesWorkspaceTextHeader(value.fileName ?? value.title)
  const phoneTextHeader = usesPhoneTextHeader(item)
  const phoneFolder = mobile && isFolderItem(item)
  const usesFolderMenu = (value: PanelItem) => phoneGroupFolderMenu(mobile && chat?.kind === 'group', value)
  const inlineCount = phoneFolder ? 0 : INLINE_COMMANDS
  const inline = toolbar.slice(0, inlineCount)
  const folded = [...toolbar.slice(inlineCount), ...(kind && !inWindow ? declaredMenuCommands(kind) : [])]
  const shown = appSurfaceStore.said(null, slot)
  const windowApp = inWindow && kind ? parseExtensionTabKind(kind)?.extensionId ?? null : null
  useEffect(() => {
    if (windowApp && kind && !item.itemId) appViewStore.forgetIdle(kind)
  }, [windowApp, kind, item.itemId])
  // A session opened beside the page needs the room: the tab fills the block while it is up, and back after (170 10-19 ③).
  const peekingSession = peekStore.of(null, slot)?.kind === 'session'
  const widenedFor = useRef(false)
  useEffect(() => {
    if (!tabbed || mobile) return
    if (peekingSession && !panelFull(chatId, tabId)) {
      widenedFor.current = true
      setPanelFull(chatId, tabId, true)
    } else if (!peekingSession && widenedFor.current) {
      widenedFor.current = false
      if (panelFull(chatId, tabId)) setPanelFull(chatId, tabId, false)
    }
  }, [peekingSession, tabbed, mobile, chatId, tabId])
  const heading = appTabTitle(shown, isFolderItem(item) ? folderName : kind ? installed?.tabTitle(kind) ?? item.title : item.title, item.itemId && installed && !installed.isChatFile(item.kind, item.fileName) ? { name: item.title, path: item.fileName ?? item.title } : undefined)
  const badge = shown.badge
  const hasBadge = badge !== null && badge !== ''
  const fileHost = useFileHost(item.itemId && !isFolderItem(item) ? item.itemId : null)
  const appError = shown.error
  const backButton = backIsPanel ? (
    <IconButton size={mobile ? 'lg' : 'sm'} data-testid="group-app-slot-back" data-phone-page-back={mobile ? '' : undefined} onClick={back} aria-label={t('chatArea.openWith.back')}>
      <ChevronLeft />
    </IconButton>
  ) : null
  const closeButton = <IconButton size={mobile ? 'lg' : 'sm'} data-testid="group-app-slot-close" onClick={close} aria-label={t('common.close')}><X /></IconButton>
  const commands = (
    <>
      {usesFolderMenu(item) && <IconButton size="lg" aria-haspopup="menu" data-testid="group-folder-tools" aria-label={t('chatArea.openWith.more')}
        onClick={() => runCommand(PHONE_GROUP_FOLDER_MENU)}><MoreHorizontal /></IconButton>}
      {inline.map((command) => (
        <Button key={command.id} size="sm" variant="ghost" data-command={command.id} onClick={() => runCommand(command.id)}>
          {command.title}
        </Button>
      ))}
      {folded.length > 0 || fileHost ? (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger className="gg-ghost" data-phone-header-round={mobile ? '' : undefined} data-testid="group-app-slot-more" aria-label={t('chatArea.openWith.more')}>
            <MoreHorizontal size={16} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            {folded.map((command) => (
              <MenuItem key={command.id} onClick={() => runCommand(command.id)}>{command.title}</MenuItem>
            ))}
            {fileHost ? <MenuItem onClick={openFileStorageSettings}>{t('fileStoredOn.settings')}</MenuItem> : null}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      ) : null}
    </>
  )
  const marks = (
    <>
      {fileHost ? <FileHostMark host={fileHost} /> : null}
      {hasBadge ? <Chip data-testid="group-app-slot-badge">{badge}</Chip> : null}
      {appError ? <AppErrorMark error={appError} onToggle={() => setErrorShown((open) => !open)} testId="group-app-slot-error" /> : null}
    </>
  )
  const history = pane?.navigationOf(tabId)
  const opener = pane?.openerOf(tabId)
  const backToConversation = (history?.index ?? 0) === 0 && !!opener && pane!.registry.has(opener.kind) && pane!.registry.get(opener.kind).conversation === true
  const navigation = { canBack: !!pane?.canGo(tabId, -1), canForward: !!history && history.index < history.pages.length - 1, backToConversation }
  const frames = (history?.pages ?? [{ kind: 'chat-panel', state: item }]).slice(0, (history?.index ?? 0) + 1).flatMap((page, index) => {
    const current = index === (history?.index ?? 0)
    const value = current ? item : page.state as PanelItem
    return page.kind === 'chat-panel' && value.kind && (!current || (!offerUnknown && !offerFolds))
      ? [{ item: value, index, current }] : []
  })
  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col" data-testid="group-app-slot" data-app-kind={kind} data-chat-tab={tabId}>
      {/* 页签里(owner 10-26 选 A):页签就是标题、×、角标和出错,最大化长在页签上;App 声明的按钮同任务页一条(没声明就没有这一行)。 */}
      {item.preview || phoneTextHeader ? null : tabbed ? (kind && !inWindow ? <AppTabToolbar tabKind={kind} sessionId={null} tabId={slot} /> : null) : <PaneHeader
        title={<span title={heading.tooltip}>{heading.label}</span>}
        titleLevel={phoneFolder ? 'panel' : undefined}
        className={phoneFolder ? 'gg-phone-file-head gg-phone-folder-head' : undefined}
        data-phone-header-row={mobile ? '' : undefined}
        divider={!phoneFolder}
        // 手机上是一整页:页头和别的手机页同一档(peek 盖上来时也是这一档,一个页头)。
        {...(mobile ? { mobile: true } : {})}
        leading={backButton ?? (mobile ? <RightPanelBackButton onBack={back} /> : undefined)}
        actions={
          <>
            {commands}
            {mobile ? null : closeButton}
          </>
        }
      >
        {marks}
      </PaneHeader>}
      {appError && errorShown ? <AppErrorDetails error={appError} testId="group-app-slot-error-details" onReload={() => void reloadAppPage(null, slot, item.fileName ?? undefined)} /> : null}
      {update && updateAsk === 'deciding' ? (
        <div className="flex items-center gap-2 border-b border-[var(--border)] !px-3 !py-1 text-[length:var(--font-caption)]" data-testid="group-app-slot-update-deciding">
          <Unknown className="h-[var(--control-h-sm)] w-48" />
        </div>
      ) : null}
      {update && updateAsk === 'ask' ? (
        <div
          className="flex items-center gap-2 border-b border-[var(--border)] !px-3 !py-1 text-[length:var(--font-caption)] text-[var(--text-secondary)]"
          data-testid="group-app-slot-update"
          data-version={update.manifest.version}
        >
          <span className="min-w-0 flex-1 truncate">{t('chatArea.openWith.updateHere', { version: update.manifest.version })}</span>
          <Button size="sm" variant="ghost" data-testid="group-app-slot-update-install" disabled={updating} onClick={() => void installUpdate(update)}>
            {t('chatArea.openWith.update')}
          </Button>
        </div>
      ) : null}
      {update && updateAsk === 'ask' && updateFailed ? (
        <div className="border-b border-[var(--border)] !px-3 !py-1 text-[length:var(--font-caption)] text-[var(--danger-fg)]" data-testid="group-app-slot-update-failed">
          {t('chatArea.openWith.installFailed')}<br />{updateFailed}
        </div>
      ) : null}
      {offer ? (
        <div className="flex flex-col items-start gap-2 border-b border-[var(--border)] !p-4" data-testid="group-app-slot-offer" data-offer-from={offer.from.kind}>
          <div className="text-[length:var(--font-body)] font-semibold text-[var(--fg)]">{t('chatArea.openWith.offer', { name: offer.appName })}</div>
          <div className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">
            {t('chatArea.openWith.offerWhy', { name: offer.appName })}
            {offer.from.kind === 'market' ? ' ' + t('chatArea.openWith.offerFromMarket') : null}
          </div>
          {offerFailed ? (
            <div className="text-[length:var(--font-caption)] text-[var(--danger-fg)]" data-testid="group-app-slot-offer-failed">
              {t('chatArea.openWith.installFailed')}<br />{offerFailed}
            </div>
          ) : null}
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" data-testid="group-app-slot-offer-install" disabled={installingOffer} onClick={() => void installOffer()}>
              {t('chatArea.openWith.install')}
            </Button>
            <Button size="sm" variant="ghost" data-testid="group-app-slot-offer-raw" onClick={() => setRawShown((open) => !open)}>
              {rawShown ? t('chatArea.openWith.hideRaw') : t('chatArea.openWith.showRaw')}
            </Button>
          </div>
        </div>
      ) : null}
      {/* What the page on screen opens beside it (G1): over it here, the page kept for the way back. */}
      <AppPeekSlot sessionId={null} tabId={slot} chatId={chatId} narrow={mobile}>
        {/* A file asked for, its host not answered yet: the page waits. */}
        {isWaitingItem(item) ? <div className="relative min-h-0 flex-1" data-testid="group-app-slot-opening"><PageLoading /></div> : null}
        {item.preview && (!mobile || visible !== false) ? <MessageFilePreview fill chatId={chatId} tabbed={tabbed} mobile={mobile} message={item.message} onForward={onForward} {...(desktop ? { onShowInFolder: showInFolder } : {})} file={{ ...item.preview, fileName: item.fileName ?? item.title }} onBack={mobile || backIsPanel ? back : undefined} onClose={close} /> : null}
        {desktop ? item.preview || !kind ? null : (
          offerUnknown || offerFolds ? (
            <div className="min-h-0 flex-1" data-testid="group-app-slot-raw-folded" />
          ) : windowApp ? (
            <div className="min-h-0 flex-1"><AppTabPane extensionId={windowApp} tabKind={kind} sessionId={null} tabId={slot} chatId={chatId} resourceChat={resourceChat} navigation={navigation} viewState={history?.pages[history.index]?.viewState} {...(item.itemId ? { itemId: item.itemId } : {})} /></div>
          ) : (
            <ClaimedPage slotId={slot} chatId={chatId} resourceChat={resourceChat} kind={kind} itemId={item.itemId} takeOpening={item.takeOpening} viewState={history?.pages[history.index]?.viewState} navigation={navigation} />
          )
        ) : (
          <>
            {/* Under an offer the file's raw page waits, as on the desktop: the App to install first (摩擦单 F15). */}
            {offerUnknown || offerFolds ? <div className="min-h-0 flex-1" data-testid="group-app-slot-raw-folded" /> : null}
            {/* What 「返回」 reaches stays as it was, hidden (G2) — a frame, unlike a desktop page, is not kept elsewhere. */}
            {frames.map((entry) => {
              const ownHeader = usesPhoneTextHeader(entry.item)
              const viewState = history?.pages[entry.index]?.viewState
              return <PhoneAppFrame
                key={groupPageSlot(chatId, tabId, entry.index)}
                chatId={chatId}
                kind={entry.item.kind!}
                itemId={entry.item.itemId}
                hidden={!entry.current}
                viewState={ownHeader ? { ...viewState, phoneChatFilePreview: true } : usesFolderMenu(entry.item) ? { ...viewState, phoneGroupFolderMenu: true } : viewState}
                navigation={entry.current ? { ...navigation, canBack: ownHeader || navigation.canBack } : { canBack: false, canForward: false }}
                onNavigate={async (delta) => {
                  if (!entry.current || !pane) return false
                  if (ownHeader && delta === -1 && !pane.canGo(tabId, -1)) {
                    back()
                    return true
                  }
                  return pane.go(tabId, delta)
                }}
                onOpenWith={(detail) => onOpenWith(detail, tabId)}
                tabId={groupPageSlot(chatId, tabId, entry.index)}
                commandRef={entry.current ? frameCommand : undefined}
                testId="group-app-frame"
                missingTestId="group-app-slot-missing"
              />
            })}
          </>
        )}
      </AppPeekSlot>
    </div>
  )
})
