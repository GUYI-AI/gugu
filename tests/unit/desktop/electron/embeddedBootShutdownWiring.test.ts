import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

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
    stopAllExtensionBackgrounds: action('extension-backgrounds'),
    stopTaskTurnSearch: action('search'),
    stopSessionIndexBackfill: action('index-backfill'),
    releaseDataDir: action('data-dir'),
    automationsService: { stop: action('automations') },
    stopAllExtensionPrograms: action('extension-programs'),
    agentHookService: { dispose: action('agent-hooks') },
    agentStatusWriter: { dispose: action('agent-status') },
    stopResourceSampler: action('resource-sampler'),
    prSyncScheduler: { dispose: action('pr-sync') },
    acpAgentStatusBridge: { dispose: action('acp-status') },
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
    activeStops: {
      database: stopDatabaseMaintenance,
      activity: action('activity'),
    },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/embedded-boot.ts', import.meta.url), 'utf8')
  const start = source.indexOf('let stopActivityCollector:')
  const end = source.indexOf('// @@@sessionpage TASKPAGE-FUSION', start)
  if (start < 0 || end < 0) throw new Error('Missing embedded shutdown')
  const exports = {} as { disposeEmdashModule: () => Promise<void> }
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}
    stopActivityCollector = activeStops.activity
    stopDatabaseMaintenance = activeStops.database
  `, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  runInNewContext(outputText, { ...globals, exports })
  return { ...globals, dispose: exports.disposeEmdashModule, gate, maintenanceStarted, order }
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
      'project-release', 'project-dispose', 'runtime-manager', 'acp-runtime', 'agent-config-runtime', 'scope', 'pty',
      'activity', 'view-state', 'index', 'database', 'logs', 'logs',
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
