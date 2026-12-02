import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/desktop-server-update-stage.ts', import.meta.url)
const source = ts.createSourceFile('desktop-server-update-stage.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const stage = source.statements.find(statement =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'installDesktopServerUpdateRuntime')
if (!stage) throw new Error('Missing desktop single-server update stage')
const { outputText } = ts.transpileModule(stage.getText(source) + `
installDesktopServerUpdateRuntime({
  loadEmdashBridge, stopServerActivity, startServerActivity,
  currentDeviceRuntimeHost: () => deviceRuntimeHost, exitOnSignal,
})`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

type RuntimePorts = {
  isBusy(): boolean
  versionSwitchActivity(): object | undefined
  beforeSwitch(): () => void
  announce(): Promise<void>
  shutdown(): void
}

function setup(single = true, updaterAvailable = true) {
  const trace: string[] = []
  const bindRuntime = vi.fn<(_ports: RuntimePorts) => void>()
  const bridge = { sessionpageVersionSwitchActivity: vi.fn<() => { busy: boolean } | undefined>() }
  const globals = {
    exports: {},
    isSingleServerRun: () => single,
    singleServerUpdater: vi.fn(() => updaterAvailable ? { bindRuntime } : undefined),
    loadEmdashBridge: vi.fn(() => bridge),
    deviceRuntimeHost: undefined as { notifyHostInfoChanged(): Promise<void> } | undefined,
    app: { getPath: vi.fn(() => '/profile') },
    stopServerActivity: () => trace.push('stop'),
    startServerActivity: () => trace.push('start'),
    noteExitReason: vi.fn(() => trace.push('mark')),
    exitOnSignal: vi.fn(() => trace.push('exit')),
    EXIT_RESTART: 13,
  }
  runInNewContext(outputText, globals)
  return { globals, bindRuntime, trace, bridge }
}

it('binds automatic update runtime only on a single server with an updater', () => {
  const desktop = setup(false)
  expect(desktop.globals.singleServerUpdater).not.toHaveBeenCalled()
  expect(desktop.bindRuntime).not.toHaveBeenCalled()
  expect(setup(true, false).bindRuntime).not.toHaveBeenCalled()
  expect(setup().bindRuntime).toHaveBeenCalledOnce()
})

it('uses fresh session activity and treats absent activity as busy', () => {
  const fixture = setup()
  const [[ports]] = fixture.bindRuntime.mock.calls

  expect(fixture.globals.loadEmdashBridge).not.toHaveBeenCalled()
  expect(ports.isBusy()).toBe(true)
  fixture.bridge.sessionpageVersionSwitchActivity.mockReturnValue({ busy: false })
  expect(ports.isBusy()).toBe(false)
  expect(ports.versionSwitchActivity()).toEqual({ busy: false })
})

it('pauses and resumes activity, publishes through the current host, and marks restart before exit', async () => {
  const { globals, bindRuntime, trace } = setup()
  const [[ports]] = bindRuntime.mock.calls
  const resume = ports.beforeSwitch()
  expect(trace).toEqual(['stop'])
  resume()
  await expect(ports.announce()).resolves.toBeUndefined()
  const notifyHostInfoChanged = vi.fn(async () => {})
  globals.deviceRuntimeHost = { notifyHostInfoChanged }
  await ports.announce()
  expect(notifyHostInfoChanged).toHaveBeenCalledOnce()

  ports.shutdown()
  expect(trace).toEqual(['stop', 'start', 'mark', 'exit'])
  expect(globals.noteExitReason).toHaveBeenCalledExactlyOnceWith('/profile', 'update')
  expect(globals.exitOnSignal).toHaveBeenCalledExactlyOnceWith('SIGTERM', 13)
})
