import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const directory = new URL('../../../../apps/desktop/electron/', import.meta.url)
const entry = ts.createSourceFile('main.ts', readFileSync(new URL('main.ts', directory), 'utf8'), ts.ScriptTarget.ESNext, true)
const bindings = entry.statements.find(statement => ts.isVariableStatement(statement) &&
  statement.declarationList.declarations.some(declaration => declaration.initializer &&
    ts.isCallExpression(declaration.initializer) &&
    declaration.initializer.expression.getText(entry) === 'createDesktopCrossMachinePorts'))
const file = new URL('desktop-cross-machine-ports.ts', directory)
const source = ts.createSourceFile('desktop-cross-machine-ports.ts', readFileSync(file, 'utf8'), ts.ScriptTarget.ESNext, true)
const factory = source.statements.find(statement =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'createDesktopCrossMachinePorts')
if (!bindings || !factory) throw new Error('Missing desktop cross-machine ports')
const { outputText } = ts.transpileModule([
  factory.getText(source), bindings.getText(entry),
  ';({ deviceActionsRuntime, peekDeviceActionsRuntime, linkReaches, crossMachine, deviceActionCaller })',
].join('\n'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })

type Runtime = { label: string }
type Requester = { id: string }

function setup() {
  const sessions = {}
  const caller = {}
  const runtime = { label: 'runtime' }
  const globals = {
    SERVER_MODE: true,
    exports: {},
    deviceRuntimeHost: undefined as object | undefined,
    crossMachineRequester: null as Requester | null,
    emdashBridge: null as object | null,
    sshLinks: null as object | null,
    sshMachineStore: { type: 'ssh' },
    tunnelMachines: { type: 'tunnel' },
    findSshMachine: vi.fn(),
    localDeviceId: vi.fn(async () => 'local-device'),
    requireAuth: vi.fn(),
    desktopAuthProvider: vi.fn(),
    loadEmdashBridge: vi.fn(),
    cloudComputerClient: vi.fn(),
    buildDeviceActionsRuntime: vi.fn((ports: {
      localDeviceId(): Promise<string>
      deviceRuntimeHost(): object | undefined
      SERVER_MODE: boolean
      setDeviceActionsRuntimeInstance(runtime: Runtime): void
    }) => {
      ports.setDeviceActionsRuntimeInstance(runtime)
      return runtime
    }),
    linkReachesDevice: vi.fn(async (_id: string, _ports: {
      sshMachineStore(): object
      tunnelMachines(): object
      requireAuth(): unknown
      findSshMachine(): unknown
    }) => true),
    sharedCrossMachineSessions: vi.fn((_ports: {
      sshLinks(): object | null
      emdashBridge(): object | null
      setCrossMachineRequester(requester: Requester): void
    }) => sessions),
    sharedDeviceActionCaller: vi.fn((_ports: {
      crossMachine(): object
      deviceActionsRuntime(): unknown
      crossMachineRequester(): Requester | null
    }) => caller),
  }

  const ports: {
    deviceActionsRuntime(): Runtime
    peekDeviceActionsRuntime(): Runtime | null
    linkReaches(id: string): Promise<boolean>
    crossMachine(): object
    deviceActionCaller(): object
  } = runInNewContext(outputText, globals)
  return { ports, globals, sessions, caller, runtime }
}

describe('desktop cross-machine and action ports', () => {
  it('leaves the runtime lazy, caches the builder result, and reads the current device host', async () => {
    const { globals, ports, runtime } = setup()
    expect(ports.peekDeviceActionsRuntime()).toBeNull()
    expect(globals.buildDeviceActionsRuntime).not.toHaveBeenCalled()
    expect(ports.deviceActionsRuntime()).toBe(runtime)
    expect(ports.deviceActionsRuntime()).toBe(runtime)
    expect(ports.peekDeviceActionsRuntime()).toBe(runtime)
    expect(globals.buildDeviceActionsRuntime).toHaveBeenCalledOnce()
    const [[wiring]] = globals.buildDeviceActionsRuntime.mock.calls
    expect(wiring.SERVER_MODE).toBe(true)
    await expect(wiring.localDeviceId()).resolves.toBe('local-device')
    globals.deviceRuntimeHost = {}
    expect(wiring.deviceRuntimeHost()).toBe(globals.deviceRuntimeHost)
  })

  it('uses the owned host to resolve SSH and tunnel routes with the existing account port', async () => {
    const { globals, ports } = setup()

    await expect(ports.linkReaches('remote')).resolves.toBe(true)

    const [[id, wiring]] = globals.linkReachesDevice.mock.calls
    expect(id).toBe('remote')
    expect(wiring.sshMachineStore()).toBe(globals.sshMachineStore)
    expect(wiring.tunnelMachines()).toBe(globals.tunnelMachines)
    expect(wiring.requireAuth).toBe(globals.requireAuth)
    expect(wiring.findSshMachine).toBe(globals.findSshMachine)
  })

  it('reads the current SSH and bridge ports and shares new requesters with the device action caller', () => {
    const { globals, ports, sessions, caller, runtime } = setup()
    expect(globals.sharedCrossMachineSessions).not.toHaveBeenCalled()
    expect(ports.crossMachine()).toBe(sessions)
    expect(ports.deviceActionCaller()).toBe(caller)
    const [[sessionWiring]] = globals.sharedCrossMachineSessions.mock.calls
    const [[actionWiring]] = globals.sharedDeviceActionCaller.mock.calls
    expect(actionWiring.crossMachine).toBe(ports.crossMachine)
    expect(actionWiring.deviceActionsRuntime()).toBe(runtime)
    expect(actionWiring.crossMachineRequester()).toBeNull()

    const requester = { id: 'requester' }
    sessionWiring.setCrossMachineRequester(requester)
    globals.sshLinks = {}
    globals.emdashBridge = {}

    expect(actionWiring.crossMachineRequester()).toBe(requester)
    expect(sessionWiring.sshLinks()).toBe(globals.sshLinks)
    expect(sessionWiring.emdashBridge()).toBe(globals.emdashBridge)
  })
})
