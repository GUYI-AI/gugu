// Loading the session-page bridge, split out of main.ts: adopt the module app.whenReady preloaded, keep it in main.ts's
// emdashBridge, and hand it the host hooks it needs (webview policy, guide pictures, notifications, the
// extension host-window channel, PATH and login-shell readers, credential probes). main.ts keeps loadEmdashBridge as a
// function declaration: it returns the cached bridge itself and calls this only while there is none.
// ❌ No value import of ./sessionpage/emdash-main-bridge here: the module is still loaded only by main.ts's dynamic
// import in app.whenReady; this file only names its type.
import { app, type BrowserWindow } from 'electron'
import { accountProcessModeOn } from '../shared/account-process-mode'
import type { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import {
  invokeRendererApps,
  isHostWindowFocused,
  isHostWindowFullScreen,
  onHostWindowFocusChange,
  onHostWindowFullScreenChange,
} from './ipc-bridge'
import { createLogger } from './lib/logger'
import { deviceKind } from '../shared/device-kind'
import { callWindow, onWindowAttached } from './server/window-calls'
import { clearPicturesToScale } from './imagePreview'
import {
  APP_HOST_ACTION_METHOD,
  APP_INSTALL_CONSENT_CLOSE_METHOD,
  APP_INSTALL_CONSENT_METHOD,
  APP_INSTALLED_CHANGED_METHOD,
  APP_LISTED_SESSION_METHOD,
  APP_MEMBER_FACES_METHOD,
  type AppInstallConsentResult,
} from '@shared/extensions/host-actions'
import { buildProbePlatformCredentials, buildNativeHistoryProbeCredentials } from './harness-catalog-probe-env'
import { loginShellEnvSnapshot, refreshUserPath } from './shellPath'
import { heldPlatformModelForSession } from './sessionpage/sessionpage-platform-model'
import { setGuideLookPicture } from './mcp/gugu-guide-tool'
import { PAGE_PICTURE_WINDOW_CALL, pagePicturesInWindow } from './page-picture-window'
import type { CrossMachineSessions } from './cross-machine-sessions'
import type { createProjectionDeviceRuntime } from './projection-device-runtime'
import type { createNotificationGate } from './linux-notification-service'
import type { createSelfGuguNumber } from './self-gugu-number'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')

/** What the body reads and writes in main.ts. The lets stay declared there, so every other reader sees them as before. */
interface EmdashBridgeLoaderDeps {
  /** main.ts `let emdashBridgeModule`: set by the dynamic import in app.whenReady; read on each attempt. */
  emdashBridgeModule: () => EmdashBridgeModule | null
  /** main.ts `let emdashBridge`: written the moment the preloaded module is adopted, before any hook is injected. */
  setEmdashBridge: (bridge: EmdashBridgeModule) => void
  callAccountApp: NonNullable<Parameters<EmdashBridgeModule['setWindowWorkspaceRequest']>[0]>
  publishSessionHostLocale: () => void
  /** main.ts `const notificationGate`. */
  notificationGate: ReturnType<typeof createNotificationGate>
  /** main.ts `const projectionDeviceRuntime`. */
  projectionDeviceRuntime: ReturnType<typeof createProjectionDeviceRuntime>
  crossMachine: () => CrossMachineSessions
  /** main.ts `let crossMachineRequester`: read each time a machine is called, after crossMachine() has run. */
  crossMachineRequester: () => ReturnType<typeof createDeviceRpcRequester> | null
  /** main.ts `let mainWindow`: read inside each channel callback, at every point the old code read it. */
  mainWindow: () => BrowserWindow | null
  currentHostLocale: () => string
  readWindowTone: () => 'light' | 'dark'
  /** main.ts `let hostThemeColors`: read each time the channel asks. */
  hostThemeColors: () => Record<string, string> | undefined
  /** main.ts `const selfGuguNumber`. */
  selfGuguNumber: ReturnType<typeof createSelfGuguNumber>
  /** main.ts `const hostPresentationListeners`. */
  hostPresentationListeners: Set<() => void>
  fatalSessionpageBoot: (err: unknown) => void
}

export function adoptEmdashBridge(deps: EmdashBridgeLoaderDeps): EmdashBridgeModule | null {
  const {
    emdashBridgeModule, setEmdashBridge, publishSessionHostLocale, notificationGate, projectionDeviceRuntime,
    crossMachine, crossMachineRequester, mainWindow, currentHostLocale, readWindowTone, hostThemeColors,
    selfGuguNumber, hostPresentationListeners, fatalSessionpageBoot,
  } = deps
  try {
    if (!emdashBridgeModule()) {
      throw new Error('session page module requested before app.whenReady preloaded it')
    }
    const emdashBridge = emdashBridgeModule()!
    setEmdashBridge(emdashBridge)
    // @@@2374-webview-policy — <webview> 准入策略在**拿到模块的这一刻**就装,而不是等 bootEmdashModule。
    // boot 是可失败的(失败时宿主只 log 后继续,见下方调用点),把安全策略挂在它后面 =
    // 一旦出问题就从「默认拒绝」退化成「默认放行」。注册幂等,boot 里那次照旧。
    emdashBridge.registerWebviewAttachPolicy()
    // 同理:guide_read apps/ui 的图只在能开隐藏页的地方有(咕咕 server 上那篇指南只有字)。
    const bridgeForPicture = emdashBridge
    setGuideLookPicture(deviceKind() === 'server' ? null
      : process.env.GUGU_SERVER_MODE === '1' ? pagePicturesInWindow(ask => callWindow(PAGE_PICTURE_WINDOW_CALL, ask)).look
        : () => bridgeForPicture.emdashLookPicture())
    // @@@5301 同理,加载即注入:会话页 agent 通知的正文。不注入的后果是所有人收到英文兜底,
    // 而且不报错 —— 与上面那条 webview 策略同一类「失败时静默退化」的坑。
    publishSessionHostLocale()
    // Electron in Node mode still advertises its version, but only the window owns nativeImage.
    emdashBridge.setAppIconHost(deviceKind() === 'server' ? 'server'
      : process.env.GUGU_SERVER_MODE === '1' ? request => callWindow('appIcon', request) : 'window')
    const desktopAccount = deviceKind() !== 'server' && process.env.GUGU_SERVER_MODE === '1'
    if (desktopAccount) {
      clearPicturesToScale()
      emdashBridge.setNotificationWindow(input => callWindow('appNotification', input))
      emdashBridge.setAppWindowCall(request => callWindow('appPage', request))
      emdashBridge.setPageLink(request => callWindow('appBridge', request))
      emdashBridge.setAppLinkWindow(input => callWindow('appLink', input))
      // The window holds the browser tabs and their pages (computer-tabs.ts @@@computer-tabs-window).
      emdashBridge.setComputerPageWindow(request => callWindow('computerPage', request))
      emdashBridge.setTaskPageWindow(request => callWindow('taskPage', request))
      emdashBridge.setTaskPageLeaseWindow(request => callWindow('taskPageLease', request))
      emdashBridge.setAppSurfaceWindow(request => callWindow('appSurface', request))
      onWindowAttached(() => {
        emdashBridge.resumePageLinks()
        emdashBridge.syncAppBackgrounds()
        void emdashBridge.flushPendingAppStorage().catch((error: unknown) => {
          createLogger('apps').error({ err: error }, 'Failed to clear pending App storage')
        })
      })
    }
    emdashBridge.setSystemNotificationsUsable(() => notificationGate.usable())
    // @@@2374 — 同理,加载即注入:扩展的宿主动作(改标题/角标、开浏览器 tab、报错、投进对话)
    // 全要走宿主这个 renderer 通道,而通道的实现住在 main.js。传函数不传值,所以此刻窗口还没建
    // 也没关系——调用时才读。
    emdashBridge.setAppHostWindowChannel({
      openProjectionViewer: pageId => projectionDeviceRuntime.openViewer(pageId),
      callMachine: (deviceId, type, payload, options) => {
        crossMachine()
        if (!crossMachineRequester()) return Promise.reject(new Error('device RPC requester is not ready'))
        return crossMachineRequester()!.call(deviceId, type, payload, options)
      },
      invokeRendererExtensions: desktopAccount
        ? (method, params, embedderId) => callWindow('appRenderer', { method, params, embedderId })
        : invokeRendererApps,
      requestExtensionInstallConsent: (request, options) => {
        // An account process has no window to draw the sheet in: the window of this computer asks the person.
        if (desktopAccount) return callWindow('appInstallConsent', { request, options }) as Promise<AppInstallConsentResult>
        if (!mainWindow() || mainWindow()!.isDestroyed()) {
          return Promise.reject(new Error('Renderer not ready'))
        }
        // 要人点头,窗口就得看得见 —— agent 替人干活时人多半在别的 app 里,弹窗画在后面
        // 等于没问(owner 实测:最前台是别的程序,他根本没看见)。❌ 别顺手抢焦点做别的事,
        // 只有「需要人当场决定」这一处配得上打断他。
        // D-31:只在人就在这台电脑前时才提(`raise`,判据见 consent-in-session 的 IN_USE_IDLE_SECONDS)——
        // 人在手机上、在另一台电脑上看着这条会话时,同一个问在那边当审批出现,这台不抢焦点。
        if (options?.raise) {
          if (!mainWindow()!.isVisible()) mainWindow()!.show()
          mainWindow()!.focus()
          // macOS 上光有 `mainWindow.focus()` 不够:它只在**应用内部**切焦点,应用本身还压在别的
          // app 后面。把应用提到最前要这一句。
          //
          // 它一度被我 revert 掉,理由是「实测没生效」—— 而那个「实测」是错的:CDP 里的
          // `document.hasFocus()` 和另开一条 ssh 去问 frontmost,都测不准 macOS 的应用级激活,
          // 何况那一跑还被污染(装的 id 撞了已装扩展、中途有人点了弹窗)。owner 肉眼验证的是
          // 「会跳到眼前」。❌ 别再用那两个探针去判它,要判就人看,或者用能读 app 激活的手段。
          app.focus({ steal: true })
        }
        return invokeRendererApps(
          APP_INSTALL_CONSENT_METHOD,
          request,
          mainWindow()!.webContents.id,
        ) as Promise<AppInstallConsentResult>
      },
      closeExtensionInstallConsent: async (requestId) => {
        if (desktopAccount) {
          await callWindow('appInstallConsentClose', { requestId })
          return
        }
        if (!mainWindow() || mainWindow()!.isDestroyed()) return
        await invokeRendererApps(APP_INSTALL_CONSENT_CLOSE_METHOD, { requestId }, mainWindow()!.webContents.id)
      },
      notifyInstalledExtensionsChanged: async () => {
        if (desktopAccount) {
          await callWindow('appListChanged', null)
          return
        }
        if (!mainWindow() || mainWindow()!.isDestroyed()) return
        await invokeRendererApps(
          APP_INSTALLED_CHANGED_METHOD,
          {},
          mainWindow()!.webContents.id,
        )
      },
      drawMemberFaces: (people) => {
        if (desktopAccount) return callWindow('appMemberFaces', people) as Promise<Record<string, string>>
        if (!mainWindow() || mainWindow()!.isDestroyed()) return Promise.reject(new Error('Renderer not ready'))
        return invokeRendererApps(APP_MEMBER_FACES_METHOD, { people }, mainWindow()!.webContents.id) as Promise<Record<string, string>>
      },
      // A process with no window of its own (an account process, design §16.3) asks the window of this computer over its
      // link; with none connected that fails as window_absent (server/window-calls.ts).
      listedSession: (sessionId, hint) => {
        if (process.env.GUGU_SERVER_MODE === '1') return callWindow('listedSession', { sessionId, hint }) as Promise<string | null>
        if (!mainWindow() || mainWindow()!.isDestroyed()) return Promise.reject(new Error('Renderer not ready'))
        return invokeRendererApps(APP_LISTED_SESSION_METHOD, { sessionId, ...hint }, mainWindow()!.webContents.id) as Promise<string | null>
      },
      act: async (command) => {
        if (process.env.GUGU_SERVER_MODE === '1') return await callWindow('act', command) as import('../src/session/shared/extensions/host-actions').AppHostActionResult
        if (!mainWindow() || mainWindow()!.isDestroyed()) throw new Error('Renderer not ready')
        const result = await invokeRendererApps(APP_HOST_ACTION_METHOD, command, mainWindow()!.webContents.id) as { opened?: import('../src/session/shared/extensions/host-actions').AppHostActionResult }
        return result.opened
      },
      isHostWindowFullScreen,
      onHostWindowFullScreenChange,
      isHostWindowFocused,
      onHostWindowFocusChange,
      hostLocale: currentHostLocale,
      hostTone: readWindowTone,
      hostThemeColors: () => hostThemeColors(),
      selfGuguNumber,
      onHostPresentationChange: (listener) => {
        hostPresentationListeners.add(listener)
        return () => hostPresentationListeners.delete(listener)
      },
    })
    if (accountProcessModeOn()) emdashBridge.setWindowWorkspaceRequest(deps.callAccountApp)
    // 同理注入:用户当前 PATH 的重读住在宿主这边(shellPath.ts 有模块级状态 lastLoginShellPath,
    // 报错时要靠它说明「当时 PATH 补没补上」;会话页 import 只会拿到读不到的复制品)。
    // 每次检测前都重读:咕咕开着时用户在别处装了 CLI / 改了 rc 或用户 PATH,启动时那份已经过期。
    emdashBridge.setUserPathRefresher(async () => {
      const read = await refreshUserPath()
      return { from: read.from, shell: read.shell, at: read.at, tookMs: read.tookMs, ...(read.hydrated ? {} : { failed: read.reason, failedDetail: read.detail }) }
    })
    // #5873 同一次采样的另一半:整份登录 shell 环境。传的是**取值函数**而非当下的值 ——
    // 注入发生在 loadEmdashBridge() 那一刻,而 hydrateLoginShellPath() 可能还没跑过、
    // 装完 agent 之后还会再跑一次;每次起会话现取才拿得到最新那份。
    // ⚠️ 只在 spawn 侧合并,❌ 不写回 process.env(污染 GUI 主进程,见 #2895)。
    emdashBridge.setLoginShellEnvProvider(() => loginShellEnvSnapshot())
    // #6264 终端会话跑在咕咕平台模型上时,它的登录被拒说的是平台令牌,❌ 用户自己那份登录(auth-expiry-from-turns.ts)。
    emdashBridge.setHostCredentialsProbe((sessionId) => heldPlatformModelForSession(sessionId) !== null)
    // 模型目录的第二遍探测:没登录这家 harness 的用户也要看得到推理强度(owner 08-26:每家都得有档位)。
    // 占位凭据由宿主算(要用 engine-injection-contract 与 capability-bundle),注进会话页那侧的探针。
    emdashBridge.setProbePlatformEnvResolver(buildProbePlatformCredentials)
    emdashBridge.setNativeHistoryProviderResolver(buildNativeHistoryProbeCredentials)
    return emdashBridge
  } catch (err) {
    console.error('[sessionpage] FAILED to load session page module — session page backend disabled:', err)
    fatalSessionpageBoot(err)
    return null
  }
}
