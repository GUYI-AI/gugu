import { SupportProvider } from './features/support/SupportProvider'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { useBrand } from './lib/brand-react'
import { LoginPage } from './pages/LoginPage'
import { authCallbacks, startAuthCallbackRouting } from './lib/authCallbacks'
import { ReferralLinkPrompt } from './components/referralPreview/ReferralLinkPrompt'
import { watchReferralLinks } from './lib/referral'
import { googleLogin } from './lib/googleLogin'
import { LoginMethodChangeNotice } from './components/LoginMethodChangeNotice'
import { MainLayout } from './layouts/MainLayout'
import { type AuthUser } from './store/auth'
import { AuthProvider } from './components/AuthProvider'
import { ChatProvider } from './store/chat'
import { setPresenceBusContext } from './lib/agentPresenceStore'
import { ToastProvider } from './components/Toast'
import { InviteConfirmHost } from './components/InviteConfirmHost'
import { Tooltip } from './components/ui/Tooltip'
import { ShareIntakeHost } from './mobile/share-intake/ShareIntakeHost'
import { AgentStatusFeedBridge } from './components/AgentStatusFeedBridge'
import { ImagePreviewProvider } from './components/ImagePreviewProvider'
import { ComposerLinkNames } from './components/chat/ComposerLinkNames'
import { AndroidChatBackgroundWatch } from './mobile/AndroidChatBackgroundWatch'
import { FullScreenLoader } from './components/FullScreenLoader'
import { PageWait } from './lib/loading/PageWait'
import { AgentInstallHost } from './components/firstRun/AgentInstallHost'
import { FirstRunGate } from './components/firstRun/FirstRunGate'
import { ShellErrorBoundary } from './components/ShellErrorBoundary'
import { ViewStateGate } from './components/ViewStateGate'
import { ReleaseNotesOpener } from './components/ReleaseNotesOpener'
import { WindowCallCapsule } from '@renderer/features/sessions/voice-call/window-call-capsule'
import { AppModalHost } from './components/appModal/AppModalHost'
import { ContentContextMenuHost } from './components/ContentContextMenuHost'
import { ThemeProvider } from './store/theme'
import { rendererCommandEventName } from '../shared/renderer-command-protocol'
import { imageCommandHandlers } from './lib/imagePreview'
import { sessionCoordinator } from './lib/sessionCoordinator'
import { LostAccountNotice } from './features/accounts/LostAccountNotice'
import { publishSelfIdentity } from './lib/selfIdentityBridge'
import { installConnectionHost } from './components/connections/connection-host'
import { usePhoneImeDismiss } from './mobile/usePhoneImeDismiss'
import { useAndroidNotificationReminder } from './lib/useAndroidNotificationReminder'
import { edition } from '@gugu/edition/renderer'
import { iosOwnerAvailable } from './mobile/ios-runtime/iosOwnerClient'
import { startAndroidPush } from './mobile/android-push/startAndroidPush'
import { startPhoneFreeCredits } from './mobile/phone-free-credits/startPhoneFreeCredits'
import { startIOSPush } from './mobile/ios-push/startIOSPush'
import { useCapability } from './lib/installationCapabilities'
import './lib/billing/purchase'
import { useAccountCanPurchase } from './lib/billing/purchaseFact'
import { startIOSOwnerPublication } from './mobile/ios-runtime/startIOSOwnerPublication'
import { IOSHostRoot } from './mobile/ios-host/IOSHostRoot'
import { observeAccountClosureV2Recovery } from './components/settings/accountDeletion/accountClosureV2Runtime'
import { rendererLogger } from './lib/log'
import { queryClient } from './lib/replica'
import { takeLegacyLocalStorage } from './lib/viewStateTable'
import { isAccountClosureV2ErrorCode } from '../shared/account-closure-v2'

