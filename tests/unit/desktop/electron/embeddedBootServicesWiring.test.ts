import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(browserFeatures: boolean) {
  const order: string[] = []
  const action = (name: string) => vi.fn(() => { order.push(name) })
  const wait = (name: string) => vi.fn(async () => { order.push(name) })
  const presence = Promise.withResolvers<void>()
  const stopActivity = vi.fn()
  const sweepAppSessionLeftovers = action('clear-extensions')
  const globals = {
    process: { env: {} },
    browserFeatures, presenceReconciliation: presence.promise, stopActivityCollector: undefined as (() => void) | undefined,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    searchService: { initialize: action('search') },
    workspaceFileIndexService: { initialize: action('file-index') },
    migrateLegacyBrowserPartitionDirs: action('browser-partitions'),
    sweepAppSessionLeftovers,
    appsService: () => ({ list: () => {
      sweepAppSessionLeftovers()
      return { extensions: [] }
    } }),
    app: { getPath: () => '/test/profile' },
    pruneSessionSnapshots: vi.fn(),
    ensurePreinstalledApps: action('preinstalled-apps'),
    syncAppBackgrounds: action('extension-backgrounds'),
    firstRun: { start: action('first-run') },
    autoUpdateAtBoot: action('app-updates'),
    projectSettingsService: { initialize: action('project-settings') },
    prSyncScheduler: { initialize: action('pr-sync') },
    installActivityCollector: vi.fn(() => { order.push('activity'); return stopActivity }),
    automationsService: { start: action('automations') },
    appService: { initialize: action('app-service') },
    appSettingsService: {
      initialize: wait('app-settings'),
      get: vi.fn(async (name: string) => { order.push(name); return name }),
    },
    settleTerminalEnabled: wait('terminal-settings'),
    upgradeProjectPinsToSidebarOnce: action('sidebar-pins'),
    setBrowserCorsRelaxationSettings: action('apply-browser'),
    promptLibraryService: { initialize: wait('prompt-library') },
    setAgentNotificationPorts: action('notification-opener'), openLink: vi.fn(),
    agentBannerClicked: vi.fn(async () => true),
    agentStatusWriter: { initialize: action('status-writer'), on: action('status-listener') },
    installSessionsGoneFeed: action('sessions-gone-feed'), onSessionsGone: vi.fn(() => () => {}), noteDatabaseActivity: vi.fn(),
    agentHookService: { initialize: wait('agent-hooks') },
    initializeAcpRuntimeProcess: wait('acp-worker'),
    initializeAgentConfigRuntimeProcess: wait('agent-config-worker'),
    readCurrentCodexUsage: action('codex-usage'),
    acpAgentStatusBridge: { initialize: action('acp-status') },
    installPlatformCheckpointFeed: action('platform-checkpoint'),
    installRunIntervalRecorder: action('run-intervals'), sessionEvents: {},
    sessionBootTasks: { runSync: (_stage: string, _key: string, work: () => void) => work() },
    installDeferredMessageDelivery: action('deferred'), installIdleReclaim: action('idle-reclaim'),
    installAppAgentChangeFeed: action('extension-feed'),
    setSessionStatusFeed: action('session-status-feed'), onAgentStatus: vi.fn(() => () => {}),
    setConnectionConfigRootResolver: action('connection-config'), connectionConfigRoot: vi.fn(),
    setSessionWake: action('session-wake'), ensureEmdashSession: vi.fn(),
    setSessionCancel: action('session-cancel'), cancelSessionTurn: vi.fn(),
    setGuguToolsOffReader: action('mcp-tools'), mcpLibraryService: {},
    encryptedAppSecretsStore: { deleteSecret: wait('retired-secret') },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/boot-services.ts', import.meta.url), 'utf8')
  const exports = {} as typeof import('../../../../apps/desktop/electron/session/main/boot-services')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(outputText, { exports, require: () => globals })
  const hostPath = '../../../../apps/desktop/electron/session/main/core/apps/host-app-management.ts'
  const hostSource = readFileSync(new URL(hostPath, import.meta.url), 'utf8')
  const appStartup = {} as typeof import('../../../../apps/desktop/electron/session/main/core/apps/host-app-management')
  const hostModule = ts.transpileModule(hostSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(hostModule.outputText, { exports: appStartup, require: () => globals })
  const run = async () => {
    exports.prepareSessionHostApps(browserFeatures, () => appStartup.prepareAppHostAtBoot(browserFeatures, globals.firstRun))
    await exports.initializeSessionHostSettings(stop => { globals.stopActivityCollector = stop })
    exports.connectSessionHostServices({
      ...globals,
      ensureEmdashSession: vi.fn(),
      cancelSessionTurn: vi.fn(),
    })
  }
  return { globals, run, order, presence, stopActivity }
}

describe('embedded startup services', () => {
  it('keeps app background activation before runtime services and installs status sinks first', async () => {
    const f = setup(true)
    f.globals.sweepAppSessionLeftovers.mockImplementationOnce(() => { throw new Error('leftover cleanup failed') })
    await f.run()
    expect(f.globals.log.warn).toHaveBeenCalledWith('extensions: failed to sweep session leftovers', expect.objectContaining({ error: expect.any(Error) }))
    expect(f.order).toEqual([
      'search', 'file-index', 'browser-partitions', 'preinstalled-apps', 'extension-backgrounds', 'first-run', 'app-updates',
      'project-settings', 'pr-sync', 'activity', 'app-service', 'app-settings', 'terminal-settings',
      // Schedules start once the terminal switch has a value: one already due asks it at once.
      'automations', 'sidebar-pins', 'browser', 'apply-browser', 'prompt-library', 'notification-opener',
      'status-writer', 'sessions-gone-feed', 'status-listener', 'agent-hooks', 'acp-worker', 'agent-config-worker',
      'codex-usage', 'acp-status', 'platform-checkpoint', 'run-intervals', 'idle-reclaim', 'extension-feed', 'session-status-feed',
      'connection-config', 'session-wake', 'session-cancel', 'mcp-tools', 'retired-secret',
    ])
    expect(f.globals.stopActivityCollector).toBe(f.stopActivity)
  })

  it('joins an agent banner to the account window and its click to the session opener', async () => {
    const f = setup(true)
    await f.run()
    const [ports] = f.globals.setAgentNotificationPorts.mock.calls[0] as unknown as [{
      bannerClicked(banner: object): Promise<boolean>; open: unknown
    }]
    const banner = { title: 'Codex', body: 'Your agent needs your approval', silent: false }
    await expect(ports.bannerClicked(banner)).resolves.toBe(true)
    expect(f.globals.agentBannerClicked).toHaveBeenCalledExactlyOnceWith(banner)
    expect(ports.open).toBe(f.globals.openLink)
  })

  it('keeps the session status feed on headless hosts and defers only delivery for presence I/O', async () => {
    const f = setup(false)
    await f.run()
    expect(f.globals.migrateLegacyBrowserPartitionDirs).not.toHaveBeenCalled()
    expect(f.globals.installAppAgentChangeFeed).not.toHaveBeenCalled()
    expect(f.globals.setSessionStatusFeed).toHaveBeenCalledExactlyOnceWith(f.globals.onAgentStatus)
    expect(f.globals.installDeferredMessageDelivery).not.toHaveBeenCalled()
    f.presence.resolve()
    await f.presence.promise
    // ACP rows are handed to session-life (GUYI-AI/gugu-dev#1992).
    expect(f.globals.installDeferredMessageDelivery).toHaveBeenCalledExactlyOnceWith(f.globals.agentStatusWriter, { enqueue: expect.any(Function) })
  })
})
