import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const names = ['desktopClosureHost', 'stopDesktopOwnedResources']
const directory = new URL('../../../../apps/desktop/electron/', import.meta.url)
const source = ts.createSourceFile('main.ts', readFileSync(new URL('main.ts', directory), 'utf8'), ts.ScriptTarget.ESNext, true)
const declarations = source.statements.filter(statement => ts.isVariableStatement(statement) &&
  statement.declarationList.declarations.some(declaration => names.some(name => declaration.name.getText(source) === name)))
if (declarations.length !== names.length) throw new Error('Missing desktop owned lifecycle bindings')

function factory(file: string, name: string) {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, directory), 'utf8'), ts.ScriptTarget.ESNext, true)
  const declaration = source.statements.find(statement =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === name)
  if (!declaration) throw new Error(`Missing lifecycle port factory: ${name}`)
  return declaration.getText(source)
}

const { outputText } = ts.transpileModule([
  factory('desktop-closure-host-port.ts', 'createDesktopClosureHostPort'),
  factory('desktop-exit-lifecycle.ts', 'createDesktopOwnedResourceStopper'),
  ...declarations.map(statement => statement.getText(source)),
  `;({ ${names.join(', ')} })`,
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })

type ClosureFixturePorts = {
  serverMode: boolean
  desktopClosureBootReady(): boolean
  desktopClosureService(): unknown
  setDesktopClosureService(service: object): unknown
  pushedHumanAuth(): unknown
  setPushedHumanAuth(auth: object): void
  humanAuthUserId(): unknown
  humanAuthRevision(): number
  setHumanAuthRevision(revision: number): void
  onHumanAuthSessionChanged(): unknown
}

type ShutdownFixturePorts = {
  primaryGuguMcpHost(): unknown
  setPrimaryGuguMcpHost(host: object): void
  sessionpageLocalSessionSource(): unknown
  setSessionpageLocalSessionSource(source: object): void
  deviceActionsRuntimeInstance(): unknown
  tunnelEndpoint(): unknown
}

function setup() {
  const closure = {}
  const stopped = Promise.resolve()
  const globals = {
    exports: {},
    SERVER_MODE: true,
    desktopClosureBootReady: false,
    loadEmdashBridge: vi.fn(),
    desktopClosureService: undefined as object | undefined,
    pushedHumanAuth: undefined as object | undefined,
    accountId: vi.fn(),
    sessionLifeBooted: false,
    deviceRuntimeHost: null,
    bootedSessionLife: vi.fn(),
    humanAuthRevision: 1,
    errorSummaryConsent: undefined,
    projectionDeviceRuntime: {},
    nativeFiles: {},
    onHumanAuthSessionChanged: vi.fn(),
    getDesktopClosureHost: vi.fn((_deps: ClosureFixturePorts) => closure),
    reportShutdownPhase: vi.fn(),
    remoteFileOpenDirectories: new Set(),
    setLocalSessionActionDispatcher: vi.fn(),
    primaryGuguMcpHost: null as object | null,
    deviceActionsRuntimeInstance: null as object | null,
    peekDeviceActionsRuntime: (): object | null => globals.deviceActionsRuntimeInstance,
    closeTunnelMachines: vi.fn(),
    serverTunnelHost: { currentEndpoint: vi.fn() },
    sessionpageLocalSessionSource: null as object | null,
    emdashBridge: null,
    runDesktopOwnedShutdown: vi.fn((_deps: ShutdownFixturePorts) => stopped),
  }
  const ports: {
    desktopClosureHost(): object
    stopDesktopOwnedResources(): Promise<void>
  } = runInNewContext(outputText, globals)
  return { globals, ports, closure, stopped }
}

it('delegates account closure with live state and the existing account callbacks', () => {
  const { globals, ports, closure } = setup()
  expect(ports.desktopClosureHost()).toBe(closure)
  const [[wiring]] = globals.getDesktopClosureHost.mock.calls
  expect(wiring.serverMode).toBe(true)
  expect(wiring.humanAuthUserId).toBe(globals.accountId)
  expect(wiring.onHumanAuthSessionChanged).toBe(globals.onHumanAuthSessionChanged)
  expect(wiring.desktopClosureBootReady()).toBe(false)
  globals.desktopClosureBootReady = true
  expect(wiring.desktopClosureBootReady()).toBe(true)

  const service = { id: 'service' }
  const auth = { id: 'auth' }
  expect(wiring.setDesktopClosureService(service)).toBe(service)
  wiring.setPushedHumanAuth(auth)
  wiring.setHumanAuthRevision(2)
  expect(wiring.desktopClosureService()).toBe(service)
  expect(wiring.pushedHumanAuth()).toBe(auth)
  expect(wiring.humanAuthRevision()).toBe(2)
})

it('delegates owned shutdown and preserves resource reads and writes', () => {
  const { globals, ports, stopped } = setup()
  expect(ports.stopDesktopOwnedResources()).toBe(stopped)
  const [[wiring]] = globals.runDesktopOwnedShutdown.mock.calls
  expect(wiring.tunnelEndpoint).toBe(globals.serverTunnelHost.currentEndpoint)

  const mcp = { id: 'mcp' }
  const source = { id: 'source' }
  const runtime = { id: 'runtime' }
  wiring.setPrimaryGuguMcpHost(mcp)
  wiring.setSessionpageLocalSessionSource(source)
  globals.deviceActionsRuntimeInstance = runtime

  expect(globals.primaryGuguMcpHost).toBe(mcp)
  expect(globals.sessionpageLocalSessionSource).toBe(source)
  expect(wiring.primaryGuguMcpHost()).toBe(mcp)
  expect(wiring.sessionpageLocalSessionSource()).toBe(source)
  expect(wiring.deviceActionsRuntimeInstance()).toBe(runtime)
})
