import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const directory = new URL('../../../../apps/desktop/electron/', import.meta.url)
const entry = ts.createSourceFile('main.ts', readFileSync(new URL('main.ts', directory), 'utf8'), ts.ScriptTarget.ESNext, true)
const bindings = entry.statements.find(statement => ts.isVariableStatement(statement) &&
  statement.declarationList.declarations.some(declaration => declaration.initializer &&
    ts.isCallExpression(declaration.initializer) &&
    declaration.initializer.expression.getText(entry) === 'createDesktopSessionpageBootPorts'))
const moduleFile = new URL('desktop-sessionpage-boot-ports.ts', directory)
const source = ts.createSourceFile('desktop-sessionpage-boot-ports.ts', readFileSync(moduleFile, 'utf8'), ts.ScriptTarget.ESNext, true)
const factory = source.statements.find(statement =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'createDesktopSessionpageBootPorts')
if (!bindings || !factory) throw new Error('Missing desktop sessionpage boot ports')
const { outputText } = ts.transpileModule([
  factory.getText(source), bindings.getText(entry),
  ';({ fatalSessionpageBoot, ensureSessionpageSessionReady, loadEmdashBridge })',
].join('\n'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })

function setup() {
  const adopted = { label: 'adopted' }
  const modules = { label: 'module' }
  const globals = {
    exports: {},
    sessionpagePlatformRecovery: null as { ensureReady(id: string, trigger: string): Promise<unknown> } | null,
    emdashBridge: null as { label: string } | null,
    emdashBridgeModule: modules,
    fatalBootDeps: {},
    showFatalSessionpageBoot: vi.fn(),
    adoptEmdashBridge: vi.fn((deps: {
      emdashBridgeModule(): unknown
      setEmdashBridge(bridge: { label: string }): void
    }) => {
      deps.setEmdashBridge(adopted)
      return adopted
    }),
    publishSessionHostLocale: vi.fn(),
    notificationGate: {},
    projectionDeviceRuntime: {},
    crossMachine: vi.fn(),
    crossMachineRequester: null,
    mainWindow: null,
    currentHostLocale: vi.fn(),
    readWindowTone: vi.fn(),
    hostThemeColors: undefined,
    selfGuguNumber: vi.fn(),
    hostPresentationListeners: new Set(),
  }
  const ports: {
    fatalSessionpageBoot(err: unknown): void
    ensureSessionpageSessionReady(id: string, trigger: string): Promise<unknown>
    loadEmdashBridge(): unknown
  } = runInNewContext(outputText, globals)
  return { globals, ports, adopted, modules }
}

describe('desktop sessionpage boot ports', () => {
  it('reads the live recovery coordinator and only falls back to ready when it is absent', async () => {
    const { globals, ports } = setup()
    await expect(ports.ensureSessionpageSessionReady('session', 'boot')).resolves.toEqual({ status: 'ready' })

    const result = { status: 'failed', error: 'fixture' }
    const ensureReady = vi.fn(async () => result)
    globals.sessionpagePlatformRecovery = { ensureReady }
    await expect(ports.ensureSessionpageSessionReady('session', 'resume')).resolves.toBe(result)
    expect(ensureReady).toHaveBeenCalledExactlyOnceWith('session', 'resume')
  })

  it('hands fatal startup errors to the same host path', () => {
    const { globals, ports } = setup()
    const failure = new Error('boot fixture')

    ports.fatalSessionpageBoot(failure)

    expect(globals.showFatalSessionpageBoot).toHaveBeenCalledExactlyOnceWith(failure, globals.fatalBootDeps)
  })

  it('adopts the preloaded module once and returns the cached bridge', () => {
    const { globals, ports, adopted, modules } = setup()
    expect(globals.adoptEmdashBridge).not.toHaveBeenCalled()

    expect(ports.loadEmdashBridge()).toBe(adopted)
    expect(ports.loadEmdashBridge()).toBe(adopted)
    expect(globals.adoptEmdashBridge).toHaveBeenCalledOnce()
    const [[deps]] = globals.adoptEmdashBridge.mock.calls
    expect(deps.emdashBridgeModule()).toBe(modules)
    expect(globals.emdashBridge).toBe(adopted)
  })
})
