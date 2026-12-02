import { app, BrowserWindow, powerMonitor, protocol } from 'electron'
import { installHostEgress } from './egress/install'
import { startPersistedMcpHosts } from './mcp-startup-host'
import { installNativeResumeSource, installNativeSleepActivity } from './server/account-resume-wiring'
import { registerHostResumeTestSignal } from './sessionpage/host-resume-test-signal'
import { cleanupStaleRemoteFileDirectories } from './remoteFileOpen'
import { createLogger } from './lib/logger'
import { reapDesktopStartupEngines, removeRetiredDesktopCodexRuns, sweepDesktopStartupSettings } from './desktop-startup-maintenance'
import { HostLocaleStore, installHostLocaleStore } from './host-locale-store'
import { enableMacTouchIdPasskeys } from './mac-webauthn-host'
import { installBuiltRendererProtocol } from './renderer-protocol'
import { registerDefaultDesktopProtocol } from './deep-link-host'
import { notifyRendererForeground, setupRendererCommandIpcHandlers } from './ipc-bridge'
import { isDevtoolsLocked } from './devtools-lock'
import { ensureWindowsNpmGlobalBinInPath, hydrateLoginShellPath, loginShellEnvSnapshot } from './shellPath'
import { ensureUtf8Locale } from './server/server-locale'
import { sweepStaleRendezvousSocksNow } from './sessionpage/claude-session-delivery'
import { startDesktopServerRuntime } from './server/desktop-server-boot'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type PersistedMcpHosts = Parameters<typeof startPersistedMcpHosts>[0]
type DesktopServer = Parameters<typeof startDesktopServerRuntime>[0]

interface DesktopReadyDeps {
  hasSingleInstanceLock: boolean
  SERVER_MODE: boolean
  IS_TEST_MODE: boolean
  GUGU_LINK_SCHEME: string
  mainEntryPath: string
  mcpHosts: Omit<PersistedMcpHosts, 'primaryGuguMcpHost'> & {
    readonly primaryGuguMcpHost: ReturnType<PersistedMcpHosts['primaryGuguMcpHost']>
  }
  recordDeviceSleep: Parameters<typeof installNativeSleepActivity>[1]
  resumeAccountMessaging: Parameters<typeof installNativeResumeSource>[2]
  reconcileSessionpagePlatformOnResume: Parameters<typeof registerHostResumeTestSignal>[0]['reconcile']
  remoteFileTempRoot: string
  loadEmdashBridge: () => EmdashBridgeModule | null
  fatalSessionpageBoot: (error: unknown) => void
  refreshApplicationMenu: () => void
  devtoolsLockLogger: Pick<ReturnType<typeof createLogger>, 'info'>
  createWindow: (loadContents?: boolean) => void
  focusMainWindow: () => void
  applyDevicePreferences: Parameters<EmdashBridgeModule['onDevicePreferencesChanged']>[0]
  keyboardChanged: Parameters<EmdashBridgeModule['onKeyboardSettingsChanged']>[0]
  loadMainWindowContents: () => void
  startDeviceRuntimeWhenRendererReady: () => void
  resumeDeclaredUploads: () => void
  purgeUpdaterCacheOnce: () => void
  reportInstallerFailuresOnce: () => void
  updateChecks: { startAutomatic(): void }
  trayHost: { startTray(): void }
  reapLog: Parameters<typeof reapDesktopStartupEngines>[0]
  retiredRunsLog: Parameters<typeof removeRetiredDesktopCodexRuns>[0]
  reportSettingsSweepError: Parameters<typeof sweepDesktopStartupSettings>[0]
  server: Omit<DesktopServer, 'sessionHostBoot' | 'loadEmdashBridge'>
}

