import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import type { createFatalExit } from '../../../../apps/desktop/electron/process-exit'

const entry = new URL('../../../../apps/desktop/electron/desktop-process-failure-stage.ts', import.meta.url)
const source = ts.createSourceFile('desktop-process-failure-stage.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const handler = source.statements.find(statement =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === 'installDesktopProcessFailureHandlers')
if (!handler) throw new Error('Missing desktop process failure stage')
const { outputText } = ts.transpileModule(handler.getText(source) + `
installDesktopProcessFailureHandlers({
  logDir, killEnginesOnCrash, flushStorage: () => emdashBridgeModule?.flushViewState(),
})`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

function setup() {
  const trace: string[] = []
  const on = vi.fn<(event: string, listener: (reason?: unknown) => void) => void>()
  const error = vi.fn(() => trace.push('error'))
  const recordFatalSync = vi.fn(() => trace.push('record'))
  const fatal = vi.fn()
  const flushViewState = vi.fn()
  const globals = {
    exports: {},
    process: { on, exit: vi.fn() },
    app: { on },
    createLogger: vi.fn(() => ({ error })),
    classifyFatal: vi.fn(() => 'fixture-verdict'),
    createFatalExit: vi.fn((_deps: Parameters<typeof createFatalExit>[0]) => fatal),
    logDir: '/logs',
    emdashBridgeModule: { flushViewState },
    recordFatalSync,
    killEnginesOnCrash: vi.fn(),
    resumeAllCodexAppServerTurnWaiters: vi.fn(),
  }
  runInNewContext(outputText, globals)
  return {
    globals, fatal, flushViewState, error, trace,
    listeners: Object.fromEntries(on.mock.calls),
    names: on.mock.calls.map(([name]) => name),
  }
}

it('preserves signal, exception, rejection, and final reap registration order', () => {
  const fixture = setup()
  const { globals, listeners } = fixture

  expect(fixture.names).toEqual(['SIGCONT', 'uncaughtException', 'unhandledRejection', 'will-quit'])
  expect(listeners.uncaughtException).toBe(fixture.fatal)
  const [[fatalDeps]] = globals.createFatalExit.mock.calls
  expect(fatalDeps.reap).toBe(globals.killEnginesOnCrash)
  fatalDeps.flushStorage()
  expect(fixture.flushViewState).toHaveBeenCalledOnce()

  listeners.SIGCONT()
  expect(globals.resumeAllCodexAppServerTurnWaiters).toHaveBeenCalledOnce()
  listeners['will-quit']()
  expect(globals.killEnginesOnCrash).toHaveBeenCalledExactlyOnceWith('will-quit')
})

it('records and reports a rejection without shutting the desktop down', () => {
  const { globals, listeners, error, trace } = setup()
  const reason = new Error('fixture rejection')

  listeners.unhandledRejection(reason)

  expect(globals.classifyFatal).toHaveBeenCalledExactlyOnceWith(reason)
  expect(globals.recordFatalSync).toHaveBeenCalledExactlyOnceWith({
    dir: '/logs', verdict: 'fixture-verdict', source: 'unhandledRejection', err: reason,
  })
  expect(error).toHaveBeenCalledExactlyOnceWith({ reason }, '未处理的 Promise 拒绝')
  expect(trace).toEqual(['record', 'error'])
  expect(globals.process.exit).not.toHaveBeenCalled()
  expect(globals.killEnginesOnCrash).not.toHaveBeenCalled()
})
