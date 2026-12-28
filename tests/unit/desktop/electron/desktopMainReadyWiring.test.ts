import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(options: { packaged?: boolean; tier?: string; serverMode?: boolean; ownsLock?: boolean; bridge?: boolean } = {}) {
  const calls: string[] = []
  const record = (name: string) => { calls.push(name) }
  const sessionOwner = Promise.withResolvers<void>()
  const boot = Promise.withResolvers<void>()
  const bridge = {
    setSessionMessageRouter: () => record('message-router'),
    setSessionNameOwner: (owner: string) => { record('task-owner:' + owner); return sessionOwner.promise },
    connectionLocal: { setOwnerConnectionControl: () => record('owner-connections') },
    bootEmdashModule: () => { record('boot-session'); return boot.promise },
    bootWindowHost: () => record('boot-window-host'),
    startSessionpageSearchBackfill: () => record('backfill'),
  }
  const noop = () => undefined
  const recorded = [
    'installHostEgress', 'startPersistedMcpHosts', 'installNativeSleepActivity', 'installNativeResumeSource',
    'registerHostResumeTestSignal', 'cleanupStaleRemoteFileDirectories', 'reapDesktopStartupEngines',
    'installHostLocaleStore', 'enableMacTouchIdPasskeys', 'removeRetiredDesktopCodexRuns',
    'installBuiltRendererProtocol', 'registerDefaultDesktopProtocol', 'setupRendererCommandIpcHandlers',
    'refreshApplicationMenu', 'hydrateLoginShellPath', 'ensureWindowsNpmGlobalBinInPath',
    'installLocalSessionLiveHooks', 'installDesktopPasswordVaultHost', 'installDesktopProjectHost',
    'setSessionpageAgentCardRevoker', 'loadMainWindowContents', 'startDeviceRuntimeWhenRendererReady',
    'resumeDeclaredUploads', 'purgeUpdaterCacheOnce', 'reportInstallerFailuresOnce', 'sweepDesktopStartupSettings',
    'startDesktopServerRuntime', 'fatalSessionpageBoot', 'focusMainWindow',
  ]
  const effects = Object.fromEntries(recorded.map(name => [name, () => { record(name); return Promise.resolve() }]))
  const window = {}
  const windows: object[] = []
  const handlers = new Map<string, () => void>()
  const importedBridge = {
    devicePreferencesNow: noop,
    onDevicePreferencesChanged: () => record('device-preferences-listener'),
    onKeyboardSettingsChanged: () => record('keyboard-listener'),
  }
  const context = {
    ...effects,
    __GUGU_TIER__: options.tier ?? 'production',
    startOnInstalledServer: async () => { record('installed-server'); return true },
    startInstallationCapabilities: () => record('capabilities'),
    questionCardSync: { wake: () => record('questions') },
    app: {
      isPackaged: !!options.packaged,
      getPreferredSystemLanguages: () => ['en-US'], getAppPath: () => '/app', getPath: () => '/data',
      once: noop, on: (name: string, handler: () => void) => { record('register:' + name); handlers.set(name, handler) },
    },
    BrowserWindow: { getAllWindows: () => windows },
    createWindow: (load = true) => { record('create-window:' + load); windows.push(window) },
    powerMonitor: {}, protocol: {}, __filename: '/app/main.js', process: { env: {} },
    createLogger: () => ({ error: noop, info: noop }), console: { log: noop, error: noop, warn: noop },
    HostLocaleStore: class {},
    isDevtoolsLocked: () => false, devtoolsLockLogger: {},
    hasSingleInstanceLock: options.ownsLock ?? true,
    accountProcessHost: options.serverMode ? null : {},
    SERVER_MODE: options.serverMode ?? false, ACCOUNT_HELD: false, IS_TEST_MODE: true,
    onElectronCloudResponse: noop, notifyRendererCloudAnswered: noop,
    getAppGatewayHost: noop, GUGU_LINK_SCHEME: 'gugu', stableMcpPersistence: noop,
    remoteFileTempRoot: '/scratch', recordDeviceSleep: noop, notifyRendererForeground: noop, resumeAccountMessaging: noop, resumeFromNativeSleep: noop,
    state: {
      emdashBridgeModule: null as typeof importedBridge | null,
      authProvider: null, isQuitting: false, deviceRuntimeHost: null, mainWindow: null, crossMachineRequester: null,
      primaryGuguMcpHost: null, emdashBridge: null, desktopClosureBootReady: false, serverAuth: null,
      notifyNativePublicationIdentityChanged: null as (() => void) | null, notifyNativePublicationAuthRefreshed: null as (() => void) | null, adoptCloudSessionNames: null,
      reconcileSessionpagePlatformOnResume: null, sessionpageArchival: undefined, watchOwnerConnections: null,
      sessionpageLocalSessionSource: null,
    },
    loadFixtureBridge: async () => { record('import-bridge'); return importedBridge },
    loadEmdashBridge: () => options.bridge ? new Proxy(bridge, {
      get: (target, name) => Reflect.has(target, name) ? Reflect.get(target, name) : noop,
    }) : null,
    applyDevicePreferences: () => record('device-preferences'), keyboardChanged: noop,
    loginShellEnvSnapshot: noop,
    ensureUtf8Locale: () => { record('server-locale'); return { lang: null } },
    sweepStaleRendezvousSocksNow: async () => 0,
    getSessionpageLocalDelivery: noop, onSessionpageSessionLive: noop, createBootOwnerReader: () => noop,
    readAuth: noop, invokeRendererAuth: noop, createSessionMessageRouter: noop,
    rendererAccountKnown: Promise.withResolvers<void>(),
    createSenderBinding: noop, createLocalSessionsOfAgents: noop, createRemoteCaller: noop, createResolvePrefixes: noop,
    createUnifiedSessionMessage: noop, setLocalSessionActionDispatcher: noop, createLocalSessionActionDispatcher: noop,
    crossMachine: noop, deviceActionCaller: noop, deviceActionsRuntime: noop, localSessionPeers: [],
    installOtherMachines: () => record('other-machines'), installDirectMachines: () => record('direct-machines'),
    installCrossMachineSessionHost: () => record('session-host-actions'), ensureSessionpageSessionReady: noop, subscribeToLocalSessionStatus: noop,
    kickInboxForAgent: noop, installSessionLifeSourceHost: noop, settleSessionLifeSources: noop,
    getSessionpageAuth: noop, localDeviceId: noop, appPresence: {}, notifyPasswordVault: noop,
    startSessionpageAgentArchivalSync: () => { record('archival-sync'); return { stop: noop } }, installDesktopSessionIdentity: () => ({ provisionDeps: {} }),
    tellRenamedAgentsSession: noop, accountId: () => 'owner',
    startSessionIdentityPublication: () => { record('publish-identity'); return { adoptSessionNames: noop } },
    startNativeInbox: () => { record('native-inbox'); return { dispose: noop, identityChanged: () => record('publication-identity-changed'), authRefreshed: () => record('publication-auth-refreshed') } },
    createDesktopOwnerConnectionRuntime: () => ({ watch: noop, dispose: noop }),
    createDesktopSessionAdmission: () => noop, desktopClosureHost: noop, revokeAgentCards: noop,
    installSessionpagePlatformRecovery: () => ({ sessionpagePlatformHooks: {}, reconcile: noop }),
    createLandChatPageFirstTurn: noop, getLocalDeviceSelfSnapshot: noop, envelopeSenderIdentities: noop,
    SESSION_SHELL_CHANNELS: { ensureAgentAddress: 'ensure' }, ipcMain: { removeHandler: noop }, handleShellChannel: noop,
    createHostLocalSessionSource: noop,
    createSessionMcpStartupHooks: () => ({}), createSessionpageMcpInjector: noop, appActionsFor: noop, currentAppGatewayHost: noop,
    runLocalSessionAction: noop, sessionSocialBridge: {}, createDesktopSessionTuiHostContext: () => ({ provisionDeps: {} }),
    createSessionpagePtyHook: noop, createEmdashPtySessionpageHook: noop, autonomyDebugLogger: {},
    createEmdashPtyChatStartupEnvelope: noop, createEmdashPtySessionpageTeardown: noop,
    desktopClosureReady: { resolve: noop, reject: noop }, createDeviceSessionpageBridge: noop, startSessionpageAgentRehydration: noop, resumeAccountClosureV2: noop,
    watchPlatformCredentialsBoot: noop, refreshPlatformCredentials: noop, syncResourceMonitorPermission: noop,
    watchSessionLifeBoot: noop, restorePlatformRelaySessions: noop, desktopAuthProvider: noop, liveTmuxSessionIds: noop,
    createPlatformDraftText: noop,
    startSessionBootRoster: () => record('register-roster'), createSessionpageBootContinuation: () => () => record('session-continuation'),
    remoteShellHandlers: {}, desktopFiles: {}, createPrimaryDeviceRpcHandlers: noop, ensureServerTunnelEndpoint: noop,
    sshMachineStore: null, appCallerSessionContext: noop, sessionpageActivityLogger: {}, ownedAgentsChanged: noop,
    updateChecks: { startAutomatic: () => record('auto-update') }, signalExit: { stopping: noop }, killEnginesOnCrash: noop,
    trayHost: { startTray: () => record('start-tray') },
    integrationMcp: { ensureHost: noop },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const marker = 'app.whenReady().then(() => startDesktop('
  const start = source.indexOf(marker)
  const end = source.indexOf('.catch(createStartupFailureHandler(', start)
  if (start < 0 || end < 0) throw new Error('Missing desktop ready callback')
  const wiringStart = source.indexOf('const startDesktop = createDesktopReadyStages(')
  if (wiringStart < 0) throw new Error('Missing desktop ready stage wiring')
  const config = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  const ready = readFileSync(new URL('../../../../apps/desktop/electron/desktop-ready-stages.ts', import.meta.url), 'utf8')
  const readyJs = ts.transpileModule(ready.replace("await import('./sessionpage/emdash-main-bridge')", 'await loadFixtureBridge()'), config).outputText
  const createDesktopReadyStages = runInNewContext(`${readyJs}\nexports.createDesktopReadyStages`, {
    ...context, exports: {}, require: () => context, loadFixtureBridge: () => context.loadFixtureBridge(),
  })
  const session = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const sessionJs = ts.transpileModule(session, config).outputText
  const createSessionpageReadyStages = runInNewContext(`${sessionJs}\nexports.createSessionpageReadyStages`, {
    ...context, exports: {}, require: () => context,
  })
  const callback = source.slice(start + 'app.whenReady().then('.length, end - 1)
  const { outputText } = ts.transpileModule(`${source.slice(wiringStart, start)}\n;(${callback})\n`, config)
  const run = runInNewContext(outputText, Object.assign(context, { createDesktopReadyStages, createSessionpageReadyStages })) as () => Promise<void>
  return { run, calls, context, handlers, windows, sessionOwner, boot }
}

function expectOrder(calls: string[], expected: string[]) {
  let after = -1
  for (const step of expected) {
    const position = calls.indexOf(step, after + 1)
    expect(position, `missing or out of order: ${step} in ${calls.join(', ')}`).toBeGreaterThan(after)
    after = position
  }
}

describe('desktop main ready lifecycle', () => {
  it('can restart on the installed server before probing any services or opening a window', async () => {
    const f = setup({ packaged: true })
    await f.run()
    expect(f.calls).toEqual(['installHostEgress', 'installHostLocaleStore', 'installed-server'])
  })

  it('continues ordinary packaged startup when there is no installed server to switch to', async () => {
    const f = setup({ packaged: true })
    f.context.startOnInstalledServer = async () => { f.calls.push('installed-server'); return false }
    await f.run()
    expectOrder(f.calls, ['installHostEgress', 'installHostLocaleStore', 'installed-server', 'capabilities', 'questions', 'create-window:false'])
    expect(f.calls.filter(call => call === 'installed-server')).toHaveLength(1)
  })

  it('does not consume an installer choice on a packaged beta', async () => {
    const f = setup({ packaged: true, tier: 'beta' })
    await f.run()
    expect(f.calls).not.toContain('installed-server')
    expect(f.calls).toContain('create-window:false')
  })

  it('installs egress even when it does not own the instance lock', async () => {
    const f = setup({ packaged: true, ownsLock: false })
    await f.run()
    expect(f.calls).toEqual(['installHostEgress'])
  })

  it('boots the session host before anything reads its database, and only then serves', async () => {
    const f = setup({ bridge: true, serverMode: true, packaged: true })
    const finished = f.run()
    await vi.waitFor(() => expect(f.calls).toContain('task-owner:owner'))
    expect(f.calls).not.toContain('boot-session')
    f.sessionOwner.resolve()
    await vi.waitFor(() => expect(f.calls).toContain('register-roster'))
    // What reads the session database starts only once the boot migrated it.
    expect(f.calls).not.toContain('archival-sync')
    expect(f.calls).not.toContain('native-inbox')
    f.context.state.notifyNativePublicationIdentityChanged?.()
    expect(f.calls).not.toContain('publication-identity-changed')
    f.boot.resolve()
    await finished
    expect(f.calls.filter(call => call === 'questions')).toHaveLength(1)
    expectOrder(f.calls, [
      'installHostEgress', 'installHostLocaleStore', 'capabilities', 'questions', 'startPersistedMcpHosts', 'reapDesktopStartupEngines',
      'removeRetiredDesktopCodexRuns', 'installBuiltRendererProtocol', 'import-bridge', 'device-preferences', 'hydrateLoginShellPath', 'server-locale',
      'message-router', 'task-owner:owner', 'publish-identity', 'owner-connections', 'boot-session', 'register-roster',
      'archival-sync', 'native-inbox', 'session-continuation', 'startDeviceRuntimeWhenRendererReady', 'resumeDeclaredUploads',
      'sweepDesktopStartupSettings', 'startDesktopServerRuntime',
    ])
    for (const step of ['installed-server', 'boot-window-host', 'create-window:false', 'loadMainWindowContents', 'auto-update', 'start-tray']) {
      expect(f.calls).not.toContain(step)
    }
    f.context.state.notifyNativePublicationIdentityChanged?.()
    expect(f.calls.filter(call => call === 'publication-identity-changed')).toHaveLength(1)
    f.context.state.notifyNativePublicationAuthRefreshed?.()
    expect(f.calls.filter(call => call === 'publication-auth-refreshed')).toHaveLength(1)
  })

  it('starts no session database reader when the boot fails', async () => {
    const f = setup({ bridge: true, serverMode: true })
    const finished = f.run()
    await vi.waitFor(() => expect(f.calls).toContain('task-owner:owner'))
    f.sessionOwner.resolve()
    await vi.waitFor(() => expect(f.calls).toContain('register-roster'))
    f.boot.reject(new Error('migration failed'))
    await finished
    expect(f.calls).toContain('fatalSessionpageBoot')
    expect(f.calls).not.toContain('archival-sync')
    expect(f.calls).not.toContain('native-inbox')
  })

  it('runs server locale and runtime without starting desktop windows, updates or tray', async () => {
    const f = setup({ serverMode: true })
    await f.run()
    expectOrder(f.calls, ['import-bridge', 'hydrateLoginShellPath', 'server-locale', 'startDeviceRuntimeWhenRendererReady',
      'resumeDeclaredUploads', 'sweepDesktopStartupSettings', 'startDesktopServerRuntime'])
    expect(f.calls).not.toContain('create-window:false')
    expect(f.calls).not.toContain('loadMainWindowContents')
    expect(f.calls).not.toContain('auto-update')
    expect(f.calls).not.toContain('start-tray')
  })

  // The account's sessions run in its own process (one database is never open in two): the window boots none of its own,
  // and answers only what is its own (its dialogs, App views, previews) before the page loads.
  it('boots no session host in the desktop window', async () => {
    const f = setup({ bridge: true })
    expect(f.calls).not.toContain('questions')
    await f.run()
    expect(f.calls.filter(call => call === 'questions')).toHaveLength(1)
    expectOrder(f.calls, [
      'installHostEgress', 'installHostLocaleStore', 'capabilities', 'questions', 'setupRendererCommandIpcHandlers',
      'refreshApplicationMenu', 'create-window:false', 'import-bridge', 'device-preferences', 'boot-window-host', 'other-machines',
      'direct-machines', 'loadMainWindowContents', 'startDeviceRuntimeWhenRendererReady', 'resumeDeclaredUploads', 'auto-update',
      'sweepDesktopStartupSettings', 'start-tray', 'register:activate',
    ])
    for (const step of ['installed-server', 'startPersistedMcpHosts', 'message-router', 'session-host-actions', 'publish-identity', 'boot-session', 'register-roster', 'session-continuation']) {
      expect(f.calls).not.toContain(step)
    }
    const activate = f.handlers.get('activate')
    activate?.()
    expect(f.calls.at(-1)).toBe('focusMainWindow')
    f.windows.length = 0
    activate?.()
    expect(f.calls.at(-1)).toBe('create-window:true')
  })

  it('reports a bridge load failure before starting either runtime', async () => {
    const f = setup()
    f.context.loadFixtureBridge = async () => { throw new Error('missing bridge') }
    await f.run()
    expect(f.calls).toContain('fatalSessionpageBoot')
    expect(f.calls).not.toContain('startDeviceRuntimeWhenRendererReady')
    expect(f.calls).not.toContain('start-tray')
  })
})
