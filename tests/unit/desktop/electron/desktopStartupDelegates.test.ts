import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }

function statementOf(sourceText: string, name: string): string {
  const file = ts.createSourceFile('desktop.ts', sourceText, ts.ScriptTarget.ES2022)
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement.getText(file)
    if (ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration =>
      ts.isIdentifier(declaration.name) && declaration.name.text === name)) return statement.getText(file)
  }
  throw new Error(`Missing desktop startup binding ${name}`)
}

const factories: Record<string, readonly [name: string, path: string]> = {
  createWindow: ['createMainWindowHost', 'main-window.ts'],
  focusMainWindow: ['createMainWindowFocus', 'main-window.ts'],
  createDeviceSessionpageBridge: ['createDeviceSessionpageBridgeFactory', 'device-sessionpage-bridge.ts'],
  startDeviceRuntimeWhenRendererReady: ['createDeviceRuntimeStarter', 'device-runtime-start.ts'],
  desktopClosureV2Host: ['createDesktopClosureV2Host', 'account-closure-host.ts'],
}

function wiring<T extends (...args: never[]) => unknown>(name: string, globals: object): T {
  const statement = statementOf(source, name)
  if (statement.startsWith('const ')) {
    const [factory, path] = factories[name]
    if (!(factory in globals)) {
      const helper = readFileSync(new URL(`../../../../apps/desktop/electron/${path}`, import.meta.url), 'utf8')
      const { outputText } = ts.transpileModule(`${statementOf(helper, factory)}\nexports.${factory}`, { compilerOptions })
      const factoryValue = runInNewContext(outputText, Object.assign(globals, { exports: {} }))
      Object.assign(globals, { [factory]: factoryValue })
    }
  }
  const { outputText } = ts.transpileModule(`${statement}\n${name}`, { compilerOptions })
  return runInNewContext(outputText, globals) as T
}

