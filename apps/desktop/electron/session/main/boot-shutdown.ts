import { performance } from 'node:perf_hooks'
import { app } from 'electron'
import { stopSessionTurnSearch } from '@main/core/search/session-turn-search'
import { stopSessionIndexBackfill } from '@main/core/session-index/background'
import { stopSessionIndex } from '@main/core/session-index/session-index'
import { closeDatabase } from '@main/db/client'
import { flushViewState } from '@main/core/view-state/view-state-service'
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer'
import { releaseDataDir } from '@main/core/data-dir-occupancy'
import { prSyncScheduler } from '@main/core/pull-requests/pr-sync-scheduler'
import { disposeLocalPtySessions } from '@main/core/pty/local-pty'
import { automationsService } from '@main/core/automations/automations-service'
import { agentHookService } from '@main/core/agent-hooks/agent-hook-service'
import { disposeAcpRuntimeProcess } from '@main/core/acp/controller'
import { disposeAgentConfigRuntimeProcess } from '@main/core/agent-config/controller'
import { acpAgentStatusBridge } from '@main/core/acp/agent-status-bridge'
import { flushLogWrites } from '@main/lib/file-logger'
import { stopResourceSampler } from '@main/core/resource-monitor/resource-sampler'
import { projectManager } from '@main/core/projects/project-manager'
import { runtimeManager } from '@main/core/runtime/runtime-manager'
import { releaseWatchingSenders } from '@main/core/sender-subscriptions'
import { appScope } from '@main/app/app-scope'
import { log } from '@main/lib/logger'
import { beginSessionLifeHostQuit } from '@main/core/sessions/session-life'

export function createSessionHostShutdown(stopAllAppBackgrounds: () => void, stopAllAppPrograms: () => void | Promise<void>, stopAllPageWatches: () => void) {
  let stopActivityCollector: (() => void) | null = null

  /**
   * Tears down the runtime worker processes the module spawned. The host folds this into its own
   * `before-quit` rather than letting the session backend register its own preventDefault quit handler.
   */
  let disposeEmdashModulePromise: Promise<void> | null = null
  let stopDatabaseMaintenance: (() => Promise<void>) | undefined

  async function disposeEmdashModuleOnce(): Promise<void> {
    // #3884 Before anything below takes away what an engine needs (the headless host has no earlier quit intent).
    beginSessionLifeHostQuit()
    stopSessionTurnSearch()
    stopSessionIndexBackfill()
    const failures: unknown[] = []
    const runPhase = async (phase: string, action: () => void | Promise<void>): Promise<void> => {
      const startedAt = performance.now()
      log.info(`[shutdown] phase=session-main.${phase} state=started elapsedMs=0`)
      try {
        await action()
        log.info(`[shutdown] phase=session-main.${phase} state=completed elapsedMs=${Math.round(performance.now() - startedAt)}`)
      } catch (error) {
        log.error(`[shutdown] phase=session-main.${phase} state=failed elapsedMs=${Math.round(performance.now() - startedAt)} error=${JSON.stringify(String((error as Error)?.message ?? error))}`, error)
        failures.push(error)
      }
    }

    // @@@5080 先撤掉数据目录的占用宣告:留着它,下一个宿主会看到一个 pid 已死的锁 —— 那种锁不会
    // 误判占用(判据查的是 pid 存活,不是文件在不在),但把自己的东西收干净还是更干净。
    await runPhase('data-dir-release', () => releaseDataDir(app.getPath('userData')))
    await runPhase('database-maintenance', async () => {
      await stopDatabaseMaintenance?.()
      stopDatabaseMaintenance = undefined
    })
    await runPhase('automations', () => automationsService.stop())
    await runPhase('extension-programs', stopAllAppPrograms)
    await runPhase('agent-hooks', () => agentHookService.dispose())
    await runPhase('agent-status', () => agentStatusWriter.dispose())
    await runPhase('resource-sampler', stopResourceSampler)
    await runPhase('pr-sync', () => prSyncScheduler.dispose())
    await runPhase('acp-agent-status', () => acpAgentStatusBridge.dispose())
    // The window and its App pages are still open: what they watch holds the projects and the runtime closed below.
    await runPhase('window-watches', releaseWatchingSenders)
    await runPhase('app-page-watches', stopAllPageWatches)
    await runPhase('project-release', () => projectManager.release())
    await runPhase('project-dispose', () => projectManager.dispose())
    await runPhase('runtime-manager', () => runtimeManager.dispose())
    await runPhase('acp-runtime', disposeAcpRuntimeProcess)
    await runPhase('agent-config-runtime', disposeAgentConfigRuntimeProcess)
    await runPhase('module-scope', () => appScope.dispose())
    await runPhase('local-pty', disposeLocalPtySessions)
    await runPhase('activity', () => { stopActivityCollector?.(); stopActivityCollector = null })
    await runPhase('view-state', flushViewState)
    await runPhase('session-index', stopSessionIndex)
    await runPhase('database', closeDatabase)
    await runPhase('logging', flushLogWrites)
    await flushLogWrites()

    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'session main cleanup failed')
  }

  function disposeEmdashModule(): Promise<void> {
    // 后台是进程级常驻的,不挂在任何窗口下 —— 拆模块时不收,它就活过了整个会话页。
    stopAllAppBackgrounds()
    return (disposeEmdashModulePromise ??= disposeEmdashModuleOnce())
  }

  return {
    disposeEmdashModule,
    setStopActivityCollector(stop: () => void) { stopActivityCollector = stop },
    setStopDatabaseMaintenance(stop: () => Promise<void>) { stopDatabaseMaintenance = stop },
  }
}
