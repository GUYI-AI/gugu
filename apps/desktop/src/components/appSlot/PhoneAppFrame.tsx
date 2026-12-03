import { followLink, openLinkTarget } from '../../lib/guguLinks'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { readMemberRosterRevision, readRenamedMembers, readWorkspaceChanges } from '../../lib/accountRevisionCoordinator'
import { appSurfaceStore } from '../../session/renderer/features/apps/app-surface-store'
import { PHONE_HOST, useInstalledApps } from '../../session/renderer/features/apps/installed-apps'
import {
  APP_SESSION_FRAME_NAME,
  APP_SHOW_SESSION_EVENT,
  type AppOpenWithDetail,
  type AppShowMessageDetail,
  type AppShowSessionDetail,
} from '../../session/shared/extensions/app-runtime-protocol'
import type { ExtensionCapability } from '../../session/shared/extensions/manifest'
import { appProgramNotifiedChannel } from '../../session/shared/extensions/marketEvents'
import { listedSession, liveDeviceSessions } from '../../session/renderer/lib/remote-sessions/session-directory'
import { useChatStore, type ChatContextValue } from '../../store/chatContext'
import { useDevicesStore } from '../../store/devicesContext'
import { useTheme } from '../../store/theme'
import { useAuth } from '../../store/auth'
import { hostAppFrame, type PhoneAppBinding } from './phoneAppHost'
import { phoneApps } from './phoneApps'
import { RefreshFailed } from '../ui/RefreshFailed'
import type { SessionpageOpenedFileChunk, SessionpageOpenedFileReadRequest } from '@gugu/session-core/session-record/contract'
import { peekStore } from '../../session/renderer/features/apps/peek-store'
import { Button } from '../ui/Button'
import { PageLoading } from '../../lib/loading/PageLoading'
import { useBackLayer } from '../ui/sheetStack'

const OpenedFilePreview = lazy(() => import('../session-watch/opened-file-preview').then((m) => ({ default: m.OpenedFilePreview })))

/** The App a frame draws: its page, what it may do, and the version — a new one reloads the frame in place (摩擦单 F66). */
interface FramedPage {
  src: string
  version: string
  capabilities: readonly ExtensionCapability[]
}

interface PhoneAppFrameProps {
  kind: string
  /** The slot it is drawn in: what the page says about itself is kept by it. */
  tabId: string
  viewState?: Record<string, unknown>
  navigation?: { canBack: boolean; canForward: boolean; backToConversation?: boolean }
  onNavigate?: (delta: -1 | 1) => Promise<boolean>
  chatId: string | null
  /** Made for that file: keeps it for life (the slot keys the frame so). */
  itemId?: string
  widget?: PhoneAppBinding['widget']
  /** owner 10-16 The session it is drawn in, on one of the person's computers: its context, and where its program runs. */
  session?: NonNullable<PhoneAppBinding['session']>
  /** Under a file opened over it: kept running, as it was, for the way back. */
  hidden?: boolean
  onOpenWith: (detail: AppOpenWithDetail) => void
  /** Set while this frame is the one on screen: the slot's toolbar / menu reach it through this. */
  commandRef?: { current: ((commandId: string) => void) | null }
  testId: string
  missingTestId: string
  /** Over the frame until its document has painted (a widget brings its own); the loading mark by default. */
  placeholder?: ReactNode
}

/**
 * One App frame on the phone, wherever it is drawn — a chat's tab (GroupTabContent), a session's tab, an App's own page
 * (SessionAppFrame): one host, one set of what it hears, so a page answers the same in each.
 *
 * The App is what the phone's App store has installed now (`installedExtensions('phone')`): updated, the frame reloads on the
 * new version; uninstalled, it goes — its host with it, and the grants it held with the file service. Its page comes
 * from the App's own origin (`phoneApps.pageUrl`, appOrigin.ts), never the gugu page's own: that is why
 * `allow-same-origin` is safe here — the App gets its own storage, and still cannot reach this page.
 */
