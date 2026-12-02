import { session as electronSession } from 'electron'
import { resolveSystemProxy } from '../../foundation/egress/harness-proxy'
import { initializeAgentHomeUpgrade } from './core/agents/agent-homes'
import { installSessionLife } from '@main/core/sessions/session-life'
import { lifeSessions, lifeStore } from '@main/core/sessions/session-pending'
import { sessionLifeSources } from '@main/core/sessions/session-life-host'
import { nativePendingInputLookup } from '@main/core/sessions/session-pending-history'
import { createAcpLegAdapter } from '@main/core/acp/session-life-acp'
import { forkStore, runtimeFork, runtimeForks, runtimeForksOf } from '@main/core/sessions/session-life-forks'
import { sessionOwnedBy } from '@main/core/sessionpage/sessionpage-session-agent'
import { sessionLifeViewChannel } from '@shared/core/sessions/sessionEvents'
import type { LifeView } from '@shared/core/sessions/session-life'
import { reconcileResourceSampler } from '@main/core/resource-monitor/resource-sampler'
import { ensureAgentDependenciesProbed, localDependencyManager } from '@main/core/dependencies/dependency-managers'
import { warmBundledMise } from '@main/core/dependencies/mise-installer'
import { log } from '@main/lib/logger'
import { events } from '@main/lib/events'

export function installSessionHostLifecycle(
  lifeViewSubscribers: ReadonlySet<(view: LifeView) => void>,
  migrateAgentHomes: boolean,
  priorProfile: Parameters<typeof initializeAgentHomeUpgrade>[0],
): void {
  // session-life: the single owner of ACP session lifecycle. Installed before any entry can deliver; the host signs
  // it in once its account is known.
  installSessionLife({
    sessions: lifeSessions,
    store: sessionId => runtimeFork(sessionId) ? forkStore : lifeStore,
    adapter: sessionId => createAcpLegAdapter(sessionId, runtimeFork(sessionId)),
    forks: runtimeForksOf,
    allForks: runtimeForks,
    parentOf: sessionId => runtimeFork(sessionId)?.parentId ?? null,
    ownedBy: (sessionId, userId) => sessionOwnedBy(sessionId, process.env, userId),
    markRead: row => sessionLifeSources.markRead(row),
    reportFailure: (rows, cause) => sessionLifeSources.reportFailure(rows, cause),
    nativeInputs: sessionId => nativePendingInputLookup(sessionId),
    publish: view => {
      events.emit(sessionLifeViewChannel, view)
      for (const cb of lifeViewSubscribers) cb(view)
    },
    removed: sessionId => log.info('session-life: session removed', { sessionId }),
    failed: (sessionId, error) => log.error('session-life: failure', { sessionId, error: String(error) }),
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
  // --- Post-registration reconcilers (index.ts:185-215). Fire-and-forget. ---
  void reconcileResourceSampler()
  const discover = () => {
    // Optional startup work, like the inventory: the first agent install should not pay mise's first launch.
    void warmBundledMise()
    return ensureAgentDependenciesProbed(localDependencyManager)
  }
  discover().catch((e: unknown) => {
    log.error('Failed to probe dependencies:', e)
  })
  // @@@3130 GitHub 账号对账**不在这里跑**。它三步里任何一步碰到已有数据都会写加密存储 →
  // safeStorage → macOS 钥匙串,而开机时用户可能连登录都还没做,系统会弹窗要开机密码(全新
  // profile 上那把钥匙其实没有任何东西要解)。改由 githubController.getAccountState 惰性触发
  // 且只跑一次 —— renderer 的 GithubContext 在 mount 时就查这个 RPC,功能没有损失。
  // ❌ 别把 reconcile 挪回开机。
}