import { platform } from './platform'
import { useRendererRpcHandlers } from './rpc-renderer/rendererRpc'
import { KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher'

if (typeof window !== 'undefined') installConnectionHost()
// The renderer's own create-agent flow kept per-owner records here (`gugu:agent-provision:pending:<owner>` to resume a
// create, `gugu:agent-provision:starter:<owner>` for a preset team's opening message). The server owns creation now and
// nothing writes these keys: whatever an older version left is removed once, on load.
takeLegacyLocalStorage((key) => key.startsWith('gugu:agent-provision:'), () => {})

function AuthenticatedProduct({ user }: { user: AuthUser }) {
  const [effectsActive, setEffectsActive] = useState(false)
  useAndroidNotificationReminder(effectsActive)
  const onShellCommitted = useCallback(() => setEffectsActive(true), [])
  useEffect(() => {
    if (!effectsActive || platform.kind !== 'electron' || !platform.capabilities.sessionHost) return
    const lifespan = new AbortController()
    void import('./components/settings/data-import/import-sync').then(({ startImportSync }) => startImportSync(user.id, lifespan.signal))
    return () => lifespan.abort()
  }, [effectsActive, user.id])

  useEffect(() => {
    // @@@3839 只交代**身份**。presence 缓存是按账号划界的,换人(含登出)时 store 自己清空;
    // ❌ 不再从这里传一个恒为空、且 store 一个字都不读的 ownedAgentIds:presence 由画它的界面订阅时去读。
    setPresenceBusContext({ currentUserId: effectsActive ? user.id : null })
    return () => {
      setPresenceBusContext({ currentUserId: null })
    }
  }, [effectsActive, user.id])

  return (
    <ChatProvider active={effectsActive}>
      <SupportProvider active={effectsActive}>
        <ComposerLinkNames account={user.id}>
          <ImagePreviewProvider>
            {/* 兜底(#5610 §2.5):主界面 render 抛错降成「这个界面出错了」,ChatProvider 与下面的宿主照常活着。洞不在这里修。 */}
            <ShellErrorBoundary feedbackUserId={user.id}>
              <MainLayout
                user={user}
                effectsActive={effectsActive}
                onShellCommitted={onShellCommitted}
              />
            </ShellErrorBoundary>
            <KeyboardDispatcher />
            <AgentStatusFeedBridge />
            <ShareIntakeHost active={effectsActive} />
            <AndroidChatBackgroundWatch active={effectsActive} />
            <ReleaseNotesOpener />
            {/* Only once the shell is up: a notice shown while the account still loads is gone before the person sees it. */}
            {effectsActive && <LostAccountNotice />}
            <AppModalHost />
            {platform.kind === 'electron' && <WindowCallCapsule key={user.id} />}
          </ImagePreviewProvider>
        </ComposerLinkNames>
      </SupportProvider>
    </ChatProvider>
  )
}

export default function App() {
  return <AuthProvider>
    <AppScreens />
    {/* Outside every screen, so it stays the same mark while they replace each other (@@@one-page-wait). */}
    <PageWait />
  </AuthProvider>
}

function AppScreens() {
  usePhoneImeDismiss()

  const session = useSyncExternalStore(
    sessionCoordinator.subscribe,
    sessionCoordinator.getSnapshot,
    sessionCoordinator.getSnapshot,
  )
  const user = session.user
  const loading = session.status === 'boot-restoring'
  const { wordmark } = useBrand()
  useEffect(() => {
    document.title = wordmark + platform.documentTitleSuffix
  }, [wordmark])

  // #5048 会话页投递卡对「自己发的」消息用本地 profile 显示发信人(spec delivery-envelope)。
  useEffect(() => {
    publishSelfIdentity(user
      ? { userId: user.id, displayName: user.nickname?.trim() || null, guguNumber: user.gugu_number ?? null, managed: edition.account.isManaged(user) }
      : null)
  }, [user])

  useEffect(() => {
    return sessionCoordinator.start()
  }, [])
  useEffect(() => {
    if (iosOwnerAvailable()) return startIOSOwnerPublication()
  }, [])
  const mobilePush = useCapability('mobile_push')
  const billing = useCapability('billing')
  // Read at sign-in, with the membership, so it is here before any upgrade entry is drawn.
  useAccountCanPurchase()
  useEffect(() => (mobilePush ? startIOSPush() : undefined), [mobilePush])
  useEffect(() => (mobilePush ? startAndroidPush() : undefined), [mobilePush])
  useEffect(() => (billing ? startPhoneFreeCredits() : undefined), [billing])
  useEffect(() => observeAccountClosureV2Recovery(error => {
    const code = (error as { code?: unknown } | null)?.code
    rendererLogger('account-closure/recovery').warn({ code: isAccountClosureV2ErrorCode(code) ? code : 'closure_unavailable' }, 'Original account closure remains pending')
  }), [])
  useEffect(startAuthCallbackRouting, [])
  useEffect(() => watchReferralLinks(platform.watchOpenedLinks), [])
  useEffect(() => edition.shell.start(), [])
  useEffect(() => { authCallbacks.setAuthenticated(Boolean(session.session)) }, [session.session])
  useEffect(() => { googleLogin.initialize() }, [])

  useRendererRpcHandlers(rendererCommandEventName('images'), 'images', imageCommandHandlers, (reqId, result) => {
    platform.sendRendererCommandResult('images', reqId, result)
  }, platform.capabilities.rendererCommandBridge, () => platform.sendRendererCommandReady('images'))

  if (loading) {
    return <FullScreenLoader />
  }

  // @@@4323 Tooltip.Provider 挂在这里而不是逐个触发器上:开合延迟是一份,分组行为
  // (一组之内已经弹过就立刻弹下一个)也只在 Provider 存在时才成立。
  if (!user) {
    return (
      <ThemeProvider>
        <Tooltip.Provider>
          <ToastProvider>
            <ContentContextMenuHost />
            <ReferralLinkPrompt />
            <LoginPage />
          </ToastProvider>
        </Tooltip.Provider>
      </ThemeProvider>
    )
  }

  // An account the edition serves itself is framed by the edition; every other one goes through first run.
  const AccountFrame = edition.shell.accountFrame(user)

  return (
    <ThemeProvider>
      <Tooltip.Provider>
        <ToastProvider>
          <ContentContextMenuHost />
          {/* One query client above every signed-in branch: managed accounts skip the first-run gate, and the shell's own pages (Settings → Models) use query hooks. */}
          <QueryClientProvider client={queryClient}>
            <edition.shell.Overlays />
            <IOSHostRoot />
            <InviteConfirmHost />
            <ReferralLinkPrompt />
            {/* 新账号先走一遍首次引导(product spec,#7348);老账号 / 走完的直接进主界面 */}
            {/* 启动外壳期间那张候选证可能已过期:等协调器接受了会话再读,不另起刷新 */}
            {session.status === 'authenticated' && !AccountFrame && <LoginMethodChangeNotice key={`login-notice:${user.id}`} userId={user.id} />}
            <ViewStateGate key={user.id} account={user.id}>
              {AccountFrame ? <AccountFrame user={user} aside={platform.kind === 'electron' && <AgentInstallHost />}>
                {edition.shell.useMarketShelf && <ShelfInstalls useShelf={edition.shell.useMarketShelf} />}
                <AuthenticatedProduct user={user} />
              </AccountFrame> : <FirstRunGate user={user}>
                <AuthenticatedProduct user={user} />
              </FirstRunGate>}
            </ViewStateGate>
          </QueryClientProvider>
        </ToastProvider>
      </Tooltip.Provider>
    </ThemeProvider>
  )
}

function ShelfInstalls({useShelf}: {useShelf: NonNullable<typeof edition.shell.useMarketShelf>}) {
  const shelf = useShelf()
  const queue = JSON.stringify(shelf?.preinstall ?? [])
  const read = shelf?.read
  useEffect(() => {
    if (!read || queue === '[]') return
    let disposed = false
    void (async () => {
      for (const listing of JSON.parse(queue) as string[]) {
        if (disposed) break
        try {
          if (platform.kind === 'electron') {
            const { rpc } = await import('./session/renderer/lib/ipc')
            if (!disposed) await rpc.extensions.installShelfApp({listing, automatic:true})
          } else if (platform.kind === 'capacitor') {
            const { installPhoneShelf } = await import('./components/appSlot/phoneApps')
            if (!disposed) await installPhoneShelf(read, listing, true)
          }
        } catch {
          // A listing may disappear or lose access. Manual installation remains available after a failed download.
          continue
        }
      }
    })()
    return () => { disposed = true }
  }, [queue,read])
  return null
}