export function PhoneAppFrame({
  kind,
  tabId,
  viewState,
  navigation,
  onNavigate,
  chatId,
  itemId,
  widget,
  session,
  hidden = false,
  onOpenWith,
  commandRef,
  testId,
  missingTestId,
  placeholder = <PageLoading />,
}: PhoneAppFrameProps) {
  const appId = kind.split('.')[0] ?? kind
  const tabName = kind.slice(appId.length + 1)
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const navigateRef = useRef(onNavigate)
  navigateRef.current = onNavigate
  const hostRef = useRef<PhoneFrameHost | null>(null)
  const [workingCopy, setWorkingCopy] = useState<WorkingCopyPreview | null>(null)
  const onOpenWithRef = useRef(onOpenWith)
  onOpenWithRef.current = onOpenWith
  // The person's computers, as the task tab lists them: `showSession` opens a row of that list.
  const { devices } = useDevicesStore()
  const devicesRef = useRef(devices)
  devicesRef.current = devices
  const [loaded, setLoaded] = useState<string | null>(null)
  // The App holds a Back step of its own (a folder it is in, `navigation.onBack`): the back key goes there first, as to a sheet
  // over the page; let go (at its top), the page's own back takes it again. A page kept hidden under a later one holds
  // nothing, nor one with a file open over it (the preview's own back closes that first).
  const [backClaimed, setBackClaimed] = useState(false)
  useBackLayer(() => hostRef.current?.back(), backClaimed && !hidden && !workingCopy)
  const { theme } = useTheme()
  const { user } = useAuth()
  const guguNumber = user ? user.gugu_number ?? null : undefined
  const { i18n } = useTranslation()
  const { t } = useTranslation('messaging')
  const { subscribeAccountRevision } = useChatStore('subscribeAccountRevision')

  const { installed, app, missing } = usePhoneAppPage(appId, tabName)

  // What the host is told about where it is; read when the host starts and on every change.
  const bindingRef = useRef<PhoneFrameBinding>({ extensionId: appId, tabId, tabName, chatId, locale: i18n.language, themeMode: 'light' })
  bindingRef.current = {
    extensionId: appId,
    tabId,
    viewState,
    navigation,
    tabName,
    chatId,
    ...(session ? { session } : {}),
    ...(itemId ? { itemId } : {}),
    ...(widget ? { widget } : {}),
    locale: i18n.language,
    themeMode: theme === 'dark' ? 'dark' : 'light',
    ...(guguNumber !== undefined ? { guguNumber } : {}),
  }
  const deviceId = session?.deviceId

  usePhoneAppHosting({
    app, deviceId, extensionId: appId, frameRef, hostRef, bindingRef, navigateRef, devicesRef, onOpenWithRef,
    setBackClaimed, setWorkingCopy, setLoaded,
  })

  usePhoneAppCommands(app, commandRef, hostRef)

  useEffect(() => {
    if (app) hostRef.current?.update({ ...bindingRef.current, capabilities: app.capabilities })
  }, [app, chatId, itemId, theme, i18n.language, session?.online, guguNumber])

  usePhoneAppRevisions(chatId, hostRef, subscribeAccountRevision)

  // Uninstalled, or switched off (161 10-16: the phone has switches now) while its page was what was drawn here: said in
  // the sentence the desktop says it — not a blank page.
  if (missing) {
    return (
      <div hidden={hidden} className="min-h-0 flex-1" data-testid={missingTestId}>
        <p className="!p-4 text-[length:var(--font-body)] text-[var(--text-secondary)]">{t('chatArea.openWith.unavailable')}</p>
        <div className="!px-4">
          <Button variant="secondary" data-testid="phone-app-missing-apps" onClick={() => void followLink({ kind: 'app-detail', extensionId: appId })}>{t('chatArea.openWith.goToApps')}</Button>
        </div>
      </div>
    )
  }
  if (installed.state === 'error') {
    return <div hidden={hidden} className="min-h-0 flex-1 p-4"><RefreshFailed reading={installed} /></div>
  }
  if (!app) return <div hidden={hidden} className="relative min-h-0 flex-1">{placeholder}</div>
  return renderHostedPhoneApp({
    app, extensionId: appId, hidden, workingCopy, session, devicesRef, frameRef, itemId, testId, loaded, placeholder,
  })
}

