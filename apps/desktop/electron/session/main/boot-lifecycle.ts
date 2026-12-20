import { session as electronSession } from 'electron'
import { resolveSystemProxy } from '../../foundation/egress/harness-proxy'
import { initializeAgentHomeUpgrade } from './core/agents/agent-homes'
import { installSessionLife } from '@main/core/sessions/session-life'
import { lifeSessions, lifeStore } from '@main/core/sessions/session-pending'
import { sessionLifeSources } from '@main/core/sessions/session-life-host'
import { nativePendingInputLookup } from '@main/core/sessions/session-pending-history'
import { createAcpLegAdapter } from '@main/core/acp/session-life-acp'
import { createPtyLegAdapter } from '@main/core/sessions/session-life-pty'
import { sessionRuntime } from '@main/core/sessions/session-row-readers'
import { forkStore, runtimeFork, runtimeForks, runtimeForksOf } from '@main/core/sessions/session-life-forks'
import { assertSessionInHome } from '@main/core/sessions/session-name'
import { sessionOwnedBy } from '@main/core/sessionpage/sessionpage-session-agent'
import { sessionLifeViewChannel } from '@shared/core/sessions/sessionEvents'
import type { LifeView } from '@shared/core/sessions/session-life'
import { reconcileResourceSampler } from '@main/core/resource-monitor/resource-sampler'
import { cleanupOldManagedAgentVersionsAtLaunch, ensureAgentDependenciesProbed, localDependencyManager } from '@main/core/dependencies/dependency-managers'
import { warmBundledMise } from '@main/core/dependencies/mise-installer'
import { log } from '@main/lib/logger'
import { events } from '@main/lib/events'

/** Life runs persisted sessions only: one it is handed that is not in the table is a fault, said loudly. */
function persistedRuntime(sessionId: string) {
  const runtime = sessionRuntime(sessionId)
  if (runtime === null) throw new Error(`Session ${sessionId} not found`)
  return runtime
}

export function installSessionHostLifecycle(publishSessionLifeView: (view: LifeView) => void,
  migrateAgentHomes: boolean, priorProfile: Parameters<typeof initializeAgentHomeUpgrade>[0],
): void {
  // Install the session lifecycle before any delivery can arrive.
  installSessionLife({
    sessions: lifeSessions,
    store: sessionId => runtimeFork(sessionId) ? forkStore : lifeStore,
    // A side chat (runtime fork) is always the ACP leg; a persisted session's leg is its runtime.
    adapter: sessionId => runtimeFork(sessionId) || persistedRuntime(sessionId) === 'acp'
      ? createAcpLegAdapter(sessionId, runtimeFork(sessionId)) : createPtyLegAdapter(sessionId),
    forks: runtimeForksOf,
    allForks: runtimeForks,
    parentOf: sessionId => runtimeFork(sessionId)?.parentId ?? null,
    ownedBy: (sessionId, userId) => sessionOwnedBy(sessionId, process.env, userId),
    markRead: row => sessionLifeSources.markRead(row),
    reportFailure: (rows, cause) => sessionLifeSources.reportFailure(rows, cause),
    letGo: row => sessionLifeSources.letGo(row),
    nativeInputs: nativePendingInputLookup,
    publish: view => {
      events.emit(sessionLifeViewChannel, view)
      publishSessionLifeView(view)
    },
    removed: sessionId => log.info('session-life: session removed', { sessionId }),
    failed: (sessionId, error) => log.error('session-life: failure', { sessionId, error: String(error) }),
    refuseOutsideHome: assertSessionInHome,
    logger: log,
    now: Date.now,
  })
  if (migrateAgentHomes) initializeAgentHomeUpgrade(priorProfile)
}

export async function initializeSessionHostProxy(): Promise<void> {
  // #6892 起任何 agent / worker 之前问一次系统代理,只补给 agent 与安装器(egress/harness-proxy.ts)。
  log.info('[session-host] system proxy for agent processes', await resolveSystemProxy((url) => electronSession.defaultSession.resolveProxy(url)))
}

export function startSessionHostReconciliation(): void {
  // @@@3130 GitHub account reconciliation stays lazy to avoid a Keychain prompt at startup.
  void reconcileResourceSampler()
  // Warm the bundled mise now so the first agent install need not pay its initial launch.
  void warmBundledMise()
  // Old managed agent versions: the ones earlier releases left and the ones a running session kept last time.
  void cleanupOldManagedAgentVersionsAtLaunch()
  void ensureAgentDependenciesProbed(localDependencyManager).catch((error: unknown) => log.error('Failed to probe dependencies:', error))
}
