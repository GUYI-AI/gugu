import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const reap = Promise.withResolvers<string>()
  const retired = Promise.withResolvers<{ found: number; removed: number }>()
  const stale = Promise.withResolvers<void>()
  const createReapDeps = vi.fn(() => ({ scope: 'current host' }))
  const reapResidualEngineGroupsOnce = vi.fn((_deps: unknown) => reap.promise)
  const describeReapSummary = vi.fn((_summary: string) => ({ info: 'reaped', warning: 'retained' }))
  const startTmuxBackendStartupSweep = vi.fn()
  const removeRetiredCodexCapabilityRuns = vi.fn((_env: unknown) => retired.promise)
  const sweepStalePlatformSettingsFiles = vi.fn(() => stale.promise)
  const console = { log: vi.fn(), error: vi.fn() }
  const error = vi.fn()
  const createLogger = vi.fn(() => ({ error }))
  const env = { GUGU_HOME: '/test/home' }
  const process = { env }
  const app = { getPath: vi.fn(() => '/test/profile') }
  const globals = {
    app,
    createReapDeps, reapResidualEngineGroupsOnce, describeReapSummary, startTmuxBackendStartupSweep,
    removeRetiredCodexCapabilityRuns, sweepStalePlatformSettingsFiles, sweepStoppedTerminalFiles: vi.fn(async () => {}), console, createLogger, process,
  }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-startup-maintenance.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const maintenance = runInNewContext(`${helperJs}\nexports`, { exports: {}, require: () => globals, process })
  const source = readFileSync(new URL('../../../../apps/desktop/electron/desktop-ready-stages.ts', import.meta.url), 'utf8')
  function runSection(startMarker: string, endMarker: string): Promise<void> {
    const start = source.indexOf(startMarker)
    const end = source.indexOf(endMarker, start)
    if (start < 0 || end < 0) throw new Error(`Missing startup stage ${startMarker}`)
    const { outputText } = ts.transpileModule(`(async () => {\n${source.slice(start, end)}\n})()`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    })
    return runInNewContext(outputText, {
      ...maintenance, reapLog: console, retiredRunsLog: console, reportSettingsSweepError: console.error,
    })
  }
  return {
    ...globals, reap, retired, stale, error, env,
    runReap: () => runSection('    await reapDesktopStartupEngines(', '\n'),
    runRetirement: () => runSection('    await removeRetiredDesktopCodexRuns(', '\n'),
    runStale: () => runSection('    sweepDesktopStartupSettings(', '\n  }'),
  }
}

describe('engine startup maintenance', () => {
  it('waits for residual groups before starting the tmux sweep and reports retained groups', async () => {
    const f = setup()
    const running = f.runReap()
    expect(f.reapResidualEngineGroupsOnce).toHaveBeenCalledExactlyOnceWith({ scope: 'current host' })
    expect(f.startTmuxBackendStartupSweep).not.toHaveBeenCalled()
    f.reap.resolve('summary')
    await running
    expect(f.describeReapSummary).toHaveBeenCalledExactlyOnceWith('summary')
    expect(f.console.log).toHaveBeenCalledExactlyOnceWith('reaped')
    expect(f.console.error).toHaveBeenCalledExactlyOnceWith('retained')
    expect(f.console.log.mock.invocationCallOrder[0]).toBeLessThan(f.startTmuxBackendStartupSweep.mock.invocationCallOrder[0])
    expect(f.startTmuxBackendStartupSweep.mock.invocationCallOrder[0]).toBeLessThan(f.console.error.mock.invocationCallOrder[0])
  })

  it('reports failed reaping and retired-run cleanup without rejecting the startup stage', async () => {
    const f = setup()
    const failure = new Error('cleanup failed')
    const reaping = f.runReap()
    f.reap.reject(failure)
    await reaping
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('engine-reap')
    expect(f.error).toHaveBeenCalledExactlyOnceWith({ err: failure }, '启动回收自身失败,残留留待下轮')
    expect(f.startTmuxBackendStartupSweep).not.toHaveBeenCalled()
    const retirement = f.runRetirement()
    expect(f.removeRetiredCodexCapabilityRuns).toHaveBeenCalledExactlyOnceWith(f.env)
    f.retired.reject(failure)
    await retirement
    expect(f.console.error).toHaveBeenCalledExactlyOnceWith('[codex-app-server] retired capability run cleanup failed:', failure)
  })

  it('reports retired runs and allows startup to proceed while stale settings are being swept', async () => {
    const f = setup()
    const retirement = f.runRetirement()
    expect(f.console.log).not.toHaveBeenCalled()
    f.retired.resolve({ found: 2, removed: 1 })
    await retirement
    expect(f.console.log).toHaveBeenCalledExactlyOnceWith('[codex-app-server] retired capability runs removed=1/2')
    await f.runStale()
    expect(f.sweepStalePlatformSettingsFiles).toHaveBeenCalledExactlyOnceWith(undefined, '/test/profile')
    expect(f.sweepStoppedTerminalFiles).toHaveBeenCalledTimes(1)
    const failure = new Error('storage unavailable')
    f.stale.reject(failure)
    await vi.waitFor(() => expect(f.console.error).toHaveBeenCalledExactlyOnceWith('[sessionpage] stale settings sweep failed:', failure))
  })
})
