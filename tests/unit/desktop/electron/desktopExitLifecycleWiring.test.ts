import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { createRuntimeBeforeQuitHandler } from '../../../../apps/desktop/electron/runtime-quit'

type QuitOptions = Parameters<typeof createRuntimeBeforeQuitHandler>[0]

const entry = new URL('../../../../apps/desktop/electron/desktop-exit-lifecycle.ts', import.meta.url)
const source = ts.createSourceFile('desktop-exit-lifecycle.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const stages = source.statements.filter(statement => ts.isFunctionDeclaration(statement) && (
  statement.name?.text === 'createDesktopShutdownPhaseReporter' || statement.name?.text === 'installDesktopQuitLifecycle'
))
if (stages.length !== 2) throw new Error('Missing desktop quit stages')
const { outputText } = ts.transpileModule(stages.map(stage => stage.getText(source)).join('\n') + `
installDesktopQuitLifecycle({
  app, getHost: () => deviceRuntimeHost, setQuitting: (value) => { isQuitting = value },
  noteQuitIntent, invalidateProjection: () => projectionDeviceRuntime.invalidate(),
  updateQuit, killEnginesOnCrash, squirrelHandoff,
  warn: (message) => console.warn(message),
  reportPhase: createDesktopShutdownPhaseReporter(shutdownLogger),
  stopOwnedResources: stopDesktopOwnedResources,
  flushDurableStorage: () => session.defaultSession.flushStorageData(),
})`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
})

function setup(forUpdate = false) {
  const trace: string[] = []
  const runtimeQuit = vi.fn()
  const shutdownLogger = { info: vi.fn() }
  const updateQuit = { forUpdate, noteShutdownStarted: () => trace.push('watchdog') }
  const noteExitReason = vi.fn()
  const hardExit = vi.fn((_code: number): never => { throw new Error('exit fixture') })
  const globals = {
    exports: {},
    app: { getPath: vi.fn(() => '/profile'), on: vi.fn<(event: string, cb: () => void) => void>() },
    console: { warn: vi.fn() },
    deviceRuntimeHost: { stop: vi.fn() },
    createRuntimeBeforeQuitHandler: vi.fn((_options: QuitOptions) => runtimeQuit),
    isQuitting: true,
    killEnginesOnCrash: vi.fn(() => trace.push('reap')),
    noteExitReason,
    noteQuitIntent: () => trace.push(globals.isQuitting ? 'intent after state' : 'intent before state'),
    process: { reallyExit: hardExit },
    projectionDeviceRuntime: { invalidate: () => trace.push('projection') },
    session: { defaultSession: { flushStorageData: vi.fn() } },
    shutdownLogger,
    squirrelHandoff: { exit: vi.fn((_forUpdate: boolean, _exit: () => never) => trace.push('handoff')) },
    stopDesktopOwnedResources: vi.fn(async () => {}),
    updateQuit,
  }
  runInNewContext(outputText, globals)
  const options = globals.createRuntimeBeforeQuitHandler.mock.calls[0]![0]
  return { globals, hardExit, options, runtimeQuit, trace }
}

describe('desktop quit lifecycle wiring', () => {
  it('registers the normal restart mark before the bounded shutdown handler', () => {
    const { globals, options, runtimeQuit } = setup()
    const [[event, markRestart], [secondEvent, shutdown]] = globals.app.on.mock.calls

    expect([event, secondEvent]).toEqual(['before-quit', 'before-quit'])
    expect(shutdown).toBe(runtimeQuit)
    expect(globals.noteExitReason).not.toHaveBeenCalled()
    markRestart()
    expect(globals.app.getPath).toHaveBeenCalledWith('userData')
    expect(globals.noteExitReason).toHaveBeenCalledWith('/profile', 'restart')
    expect(options.getHost()).toBe(globals.deviceRuntimeHost)
    expect(options.stopOwnedResources).toBe(globals.stopDesktopOwnedResources)
    options.flushDurableStorage()
    expect(globals.session.defaultSession.flushStorageData).toHaveBeenCalledOnce()
  })

  it('sets quit state before holding starts, invalidating projection and ending the watchdog', () => {
    const { globals, options, trace } = setup()

    options.setQuitting(false)
    expect(globals.isQuitting).toBe(false)
    expect(trace).toEqual([])
    options.setQuitting(true)

    expect(globals.isQuitting).toBe(true)
    expect(trace).toEqual(['intent after state', 'projection', 'watchdog'])
  })

  it.each([false, true])('reaps owned engines before handing off the hard exit (update %s)', (forUpdate) => {
    const { globals, hardExit, options, trace } = setup(forUpdate)

    options.exit(31)

    expect(trace).toEqual(['reap', 'handoff'])
    expect(globals.killEnginesOnCrash).toHaveBeenCalledWith('quit')
    const [[isUpdate, exit]] = globals.squirrelHandoff.exit.mock.calls
    expect(isUpdate).toBe(forUpdate)
    expect(hardExit).not.toHaveBeenCalled()
    expect(exit).toThrow('exit fixture')
    expect(hardExit).toHaveBeenCalledWith(31)
  })

  it('retains structured shutdown log events and encodes the optional failure in the message', () => {
    const { globals, options } = setup()
    const completed = { phase: 'runtime', state: 'completed', elapsedMs: 5 } as const
    const failed = { phase: 'runtime', state: 'failed', elapsedMs: 9, error: 'a\nb' } as const

    options.reportPhase!(completed)
    options.reportPhase!(failed)

    expect(globals.shutdownLogger.info.mock.calls).toEqual([
      [completed, '[shutdown] phase=runtime state=completed elapsedMs=5'],
      [failed, '[shutdown] phase=runtime state=failed elapsedMs=9 error="a\\nb"'],
    ])
  })
})