export function createDesktopReadyStages(deps: DesktopReadyDeps) {
  const {
    hasSingleInstanceLock, SERVER_MODE, IS_TEST_MODE, GUGU_LINK_SCHEME, mainEntryPath, mcpHosts,
    recordDeviceSleep, resumeAccountMessaging, reconcileSessionpagePlatformOnResume, remoteFileTempRoot,
    loadEmdashBridge, fatalSessionpageBoot, refreshApplicationMenu, devtoolsLockLogger, createWindow, focusMainWindow,
    applyDevicePreferences, keyboardChanged, loadMainWindowContents, startDeviceRuntimeWhenRendererReady, resumeDeclaredUploads,
    purgeUpdaterCacheOnce, reportInstallerFailuresOnce, updateChecks, trayHost, reapLog, retiredRunsLog, reportSettingsSweepError, server,
  } = deps

  function installHostServices(): boolean {
    // Before anything reaches the network: every host request and cloud socket goes through the egress from here on.
    installHostEgress()
    if (!hasSingleInstanceLock) return false
    startPersistedMcpHosts({
      primaryGuguMcpHost: () => mcpHosts.primaryGuguMcpHost,
      setPrimaryGuguMcpHost: mcpHosts.setPrimaryGuguMcpHost,
      stableMcpPersistence: mcpHosts.stableMcpPersistence,
      ensureIntegrationMcpHost: mcpHosts.ensureIntegrationMcpHost,
      getExtensionGatewayHost: mcpHosts.getExtensionGatewayHost,
    })
    installNativeSleepActivity(powerMonitor, recordDeviceSleep)
    installNativeResumeSource(powerMonitor, notifyRendererForeground, resumeAccountMessaging)
    // @@@test-seam host-resume(GUGU_TEST_HOST_RESUME=1 才注册)—— 上面这条与 mainWindow 的 'focus'
    // 都要求一个能切焦点的 GUI 会话,锁屏的无人测试机上两条都按不动。这个信号跑的是**同一个**
    // reconcileSessionpagePlatformOnResume,不另立语义;env 没开时不注册,生产行为逐字不变。
    registerHostResumeTestSignal({
      env: process.env,
      signals: process,
      reconcile: reconcileSessionpagePlatformOnResume,
      onTriggered: ({ hasReconcile }) => createLogger('sessionpage/platform')
        .info({ hasReconcile, via: 'test-signal' }, '平台凭据恢复事件收到'),
      onError: (error) => createLogger('sessionpage/platform').error({ err: error }, '平台凭据恢复对账失败'),
    })
    void cleanupStaleRemoteFileDirectories(remoteFileTempRoot)
      .catch((error) => createLogger('remote-file-open').error({ err: error }, 'stale cleanup failed'))
    return true
  }

  function reapStartupEngines(): Promise<void> {
    return reapDesktopStartupEngines(reapLog)
  }

  function installLocaleAndPasskeys(): void {
    installHostLocaleStore(new HostLocaleStore(() => app.getPreferredSystemLanguages()))
    try {
      enableMacTouchIdPasskeys(loadEmdashBridge)
    } catch (error) {
      createLogger('webauthn').error({ err: error }, 'Touch ID 通行密钥没开成,内置浏览器照旧(网站会以为这台电脑没有指纹)')
    }
  }

  function removeRetiredRuns(): Promise<void> {
    return removeRetiredDesktopCodexRuns(retiredRunsLog)
  }

  function prepareRenderer(): void {
    installBuiltRendererProtocol(protocol, { appPath: app.getAppPath(), mainEntryPath })
    registerDefaultDesktopProtocol(GUGU_LINK_SCHEME, IS_TEST_MODE)
    setupRendererCommandIpcHandlers()
    // 应用菜单(app-menu.ts):mac「咕咕」那一栏多一项「设置…」;@@@devtools-lock 锁了的包「视图」里没有
    // reload / forceReload / toggleDevTools。要在 ready 之后、窗口出现之前:菜单是原生资源,ready 前设不生效。
    refreshApplicationMenu()
    if (isDevtoolsLocked()) {
      devtoolsLockLogger.info('已锁定:DevTools 与重载入口在本包中不可用')
    }
    // Create the hidden BrowserWindow first so main-side event wiring can target it, but defer
    // renderer navigation until the session-page IPC router has registered. Otherwise the embedded renderer
    // races boot and its first dot-RPC calls fail with "No handler registered".
    if (!SERVER_MODE) {
      createWindow(false)
    }
  }

  // PATH 补救不再挑启动方式（曾经只在「mac 且已打包」时跑 → ssh/agent 起的验证流程、以及
  // Linux 上的**所有**启动方式都缺 PATH，症状是每个 agent CLI 都报「未安装」）。
  // Windows 没有登录 shell 的概念，走 ensureWindowsNpmGlobalBinInPath()；两条互斥，不重复起进程。
  // @@@4865 会话页主进程图在**这里**才加载(❌ 文件顶部静态 import,也 ❌ whenReady 开头):
  //  · 模块顶层会读 userData 等应用路径,必须晚于本文件顶层的 app.setPath('userData');
  //  · 这是一块 18MB 的 chunk,求值要几百毫秒 —— 放在建窗口之前就是首屏迟几百毫秒(owner 实测感到
  //    「首屏慢了」)。旧的 createRequire 就在下面这个位置(窗口已建、PATH 已补水),时点保持一致。
  // 动态 import 在 CJS 产物里就是一次同步 require,rollup 把目标切成独立入口 chunk 并纳入 watch 与
  // 构建图 —— 桥打坏了是构建红,不再是「App 起来才弹错」。
  function loadSessionModule(): Promise<EmdashBridgeModule> {
    return import('./sessionpage/emdash-main-bridge')
  }

  function reportSessionModuleFailure(err: unknown): void {
    createLogger('sessionpage').error({ err }, 'FAILED to load session page module — session page backend disabled')
    fatalSessionpageBoot(err)
  }

  function configureSessionEnvironment(emdashBridgeModule: EmdashBridgeModule): EmdashBridgeModule | null {
    // @@@device-preferences — theme (mac native appearance), language and tray badge from this device's settings, before the
    // window's contents load; then on every change (a settings write, or the first-frame move of the old keys).
    applyDevicePreferences(emdashBridgeModule.devicePreferencesNow())
    emdashBridgeModule.onDevicePreferencesChanged(applyDevicePreferences)
    emdashBridgeModule.onKeyboardSettingsChanged(keyboardChanged)
    hydrateLoginShellPath()
    ensureWindowsNpmGlobalBinInPath()
    if (SERVER_MODE) {
      // #6264 最小化的服务器常常没设 locale:补一个 UTF-8 的,之后起的 agent、「编程」终端、tmux 都继承它(中文文件名不乱码)。
      const locale = ensureUtf8Locale(loginShellEnvSnapshot())
      if (locale.lang) createLogger('server/locale').info({ lang: locale.lang, source: locale.source, override: locale.override }, '补上 UTF-8 locale')
    }
    // 已死会话留在 tmp 里的 rendezvous 文件:启动时清一次(只清自己的、没人听的、一分钟以前的),不常驻扫。
    void sweepStaleRendezvousSocksNow().then(
      (removed) => { if (removed > 0) createLogger('sessionpage').info({ removed }, 'cleared stale rendezvous sockets') },
      () => undefined,
    )
    // @@@sessionpage — boot the session-page backend MODULE (one entry, owner #43) AFTER the window exists (its
    // main→renderer event broadcasts target BrowserWindow.getAllWindows()) and AFTER PATH hydration
    // (ACP/pty spawns need a login PATH). Fire-and-forget: controllers begin serving as init completes.
    // gugu's own hydrateLoginShellPath() is the single PATH source, so there is nothing left to race.
    // The session backend and its session actions are required session-page
    // components: either failing aborts app startup through fatalSessionpageBoot.
    return loadEmdashBridge()
  }

  function startHostRuntime(sessionHostBoot: Promise<void> | undefined): void {
    if (!SERVER_MODE) {
      loadMainWindowContents()
      void sessionHostBoot?.then(() => {
        loadEmdashBridge()?.startSessionpageSearchBackfill(createLogger('search/backfill'))
      }).catch((error: unknown) => createLogger('search/backfill').error({ error: String(error) }, 'Search backfill could not start after backend boot'))
    }
    startDeviceRuntimeWhenRendererReady()
    resumeDeclaredUploads()
    // server 的升级另有一套(后台下好、没有 agent 在跑时切换),❌ 走桌面这套弹界面的更新器。
    if (!SERVER_MODE) {
      purgeUpdaterCacheOnce()
      reportInstallerFailuresOnce()
      updateChecks.startAutomatic()
    }

    sweepDesktopStartupSettings(reportSettingsSweepError)
  }

  function launchServer(sessionHostBoot: Promise<void> | undefined): Promise<void> {
    return startDesktopServerRuntime({
      sessionHostBoot,
      get serverAuth() { return server.serverAuth },
      localDeviceId: server.localDeviceId,
      loadEmdashBridge,
      stopping: server.stopping,
      reap: server.reap,
      bindActivity: server.bindActivity,
    })
  }

  function launchDesktop(): void {
    trayHost.startTray()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      } else {
        focusMainWindow()
      }
    })
  }

  return {
    installHostServices, reapStartupEngines, installLocaleAndPasskeys, removeRetiredRuns, prepareRenderer,
    loadSessionModule, reportSessionModuleFailure, configureSessionEnvironment, startHostRuntime, launchServer, launchDesktop,
  }
}
