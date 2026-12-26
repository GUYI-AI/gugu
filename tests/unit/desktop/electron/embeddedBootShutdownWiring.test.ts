import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { ResourceMap } from '../../../../packages/session-core/src/lib/resource-map'

function setup() {
  const order: string[] = []
  const action = (name: string) => vi.fn(() => { order.push(name) })
  const gate = Promise.withResolvers<void>()
  const maintenanceStarted = Promise.withResolvers<void>()
  const stopDatabaseMaintenance = vi.fn(async () => {
    order.push('database-maintenance')
    maintenanceStarted.resolve()
    await gate.promise
  })
  const globals = {
    app: { getPath: () => '/test/profile' },
    log: { info: vi.fn(), error: vi.fn() },
    performance: { now: () => 0 },
    beginSessionLifeHostQuit: action('quit-intent'),
    stopAllAppBackgrounds: action('extension-backgrounds'),
    stopSessionTurnSearch: action('search'),
    stopSessionIndexBackfill: action('index-backfill'),
    releaseDataDir: action('data-dir'),
    automationsService: { stop: action('automations') },
    stopAllAppPrograms: action('extension-programs'),
    agentHookService: { dispose: action('agent-hooks') },
    agentStatusWriter: { dispose: action('agent-status') },
    stopResourceSampler: action('resource-sampler'),
    prSyncScheduler: { dispose: action('pr-sync') },
    acpAgentStatusBridge: { dispose: action('acp-status') },
    releaseWatchingSenders: action('window-watches'),
    stopAllPageWatches: action('app-page-watches'),
    projectManager: { release: action('project-release'), dispose: action('project-dispose') },
    runtimeManager: { dispose: action('runtime-manager') },
    disposeAcpRuntimeProcess: action('acp-runtime'),
    disposeAgentConfigRuntimeProcess: action('agent-config-runtime'),
    appScope: { dispose: action('scope') },
    disposeLocalPtySessions: action('pty'),
    flushViewState: action('view-state'),
    stopSessionIndex: action('index'),
    closeDatabase: action('database'),
    flushLogWrites: action('logs'),
    stopActivityCollector: action('activity'),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/boot-shutdown.ts', import.meta.url), 'utf8')
  const exports = {} as typeof import('../../../../apps/desktop/electron/session/main/boot-shutdown')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(outputText, {
    exports,
    require: (id: string) => id === 'node:perf_hooks' ? { performance: globals.performance } : globals,
  })
  const { disposeEmdashModule, setStopDatabaseMaintenance, setStopActivityCollector } = exports.createSessionHostShutdown(globals.stopAllAppBackgrounds, globals.stopAllAppPrograms, globals.stopAllPageWatches)
  setStopActivityCollector(globals.stopActivityCollector)
  setStopDatabaseMaintenance(stopDatabaseMaintenance)
  return { ...globals, dispose: disposeEmdashModule, gate, maintenanceStarted, order }
}

describe('embedded session host shutdown', () => {
  it('stops extension backgrounds on each request and shares one ordered teardown', async () => {
    const f = setup()
    const first = f.dispose()
    expect(f.dispose()).toBe(first)
    await f.maintenanceStarted.promise
    expect(f.order).toEqual(['extension-backgrounds', 'quit-intent', 'search', 'index-backfill', 'data-dir', 'extension-backgrounds', 'database-maintenance'])
    expect(f.releaseDataDir).toHaveBeenCalledExactlyOnceWith('/test/profile')
    f.gate.resolve()
    await first
    expect(f.order.slice(7)).toEqual([
      'automations', 'extension-programs', 'agent-hooks', 'agent-status', 'resource-sampler', 'pr-sync', 'acp-status',
      'window-watches', 'app-page-watches', 'project-release', 'project-dispose', 'runtime-manager', 'acp-runtime', 'agent-config-runtime', 'scope', 'pty',
      'activity', 'view-state', 'index', 'database', 'logs', 'logs',
    ])
  })

  it('closes everything after the local runtime while the window and an App page still watch a folder', async () => {
    const f = setup()
    const runtimes = new ResourceMap<object>({ teardown: () => { f.order.push('runtime-closed') } })
    const [byWindow, byPage] = await Promise.all([runtimes.acquire('local', async () => ({})), runtimes.acquire('local', async () => ({}))])
    f.releaseWatchingSenders.mockImplementationOnce(() => { void byWindow.release() })
    f.stopAllPageWatches.mockImplementationOnce(() => { void byPage.release() })
    f.runtimeManager.dispose.mockImplementationOnce(() => runtimes.dispose())
    f.gate.resolve()
    const closing = f.dispose()
    await vi.waitFor(() => expect(f.order).toContain('runtime-closed'))
    await closing
    expect(f.order.slice(f.order.indexOf('acp-runtime'))).toEqual([
      'acp-runtime', 'agent-config-runtime', 'scope', 'pty', 'activity', 'view-state', 'index', 'database', 'logs', 'logs',
    ])
  })

  it('continues closing later resources when several phases fail and aggregates their errors', async () => {
    const f = setup()
    const hooks = new Error('hooks')
    const database = new Error('database')
    f.agentHookService.dispose.mockImplementationOnce(() => { throw hooks })
    f.closeDatabase.mockImplementationOnce(() => { throw database })
    f.gate.resolve()
    await expect(f.dispose()).rejects.toMatchObject({ message: 'session main cleanup failed', errors: [hooks, database] })
    expect(f.runtimeManager.dispose).toHaveBeenCalledOnce()
    expect(f.flushLogWrites).toHaveBeenCalledTimes(2)
    expect(f.log.error).toHaveBeenCalledTimes(2)
  })
})