type PhoneFrameHost = ReturnType<typeof hostAppFrame>
type PhoneFrameBinding = Omit<PhoneAppBinding, 'capabilities'>
type WorkingCopyPreview = {
  path: string
  readFileChunk: (input: SessionpageOpenedFileReadRequest) => Promise<SessionpageOpenedFileChunk>
}

function renderHostedPhoneApp({
  app, extensionId: appId, hidden, workingCopy, session, devicesRef, frameRef, itemId, testId, loaded, placeholder,
}: Pick<PhoneAppFrameProps, 'session' | 'itemId' | 'testId'> & {
  app: FramedPage
  extensionId: string
  hidden: boolean
  workingCopy: WorkingCopyPreview | null
  devicesRef: RefObject<ReturnType<typeof useDevicesStore>['devices']>
  frameRef: RefObject<HTMLIFrameElement | null>
  loaded: string | null
  placeholder: ReactNode
}) {
  const documentKey = `${app.version}:${app.src}`
  return (
    // The frame stays visible under its placeholder: a hidden iframe gets no first paint at all (measured, Chromium).
    <div hidden={hidden} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {workingCopy ? <Suspense fallback={null}><OpenedFilePreview
        {...workingCopy} deviceId={session?.deviceId ?? ''} sessionId={session?.id ?? ''}
        // A working copy is its session's file: its cite goes into that session's composer, the session brought up — the
        // conversation its page belongs to (file-selection.ts `selectionConversationOf`).
        onQuote={(text) => {
          const listed = listedSession(devicesRef.current, liveDeviceSessions(), session?.id ?? '')
          if ('row' in listed) window.dispatchEvent(new CustomEvent<AppShowSessionDetail>(APP_SHOW_SESSION_EVENT, { detail: { ...listed.row, draft: { text } } }))
        }}
      /></Suspense> : null}
      <iframe
        // Another version or another account is another document: a new frame, and a new host for it.
        key={documentKey}
        ref={frameRef}
        title={appId}
        // Tells the page's runtime it is in a session: its program calls go to that computer (framed-host.ts).
        {...(session ? { name: APP_SESSION_FRAME_NAME } : {})}
        // Its own origin (appOrigin.ts), never this page's: storage of its own, and still no way to this page or its
        // credentials — it reaches gugu through its host alone. No popups or top navigation. Forms submit as on the desktop: the
        // page's own submit handler runs, and a form that would go somewhere is stopped by the App's CSP (`form-action 'none'`).
        sandbox="allow-scripts allow-same-origin allow-forms"
        // A video's own fullscreen button, as the desktop's App tab allows it (embedded-page-permissions.ts).
        allow="fullscreen"
        src={app.src}
        className="min-h-0 w-full flex-1 border-0"
        data-testid={testId}
        data-app-item={itemId}
        data-app-version={app.version}
      />
      {loaded !== documentKey ? placeholder : null}
    </div>
  )
}

function usePhoneAppPage(appId: string, tabName: string) {
  // The App as installed here now, and where its page is (a new version is another page): a derivation of the reading.
  const installed = useInstalledApps(PHONE_HOST)
  const manifest = installed.state === 'value' && installed.value.isEnabled(appId) ? installed.value.manifestFor(appId) : undefined
  const tab = manifest?.contributes.tabs.find((candidate) => candidate.name === tabName)
  // A tab with no page of its own (or one gugu draws itself) has nothing to put here.
  const entry = manifest && !tab?.hostPage ? tab?.entry ?? manifest.entry : undefined
  const page: FramedPage | null = manifest && entry ? { src: phoneApps.pageUrl(appId, entry), version: manifest.version, capabilities: manifest.permissions?.capabilities ?? [] } : null
  const pageKey = page ? JSON.stringify(page) : null
  // One page object per page (the frame is hosted again only when the page itself changes, ❌ at every list the store tells).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pageKey is the page's identity
  const app = useMemo(() => page, [pageKey])
  /** Read, and not here (or no page of its own): the way to the App page. Unknown or unreadable is not "missing". */
  const missing = installed.state === 'value' && !app
  return { installed, app, missing }
}