describe('desktop startup delegates', () => {
  it('registers update callbacks before reading the updater host', async () => {
    const file = ts.createSourceFile('main.ts', source, ts.ScriptTarget.ES2022)
    const registration = file.statements.find(statement => ts.isExpressionStatement(statement)
      && ts.isCallExpression(statement.expression)
      && statement.expression.expression.getText(file) === 'registerAppServicesIpcHandlers')
    if (!registration) throw new Error('Missing app services registration')
    const delegates = file.statements.filter(statement => ts.isFunctionDeclaration(statement)
      && ['downloadUpdate', 'installUpdate'].includes(statement.name?.text ?? ''))
    const { outputText } = ts.transpileModule([registration, ...delegates].map(statement => statement.getText(file)).join('\n'), { compilerOptions })
    const downloadUpdate = vi.fn()
    const pending = Promise.resolve()
    const installUpdate = vi.fn(() => pending)
    type UpdateCallbacks = { downloadUpdate: () => void; installUpdate: () => Promise<void> }
    const registerAppServicesIpcHandlers = vi.fn((_deps: UpdateCallbacks) => {})
    const readUpdater = vi.fn<() => UpdateCallbacks>(() => { throw new Error('Updater was read before initialization') })
    runInNewContext(outputText, {
      registerAppServicesIpcHandlers, collectFeedbackAttachments: vi.fn(), forwardRendererLog: vi.fn(),
      get updateHost() { return readUpdater() },
    })
    expect(registerAppServicesIpcHandlers).toHaveBeenCalledTimes(1)
    expect(readUpdater).not.toHaveBeenCalled()
    readUpdater.mockReturnValue({ downloadUpdate, installUpdate })
    const [registered] = registerAppServicesIpcHandlers.mock.calls[0]
    registered.downloadUpdate()
    expect(registered.installUpdate()).toBe(pending)
    expect(downloadUpdate).toHaveBeenCalledTimes(1)
    expect(installUpdate).toHaveBeenCalledTimes(1)
  })

  it('restores a minimized window, shows it if needed, and then focuses it', () => {
    const order: string[] = []
    const window = {
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => true),
      restore: () => order.push('restore'),
      isVisible: vi.fn(() => false),
      show: () => order.push('show'),
      focus: () => order.push('focus'),
    }
    const globals = { state: { mainWindow: null as typeof window | null } }
    const focus = wiring<() => void>('focusMainWindow', globals)
    focus()
    globals.state.mainWindow = window
    window.isDestroyed.mockReturnValueOnce(true)
    focus()
    expect(order).toEqual([])
    focus()
    window.isMinimized.mockReturnValue(false)
    window.isVisible.mockReturnValue(true)
    focus()
    expect(order).toEqual(['restore', 'show', 'focus', 'focus'])
  })

  it('creates a hidden initial window and loads an activation window by default', () => {
    const createMainWindow = vi.fn<(load: boolean, deps: {
      mainWindow(): object | null
      assignMainWindow(window: object): void
      mainRendererDocument(): number
      setMainRendererDocument(value: number): void
    }) => void>()
    const noop = () => undefined
    const globals = {
      createMainWindow, state: { mainWindow: null as object | null, isQuitting: false, mainRendererDocument: 0 },
      windowBackground: noop, IS_TEST_MODE: true, trayHost: { currentTray: noop },
      maybeShowCloseToTrayHint: noop, menuCloseRouting: {},
      handleMainRendererGone: noop, mainRendererResponsiveness: {}, loadMainWindowContents: noop,
    }
    const create = wiring<(load?: boolean) => void>('createWindow', globals)
    create(false)
    create()
    expect(createMainWindow.mock.calls.map(([load]) => load)).toEqual([false, true])
    const deps = createMainWindow.mock.calls[0][1]
    const newWindow = {}
    deps.assignMainWindow(newWindow)
    deps.setMainRendererDocument(3)
    expect(deps.mainWindow()).toBe(newWindow)
    expect(deps.mainRendererDocument()).toBe(3)
  })

  it('starts the device runtime with live host, owner and window ports', () => {
    const startDeviceRuntime = vi.fn<(deps: {
      mainWindow(): object | null
      deviceRuntimeHost(): object | null
      setDeviceRuntimeHost(host: object): void
      signedInProvider(): unknown
    }) => void>()
    const noop = () => undefined
    const signedInProvider = vi.fn(noop)
    const globals = {
      startDeviceRuntime, state: { mainWindow: null as object | null, deviceRuntimeHost: null as object | null }, signedIn: { provider: signedInProvider }, anotherAccount: noop, restartForAccount: noop,
      SERVER_MODE: false, ACCOUNT_HELD: false, accountProcessHost: null, stableMcpPersistence: noop, integrationMcp: { serversFor: noop }, integrationMcpLogger: {},
      loadEmdashBridge: noop, ensureServerTunnelEndpoint: noop, desktopClosureHost: noop,
      createPrimaryDeviceRpcHandlers: noop, uploadHeldFile: noop, deviceLabelOption: noop, localCapabilities: noop, localDeviceId: noop,
      createDeviceSessionpageBridge: noop, onLocalAgentRosterRemoved: noop, claimFreeCreditsForOwner: noop,
      showAuthExpiredNotification: noop, serverDeviceRemovedHandler: noop,
    }
    const start = wiring<() => void>('startDeviceRuntimeWhenRendererReady', globals)
    expect(startDeviceRuntime).not.toHaveBeenCalled()
    start()
    const deps = startDeviceRuntime.mock.calls[0][0]
    const host = {}, window = {}
    deps.setDeviceRuntimeHost(host)
    globals.state.mainWindow = window
    expect(deps.deviceRuntimeHost()).toBe(host)
    expect(deps.mainWindow()).toBe(window)
    expect(deps.signedInProvider).toBe(signedInProvider)
    expect(signedInProvider).not.toHaveBeenCalled()
    expect(startDeviceRuntime.mock.calls[0][0]).toMatchObject({ accountProcessesOwnDevice: false })
  })

  it('builds the device bridge only on demand and passes the live auth and device sources', async () => {
    const buildDeviceSessionpageBridge = vi.fn((deps: { authProvider(): object | null; localDeviceId(): Promise<string> }) => deps)
    const noop = () => undefined
    const localDeviceId = vi.fn(async () => 'local')
    const globals = {
      buildDeviceSessionpageBridge, localDeviceId, state: { authProvider: null as object | null },
      getSessionpageLocalDelivery: noop, stopSessionpageAgent: noop, retireSessionpageAgent: noop,
      ensureSessionpageSessionReady: noop, applyAgentModelSelectionOnDevice: noop, desktopAuthProvider: noop, loadEmdashBridge: noop,
    }
    const create = wiring<() => ReturnType<typeof buildDeviceSessionpageBridge>>('createDeviceSessionpageBridge', globals)
    expect(buildDeviceSessionpageBridge).not.toHaveBeenCalled()
    const bridge = create()
    const auth = {}
    globals.state.authProvider = auth
    expect(bridge.authProvider()).toBe(auth)
    expect(localDeviceId).not.toHaveBeenCalled()
    await expect(bridge.localDeviceId()).resolves.toBe('local')
    create()
    expect(buildDeviceSessionpageBridge).toHaveBeenCalledTimes(2)
  })

  it('keeps one closure host cache, a pending readiness gate and a live account reader', async () => {
    const boot = Promise.withResolvers<void>()
    const host = {}
    const createHost = vi.fn((_deps: { auth(): Promise<unknown> }) => host)
    const loadEmdashBridge = vi.fn(() => ({ createDesktopAccountClosureV2Host: createHost }))
    const noop = () => undefined
    const pending = { userId: 'account' }
    const accountId = vi.fn(() => pending.userId)
    const helper = readFileSync(new URL('../../../../apps/desktop/electron/account-closure-host.ts', import.meta.url), 'utf8')
    const { outputText } = ts.transpileModule(`${helper}\nexports.createDesktopClosureV2Host`, { compilerOptions })
    const imports = {
      app: { getPath: () => '/profile' },
      resolveGuguHome: () => '/home',
      getSupabaseUrl: () => 'https://fixture.invalid',
      getSupabaseAnonKey: () => 'anon',
      closureV2Auth: (auth: unknown) => auth,
    }
    const createFactory: typeof import('../../../../apps/desktop/electron/account-closure-host').createDesktopClosureV2Host =
      runInNewContext(outputText, { exports: {}, require: () => imports, process: { env: {} } })
    const createDesktopClosureV2Host = vi.fn(createFactory)
    const globals = {
      createDesktopClosureV2Host, desktopClosureReady: boot, loadEmdashBridge,
      desktopClosureHost: noop, localDeviceId: noop, bootedSessionLife: noop, signedIn: { accountId },
      closureAccounts: null, state: { pushedHumanAuth: pending },
    }
    const read = wiring<() => Promise<object>>('desktopClosureV2Host', globals)
    const [readDeps] = createDesktopClosureV2Host.mock.calls[0]
    expect(readDeps().humanAuthUserId).toBe(accountId)
    const first = read()
    const second = read()
    expect(loadEmdashBridge).not.toHaveBeenCalled()
    boot.resolve()
    await expect(first).resolves.toBe(host)
    await expect(second).resolves.toBe(host)
    await expect(read()).resolves.toBe(host)
    expect(createHost).toHaveBeenCalledTimes(1)
    expect(accountId).not.toHaveBeenCalled()

    const { auth } = createHost.mock.calls[0][0]
    await expect(auth()).resolves.toBe(pending)
    globals.state.pushedHumanAuth = { userId: 'next-account' }
    await expect(auth()).resolves.toBe(globals.state.pushedHumanAuth)
  })
})
