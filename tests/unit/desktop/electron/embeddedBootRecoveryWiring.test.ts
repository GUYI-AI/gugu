import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(held = false) {
  const order: string[] = []
  const presence = Promise.withResolvers<void>()
  const log = { warn: vi.fn(), error: vi.fn() }
  const globals = {
    app: { getPath: () => '/test/data' },
    dataDirHeldByAnotherHost: vi.fn(() => { order.push('occupancy'); return { held, byPid: 42 } }),
    claimDataDir: vi.fn(() => { order.push('claim') }),
    log,
    sessionBootTasks: {
      runSync: (name: string, _key: string, work: () => unknown) => { order.push(name); return work() },
      run: async (name: string, _key: string, work: () => unknown) => { order.push(name); return work() },
    },
    closeInterruptedRunIntervals: vi.fn(),
    LocalExecutionContext: class {},
    listTmuxSessionNames: vi.fn(async () => ['survivor']),
    takeLastExit: vi.fn(() => ({ reason: 'update', at: 10 })),
    agentStatusWriter: { settleAfterRestart: vi.fn(async () => ['interrupted']) },
    commitLeftRunningTurns: vi.fn(),
    reconcileSurvivorsWithPresence: vi.fn(() => { order.push('presence'); return presence.promise }),
    claimInterruptedDispatches: vi.fn(),
    claimInterruptedDeferredMessages: vi.fn(),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/embedded-boot.ts', import.meta.url), 'utf8')
  const start = source.indexOf('  const dataDir = app.getPath(\'userData\')')
  const end = source.indexOf('  searchService.initialize()', start)
  if (start < 0 || end < 0) throw new Error('Missing embedded boot recovery stage')
  const { outputText } = ts.transpileModule(`(async () => {
    ${source.slice(start, end)}
    return { updateInterrupted, lastExit, presenceReconciliation }
  })\n`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const run = runInNewContext(outputText, globals) as () => Promise<{
    updateInterrupted: string[]; lastExit: { reason: string; at: number | null }; presenceReconciliation: Promise<void>
  }>
  return { ...globals, order, presence, run }
}

describe('embedded session boot recovery', () => {
  it('claims the profile but leaves the other host’s running work intact', async () => {
    const f = setup(true)
    const result = await f.run()
    expect(f.order).toEqual(['occupancy', 'claim'])
    expect(f.claimDataDir).toHaveBeenCalledExactlyOnceWith('/test/data')
    expect(f.log.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('pid 42'))
    expect(f.listTmuxSessionNames).not.toHaveBeenCalled()
    expect(f.takeLastExit).not.toHaveBeenCalled()
    expect(result.lastExit).toEqual({ reason: 'unclean', at: null })
    await expect(result.presenceReconciliation).resolves.toBeUndefined()
  })

  it('keeps unverified engine states when tmux discovery fails and still settles message records', async () => {
    const f = setup()
    f.listTmuxSessionNames.mockRejectedValueOnce(new Error('tmux unavailable'))
    const result = await f.run()
    expect(f.order).toEqual(['occupancy', 'claim', 'run-interval-sweep', 'dispatch-sweep', 'deferred-sweep'])
    expect(f.log.error).toHaveBeenCalledOnce()
    expect(f.takeLastExit).not.toHaveBeenCalled()
    expect(f.agentStatusWriter.settleAfterRestart).not.toHaveBeenCalled()
    expect(f.commitLeftRunningTurns).not.toHaveBeenCalled()
    expect(result.updateInterrupted).toEqual([])
  })

  it('settles turns before treating survivors as present without making boot wait for presence I/O', async () => {
    const f = setup()
    const result = await f.run()
    expect(f.order).toEqual([
      'occupancy', 'claim', 'run-interval-sweep', 'status-sweep', 'running-turn-sweep', 'presence', 'dispatch-sweep', 'deferred-sweep',
    ])
    expect(f.agentStatusWriter.settleAfterRestart).toHaveBeenCalledExactlyOnceWith(['survivor'], 'update')
    expect(f.commitLeftRunningTurns).toHaveBeenCalledOnce()
    expect(result.lastExit).toEqual({ reason: 'update', at: 10 })
    expect(result.updateInterrupted).toEqual(['interrupted'])
    expect(result.presenceReconciliation).toBe(f.presence.promise)
    f.presence.resolve()
  })
})
