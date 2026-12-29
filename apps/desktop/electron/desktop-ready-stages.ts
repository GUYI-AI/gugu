import { app, BrowserWindow, ipcMain, powerMonitor, protocol } from 'electron'
import { startOnInstalledServer } from './own-server-host'
import { startInstallationCapabilities } from '@gugu/core/cloud/optionalServices'
import { installHostEgress } from './egress/install'
import { startPersistedMcpHosts } from './mcp-startup-host'
import { installNativeResumeSource, installNativeSleepActivity } from './server/account-resume-wiring'
import { onElectronCloudResponse } from './supabase'
import { registerHostResumeTestSignal } from './sessionpage/host-resume-test-signal'
import { cleanupStaleRemoteFileDirectories } from './remoteFileOpen'
import { createLogger } from './lib/logger'
import { reapDesktopStartupEngines, removeRetiredDesktopCodexRuns, sweepDesktopStartupSettings } from './desktop-startup-maintenance'
import { HostLocaleStore, installHostLocaleStore } from './host-locale-store'
import { enableMacTouchIdPasskeys } from './mac-webauthn-host'
import { installBuiltRendererProtocol } from './renderer-protocol'
import { registerDefaultDesktopProtocol } from './deep-link-host'
import { notifyRendererCloudAnswered, notifyRendererForeground, setupRendererCommandIpcHandlers } from './ipc-bridge'
import { isDevtoolsLocked } from './devtools-lock'
import { ensureWindowsNpmGlobalBinInPath, hydrateLoginShellPath, loginShellEnvSnapshot } from './shellPath'
import { ensureUtf8Locale } from './server/server-locale'
import { sweepStaleRendezvousSocksNow } from './sessionpage/claude-session-delivery'
import { startDesktopServerRuntime } from './server/desktop-server-boot'

import type { createSessionpageReadyStages } from './sessionpage-ready-stages'

declare const __GUGU_TIER__: string

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type PersistedMcpHosts = Parameters<typeof startPersistedMcpHosts>[0]
type DesktopServer = Parameters<typeof startDesktopServerRuntime>[0]

