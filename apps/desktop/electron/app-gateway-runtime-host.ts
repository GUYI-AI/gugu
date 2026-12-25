import { createAppGatewayHost, inScopeOf, type AppGatewayHost } from './app-gateway'
import type { GuguMcpHostPersistence } from './gugu-mcp-host'
import { sessionpageSurfaceKey } from './sessionpage/session-surface'
import type { StableMcpHost } from './stable-mcp-persistence'

type EmdashBridge = typeof import('./sessionpage/emdash-main-bridge')

interface AppGatewayRuntimeHostDeps {
  stableMcpPersistence: (name: StableMcpHost) => GuguMcpHostPersistence
  loadEmdashBridge: () => Pick<EmdashBridge, 'emdashAppPrograms' | 'emdashAgentSessionContext'> | null
  emdashBridge: () => Pick<EmdashBridge, 'runEmdashExtensionAction'> | null
}

export function createAppGatewayRuntimeHost(deps: AppGatewayRuntimeHostDeps) {
  const { stableMcpPersistence, loadEmdashBridge, emdashBridge } = deps
  let appGatewayHost: AppGatewayHost | null = null

  /** #6615 扩展网关:会话经它调 main 托管的扩展程序。 */
  function getAppGatewayHost(): AppGatewayHost {
    return (appGatewayHost ??= createAppGatewayHost(() => {
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('session-page extensions are unavailable')
      return emdash.emdashAppPrograms()
    }, stableMcpPersistence('extension-gateway'), { sessionContext: appCallerSessionContext }))
  }

  /** #6615 问题 11 The caller's task and working copy, stamped into every extension program call's `_meta`. */
  function appCallerSessionContext(agentId: string) {
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error('session-page extensions are unavailable')
    return emdash.emdashAgentSessionContext(agentId)
  }

  /** #6634 问题 14 app_* for one session-page session: a relative folder its agent passes is taken from its working copy. */
  function appActionsFor(sessionId: string) {
    return (action: unknown, signal?: AbortSignal, approval?: import('../src/session/shared/extensions/host-actions').AppApprovalDestination) => emdashBridge()!.runEmdashExtensionAction(action, {
      ...(approval ? { approval } : {}),
      sessionId: sessionId,
      ...(signal ? { signal } : {}),
      workspaceRoot: async () => (await appCallerSessionContext(sessionId))?.workspaceRoot ?? null,
      hasApp: (appId) => inScopeOf(sessionpageSurfaceKey(sessionId), appId),
    })
  }

  return {
    currentHost: () => appGatewayHost,
    getAppGatewayHost,
    appCallerSessionContext,
    appActionsFor,
  }
}
