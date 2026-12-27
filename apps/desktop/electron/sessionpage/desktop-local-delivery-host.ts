import { SessionpageLocalDeliveryRouter } from './session-injection'
import { sessionpageDeliveryTargets } from './sessionpage-delivery-owner-registry'
import { emdashAgentRegistry } from './emdash-agent-registry'
import { withDeferredMessagesBeforeTerminalInput } from './device-delivery-bridge'
import type { startSessionpageAgentArchivalSync } from './sessionpage-agent-archival'
import type { createSessionInboxHost } from './inbox-host'

type Bridge = typeof import('./emdash-main-bridge')

interface DesktopLocalDeliveryDeps {
  sessionpageAgentRehydration: () => Promise<void>
  sessionpageArchival: () => ReturnType<typeof startSessionpageAgentArchivalSync> | undefined
  isQuitting: () => boolean
  loadEmdashBridge: () => Pick<Bridge,
    'emdashSessionArchivalState' | 'emdashSessionMessageRefused' | 'ensureEmdashSession' |
    'sessionProcess' | 'getRuntimeUpgradeRequirement'> | null
  kickInboxForAgent: ReturnType<typeof createSessionInboxHost>['kickInboxForAgent']
}

export function createDesktopLocalDeliveryHost(deps: DesktopLocalDeliveryDeps): () => SessionpageLocalDeliveryRouter {
  const { sessionpageAgentRehydration, sessionpageArchival, isQuitting, loadEmdashBridge, kickInboxForAgent } = deps
  let sessionpageLocalDelivery: SessionpageLocalDeliveryRouter | null = null

  // spec session-injection「认领者是注册表」:targets 来自注册表(内核角色由 owner-registry 登记,
  // 各家原生认领者在自己的模块里自注册)—— 这里不再手拼每家一行。
  return () => (sessionpageLocalDelivery ??= new SessionpageLocalDeliveryRouter(sessionpageDeliveryTargets(), {
    waitUntilReady: sessionpageAgentRehydration,
    archivalState: (sessionId) => loadEmdashBridge()?.emdashSessionArchivalState(sessionId) ?? null,
    confirmedRevision: (agentId, state) => sessionpageArchival()?.sync.confirmedRevision(agentId, state) ?? -1,
    messageRefused: (sessionId, messageId, createdAt, revision) => loadEmdashBridge()?.emdashSessionMessageRefused(sessionId, messageId, createdAt, revision) ?? false,
    wakeSession: async (sessionId) => {
      if (isQuitting()) throw new Error('session-page host is shutting down; cannot wake a session')
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('session-page session lifecycle is unavailable')
      await emdash.ensureEmdashSession(sessionId)
    },
    // 引擎进程还在跑 = 唤醒什么也起不了(唯一事实在会话页 bundle 的 session-process)。桥没加载 = 没有进程。
    processRunning: (sessionId) => loadEmdashBridge()?.sessionProcess(sessionId) != null,
    runtimeUpgradeRequired: (sessionId) => loadEmdashBridge()?.getRuntimeUpgradeRequirement(sessionId) != null,
    onWakeComplete: (agentUserId) => kickInboxForAgent(agentUserId, 'wake-complete'),
    withDeferredMessages: withDeferredMessagesBeforeTerminalInput,
    enqueueInbox: (sessionId, unit) => emdashAgentRegistry.enqueueInbox(sessionId, unit),
  }))
}
