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
    // Install egress before any service can open a connection.
    installHostEgress()
    if (!hasSingleInstanceLock) return false
    startPersistedMcpHosts({
      primaryGuguMcpHost: () => mcpHosts.primaryGuguMcpHost,
      setPrimaryGuguMcpHost: mcpHosts.setPrimaryGuguMcpHost,
      stableMcpPersistence: mcpHosts.stableMcpPersistence,
      ensureIntegrationMcpHost: mcpHosts.ensureIntegrationMcpHost,
      getAppGatewayHost: mcpHosts.getAppGatewayHost,
    })
    installNativeSleepActivity(powerMonitor, recordDeviceSleep)
    installNativeResumeSource(powerMonitor, notifyRendererForeground, resumeAccountMessaging)
    // The opt-in signal lets locked-down tests exercise the same resume reconciliation.
    // @@@test-seam The focus and resume events cannot be exercised on a locked test host; this opt-in signal calls exactly the same reconciler.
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
    // The native menu is installed after app readiness and before the window opens.
    refreshApplicationMenu()
    if (isDevtoolsLocked()) devtoolsLockLogger.info('已锁定:DevTools 与重载入口在本包中不可用')
    // Create a hidden window for host broadcasts. Navigate after IPC registration.
    if (!SERVER_MODE) createWindow(false)
  }

  // @@@4865 The lazy module reads userData at load time. Load it after setting paths and creating the hidden window.
  // SSH/agent launches and Linux once skipped PATH hydration, making installed CLIs appear missing. Keep the lazy load here: evaluating the 18 MB session chunk before creating the window delayed the first frame by hundreds of milliseconds.
  function loadSessionModule(): Promise<EmdashBridgeModule> {
    return import('./sessionpage/emdash-main-bridge')
  }

  function reportSessionModuleFailure(err: unknown): void {
    createLogger('sessionpage').error({ err }, 'FAILED to load session page module — session page backend disabled')
    fatalSessionpageBoot(err)
  }

  function configureSessionEnvironment(emdashBridgeModule: EmdashBridgeModule): EmdashBridgeModule | null {
    // Apply device appearance before the renderer's first frame, then subscribe to changes.
    // @@@device-preferences The initial read also covers the first-frame migration of legacy settings.
    applyDevicePreferences(emdashBridgeModule.devicePreferencesNow())
    emdashBridgeModule.onDevicePreferencesChanged(applyDevicePreferences)
    emdashBridgeModule.onKeyboardSettingsChanged(keyboardChanged)
    hydrateLoginShellPath()
    ensureWindowsNpmGlobalBinInPath()
    if (SERVER_MODE) {
      // Agents, terminals and tmux inherit a UTF-8 locale on minimal servers.
      // #6264 On minimal hosts a missing UTF-8 locale garbles non-ASCII paths in agent, terminal and tmux children.
      const locale = ensureUtf8Locale(loginShellEnvSnapshot())
      if (locale.lang) createLogger('server/locale').info({ lang: locale.lang, source: locale.source, override: locale.override }, '补上 UTF-8 locale')
    }
    // Sweep rendezvous files once at startup. Only this user's old endpoints with nobody listening are eligible.
    void sweepStaleRendezvousSocksNow().then(
      (removed) => { if (removed > 0) createLogger('sessionpage').info({ removed }, 'cleared stale rendezvous sockets') },
      () => undefined,
    )
    // Backend boot follows PATH preparation for the ACP and PTY engines.
    // @@@sessionpage Start after the window exists for renderer broadcasts, and after the sole login-PATH read for ACP and PTY children.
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
    // ❌ The server uses its own background, idle-only updater. Do not use the desktop updater UI.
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
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
      else focusMainWindow()
    })
  }

  return {
    installHostServices, reapStartupEngines, installLocaleAndPasskeys, removeRetiredRuns, prepareRenderer,
    loadSessionModule, reportSessionModuleFailure, configureSessionEnvironment, startHostRuntime, launchServer, launchDesktop,
  }
}