type PhoneAppHostingInputs = {
  app: FramedPage | null
  deviceId: string | undefined
  extensionId: string
  frameRef: RefObject<HTMLIFrameElement | null>
  hostRef: RefObject<PhoneFrameHost | null>
  bindingRef: RefObject<PhoneFrameBinding>
  navigateRef: RefObject<PhoneAppFrameProps['onNavigate']>
  onOpenWithRef: RefObject<PhoneAppFrameProps['onOpenWith']>
  devicesRef: RefObject<ReturnType<typeof useDevicesStore>['devices']>
  setBackClaimed: (claimed: boolean) => void
  setWorkingCopy: (workingCopy: WorkingCopyPreview) => void
  setLoaded: (key: string) => void
}

function usePhoneAppHosting({
  app, deviceId, extensionId: appId, frameRef, hostRef, bindingRef, navigateRef, devicesRef, onOpenWithRef,
  setBackClaimed, setWorkingCopy, setLoaded,
}: PhoneAppHostingInputs) {
  useEffect(() => {
    const frame = frameRef.current
    if (!frame || !app) return undefined
    const host = hostAppFrame(
      frame,
      { ...bindingRef.current, capabilities: app.capabilities },
      createPhoneFrameHooks(app, {
        bindingRef, navigateRef, devicesRef, onOpenWithRef, setBackClaimed, setWorkingCopy, setLoaded,
      }),
    )
    hostRef.current = host
    const stopProgramNotifications = subscribeToPhoneAppProgram(deviceId, appId, host)
    return () => {
      stopProgramNotifications()
      hostRef.current = null
      host.dispose()
      setBackClaimed(false)
    }
  }, [
    app, deviceId, appId, frameRef, hostRef, bindingRef, navigateRef, devicesRef, onOpenWithRef,
    setBackClaimed, setWorkingCopy, setLoaded,
  ])
}

function createPhoneFrameHooks(
  app: FramedPage,
  { bindingRef, navigateRef, devicesRef, onOpenWithRef, setBackClaimed, setWorkingCopy, setLoaded }:
    Omit<PhoneAppHostingInputs, 'app' | 'deviceId' | 'extensionId' | 'frameRef' | 'hostRef'>,
): Parameters<typeof hostAppFrame>[2] {
  return {
    showMessage: async (detail: AppShowMessageDetail) => { await openLinkTarget({ kind: 'chat', chatId: detail.chatId, messageId: detail.messageId }) },
    showSession: (sessionId, peek) => {
      const listed = listedSession(devicesRef.current, liveDeviceSessions(), sessionId)
      if (!('row' in listed)) return listed
      // Beside the page (G1): its timeline over this frame; else the task tab opens its row.
      if (peek) peekStore.open(null, bindingRef.current.tabId, { kind: 'session', sessionId, projectId: listed.row.session.projectId, deviceId: listed.row.deviceId })
      else followLink({ kind: 'session', sessionId, deviceId: listed.row.deviceId })
      return { shown: true }
    },
    navigate: (delta) => navigateRef.current?.(delta) ?? Promise.resolve(false),
    claimBack: setBackClaimed,
    // Where this page is drawn goes with it: the file shows there when that chat shows its folder (`chatShowingFile`).
    openWith: (detail) => onOpenWithRef.current(bindingRef.current.chatId ? { ...detail, askedIn: bindingRef.current.chatId } : detail),
    openWorkingCopy: (path, read) => setWorkingCopy({ path, readFileChunk: ({ offset, length }) => read(offset, length) }),
    // The slot this frame is in draws it (AppPeekSlot), as main's peek on the desktop.
    peek: (target) => peekStore.open(null, bindingRef.current.tabId, target),
    // The phone's host is this page: what the App says about itself goes where main's relay puts it on the desktop.
    chrome: (next) => appSurfaceStore.say(null, bindingRef.current.tabId, next),
    // Its first paint, not the frame's `load`: a preloaded page loads off screen and may not have drawn yet when it comes in.
    painted: () => setLoaded(`${app.version}:${app.src}`),
  }
}