interface DesktopReadyDeps {
  wakeQuestions: () => void
  hasSingleInstanceLock: boolean
  SERVER_MODE: boolean
  IS_TEST_MODE: boolean
  GUGU_LINK_SCHEME: string
  mainEntryPath: string
  state: PersistedMcpHosts['state'] & { emdashBridgeModule: EmdashBridgeModule | null }
  mcpHosts: Omit<PersistedMcpHosts, 'state'>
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
    hasSingleInstanceLock, SERVER_MODE, IS_TEST_MODE, GUGU_LINK_SCHEME, mainEntryPath, state, mcpHosts,
    recordDeviceSleep, resumeAccountMessaging, reconcileSessionpagePlatformOnResume, remoteFileTempRoot,
    loadEmdashBridge, fatalSessionpageBoot, refreshApplicationMenu, devtoolsLockLogger, createWindow, focusMainWindow,
    applyDevicePreferences, keyboardChanged, loadMainWindowContents, startDeviceRuntimeWhenRendererReady, resumeDeclaredUploads,
    purgeUpdaterCacheOnce, reportInstallerFailuresOnce, updateChecks, trayHost, reapLog, retiredRunsLog, reportSettingsSweepError, server,
  } = deps

  function installHostServices(): void {
    // Read optional services only after the installer has decided which server this launch will use.
    const capabilitiesLogger = createLogger('installation-capabilities')
    startInstallationCapabilities(error =>
      capabilitiesLogger.error({ err: error }, 'capabilities() unreadable; optional services stay hidden, retrying'))
    deps.wakeQuestions()
    // The MCP endpoints handed to agents belong to the sessions: the window runs none, so it binds none back (each
    // account's process does, as any session host).
    if (SERVER_MODE) {
      startPersistedMcpHosts({
        state,
        stableMcpPersistence: mcpHosts.stableMcpPersistence,
        ensureIntegrationMcpHost: mcpHosts.ensureIntegrationMcpHost,
        getAppGatewayHost: mcpHosts.getAppGatewayHost,
      })
    }
    installNativeSleepActivity(powerMonitor, recordDeviceSleep)
    installNativeResumeSource(powerMonitor, notifyRendererForeground, resumeAccountMessaging)
    onElectronCloudResponse(notifyRendererCloudAnswered)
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
  }

  function installPasskeys(): void {
    try {
      enableMacTouchIdPasskeys(loadEmdashBridge)
    } catch (error) {
      createLogger('webauthn').error({ err: error }, 'Touch ID 通行密钥没开成,内置浏览器照旧(网站会以为这台电脑没有指纹)')
    }
  }

  function prepareRenderer(): void {
    installBuiltRendererProtocol(protocol, { appPath: app.getAppPath(), mainEntryPath })
    // Not from a server (an account's own process is one): the entry an AppImage writes is the window's to write.
    if (!SERVER_MODE) registerDefaultDesktopProtocol(GUGU_LINK_SCHEME, IS_TEST_MODE)
    setupRendererCommandIpcHandlers()
    // The native menu is installed after app readiness and before the window opens.
    refreshApplicationMenu()
    if (isDevtoolsLocked()) devtoolsLockLogger.info('已锁定:DevTools 与重载入口在本包中不可用')
    // Create a hidden window for host broadcasts. Navigate after IPC registration.
    if (!SERVER_MODE) createWindow(false)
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

  function startHostRuntime(): void {
    if (!SERVER_MODE) loadMainWindowContents()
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

  async function startDesktop(
    sessionpageReady: ReturnType<typeof createSessionpageReadyStages>,
  ): Promise<void> {
    // The installer uses the same egress, server check and restart as manual sign-in. Do this before
    // opening a window or starting any account services against the built-in server.
    installHostEgress()
    if (!hasSingleInstanceLock) return
    installHostLocaleStore(new HostLocaleStore(() => app.getPreferredSystemLanguages()))
    if (!SERVER_MODE && app.isPackaged && __GUGU_TIER__ === 'production' && await startOnInstalledServer()) return
    installHostServices()
    await reapDesktopStartupEngines(reapLog)
    installPasskeys()
    await removeRetiredDesktopCodexRuns(retiredRunsLog)
    prepareRenderer()
    let sessionModule: EmdashBridgeModule
    try {
      // @@@4865 The session chunk reads userData at load time. Import after paths and the hidden window are ready.
      sessionModule = await import('./sessionpage/emdash-main-bridge')
    } catch (error) {
      createLogger('sessionpage').error({ err: error }, 'FAILED to load session page module — session page backend disabled')
      fatalSessionpageBoot(error)
      return
    }
    state.emdashBridgeModule = sessionModule
    const emdash = configureSessionEnvironment(sessionModule)
    let sessionHostBoot: Promise<void> | undefined
    // The account's process is this computer's session host: the window answers only what is its own.
    if (emdash && !SERVER_MODE) {
      try {
        emdash.bootWindowHost(ipcMain)
      } catch (error) {
        // A partition folder that could not be renamed stops the start: say so, the next one tries again.
        createLogger('window').error({ err: error }, 'FAILED to boot the window host')
        fatalSessionpageBoot(error)
        return
      }
      sessionpageReady.installWindowServices(emdash)
    }
    if (emdash && SERVER_MODE) {
      const identity = sessionpageReady.installDeliveryAndIdentity(emdash)
      await sessionpageReady.publishSessionOwner(emdash)
      const actions = sessionpageReady.installSessionActions(emdash, identity)
      const boot = sessionpageReady.bootSessionHost(emdash, actions)
      sessionHostBoot = boot.boot
      await boot.ready
    }
    startHostRuntime()
    if (SERVER_MODE) return launchServer(sessionHostBoot)
    launchDesktop()
    // @@@boot-smoke scripts/appimage-boot-smoke.sh and windows-boot-smoke.mjs wait for these words.
    createLogger('window').info('window boot OK')
  }
  return startDesktop
}
