import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/session/main/boot-host-surfaces.ts', import.meta.url)
const source = ts.createSourceFile('boot-host-surfaces.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const phases = source.statements.filter(statement => ts.isFunctionDeclaration(statement) && (
  statement.name?.text === 'bootEmbeddedSessionHostSurfaces' || statement.name?.text === 'registerEmbeddedSessionHostRpc'
))
if (phases.length !== 2) throw new Error('Missing embedded host surface startup phases')
const { outputText } = ts.transpileModule(phases.map(statement => statement.getText(source)).join('\n'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

function setup(isPackaged = false, dev: object | null = null, headless = false) {
  const electron = {}
  const device = {}
  const ipc = {}
  const route = {}
  const transport = {}
  const trace: string[] = []
  const globals = {
    app: { isPackaged, getVersion: vi.fn(() => 'fixture-version') },
    BrowserWindow: {},
    MessageChannelMain: {},
    setRemotePaneOpener: vi.fn(),
    setRemoteSessionViewers: vi.fn(),
    sharedRemotePaneRoute: () => route,
    createElectronHostIpc: vi.fn(() => { trace.push('electron'); return electron }),
    maybeStartDevWsHost: vi.fn(async () => { trace.push('dev'); return dev }),
    installDeviceSessionHost: vi.fn((_deps: { appVersion(): string }) => { trace.push('device'); return device }),
    installDevicePaneRelay: vi.fn(() => trace.push('relay')),
    composeHostIpc: vi.fn(() => { trace.push('compose'); return transport }),
    bootSessionHostCore: vi.fn(async () => { trace.push('boot') }),
    rpcRouter: {},
    withRpcLogging: vi.fn((_ipc: object) => ipc),
    registerRPCRouter: vi.fn(),
  }
  const exports = {} as {
    bootEmbeddedSessionHostSurfaces(ipcMain: object, headless: boolean, boot: typeof globals.bootSessionHostCore): Promise<void>
    registerEmbeddedSessionHostRpc(ipcMain: object): void
  }
  runInNewContext(outputText, { ...globals, exports })
  return {
    ...globals, ...exports, electron, device, ipc, route, transport, trace,
    bootEmdashModule: (ipcMain: object) => exports.bootEmbeddedSessionHostSurfaces(ipcMain, headless, globals.bootSessionHostCore),
  }
}

it.each([false, true])('composes Electron, devices, and optional dev host in order (dev %s)', async (hasDev) => {
  const dev = hasDev ? {} : null
  const fixture = setup(false, dev)
  const ipcMain = {}

  await fixture.bootEmdashModule(ipcMain)

  expect(fixture.trace).toEqual(['electron', 'dev', 'device', 'relay', 'compose', 'boot'])
  expect(fixture.createElectronHostIpc).toHaveBeenCalledWith({
    ipcMain, BrowserWindow: fixture.BrowserWindow, MessageChannelMain: fixture.MessageChannelMain,
  })
  const [[deviceWiring]] = fixture.installDeviceSessionHost.mock.calls
  expect(deviceWiring.appVersion()).toBe('fixture-version')
  expect(fixture.installDevicePaneRelay).toHaveBeenCalledWith(fixture.device, fixture.route)
  const surfaces = [fixture.electron, fixture.device]
  if (dev) surfaces.push(dev)
  expect(fixture.composeHostIpc).toHaveBeenCalledWith(surfaces)
  expect(fixture.bootSessionHostCore).toHaveBeenCalledWith({ hostIpc: fixture.transport, browserFeatures: true })
})

it.each([false, true])('selects one remote route for headless mode %s', async (headless) => {
  const fixture = setup(false, null, headless)
  await fixture.bootEmdashModule({})

  const selected = headless ? fixture.setRemotePaneOpener : fixture.setRemoteSessionViewers
  const other = headless ? fixture.setRemoteSessionViewers : fixture.setRemotePaneOpener
  expect(selected).toHaveBeenCalledExactlyOnceWith(fixture.route)
  expect(other).not.toHaveBeenCalled()
})

it.each([false, true])('registers the same router with RPC logging only outside packaged builds (packaged %s)', (isPackaged) => {
  const fixture = setup(isPackaged)
  const ipcMain = {}

  fixture.registerEmbeddedSessionHostRpc(ipcMain)

  if (isPackaged) expect(fixture.withRpcLogging).not.toHaveBeenCalled()
  else expect(fixture.withRpcLogging).toHaveBeenCalledExactlyOnceWith(ipcMain)
  expect(fixture.registerRPCRouter).toHaveBeenCalledExactlyOnceWith(
    fixture.rpcRouter, isPackaged ? ipcMain : fixture.ipc,
  )
})