function subscribeToPhoneAppProgram(deviceId: string | undefined, appId: string, host: PhoneFrameHost): () => void {
  // In a session, what the program on that computer sends comes through its window; only this App's. Imported only
  // then: the session page's connections are not a chat's panel's to load.
  let off: () => void = () => undefined
  let gone = false
  if (deviceId) {
    void import('../session-watch/sessionpage-rpc').then(({ onMachineChannel }) => {
      if (gone) return
      off = onMachineChannel(deviceId, appProgramNotifiedChannel.name, (data) => {
        const notification = data as { extensionId?: string; server?: string; method?: string; params?: unknown } | null
        if (notification?.extensionId !== appId || typeof notification.server !== 'string' || typeof notification.method !== 'string') return
        host.programNotified({ server: notification.server, method: notification.method, ...(notification.params === undefined ? {} : { params: notification.params }) })
      })
    })
  }
  return () => {
    gone = true
    off()
  }
}

function usePhoneAppCommands(app: FramedPage | null, commandRef: PhoneAppFrameProps['commandRef'], hostRef: RefObject<PhoneFrameHost | null>) {
  // The frame on screen takes the slot header's toolbar / menu commands.
  useEffect(() => {
    if (!commandRef || !app) return undefined
    const take = (commandId: string) => hostRef.current?.command(commandId)
    commandRef.current = take
    return () => {
      if (commandRef.current === take) commandRef.current = null
    }
  }, [app, commandRef, hostRef])
}

function usePhoneAppRevisions(
  chatId: string | null,
  hostRef: RefObject<PhoneFrameHost | null>,
  subscribeAccountRevision: ChatContextValue['subscribeAccountRevision'],
) {
  // Chats' files changed (the account revision bus names them, #7257): the App hears about the ones it asked about
  // (files.onChanged) — the host reads them; not awaited here, as on the desktop (useAppWorkspaceRevisions).
  useEffect(
    () =>
      subscribeAccountRevision('workspace_changed', (operations) => {
        const changes = readWorkspaceChanges(operations.map((operation) => operation.payload))
        if (changes.length > 0) void hostRef.current?.filesChanged(changes)
        // Skipped revisions name no file or member: the page reads its files and members again.
      }, () => hostRef.current?.revisionsSkipped()),
    [hostRef, subscribeAccountRevision],
  )
  // A row of its chat's members changed: the App's context says who is in the chat (摩擦单 F36) — told when that moved
  // who is there (`rosterMoved`, in the host). A frame in no chat has no members to hear about.
  useEffect(() => {
    if (!chatId) return undefined
    return subscribeAccountRevision('chat_members_changed', (operations) => {
      const changes = operations.map((operation) => readMemberRosterRevision(operation.payload)).filter((change) => change.chatId === chatId)
      if (changes.length > 0) hostRef.current?.membersChanged(changes)
    }, () => undefined) // the workspace_changed resync above reads the members again
  }, [chatId, hostRef, subscribeAccountRevision])
  // A name or face is the person's, not a member row's: no chat_members_changed comes for it (`MemberChange.renamed`).
  useEffect(() => {
    if (!chatId) return undefined
    return subscribeAccountRevision('agent_changed', (operations) => {
      const renamed = readRenamedMembers(operations.map((operation) => operation.payload))
      if (renamed.length > 0) hostRef.current?.membersChanged(renamed.map((memberId) => ({ memberId, left: false, renamed: true })))
    }, () => undefined) // the workspace_changed resync reads the members again
  }, [chatId, hostRef, subscribeAccountRevision])
}
