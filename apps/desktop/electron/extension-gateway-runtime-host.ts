import { createExtensionGatewayHost, inScopeOf, type ExtensionGatewayHost } from './extension-gateway'
import type { GuguMcpHostPersistence } from './gugu-mcp-host'
import { sessionpageSurfaceKey } from './sessionpage/session-surface'

type EmdashBridge = typeof import('./sessionpage/emdash-main-bridge')

interface ExtensionGatewayRuntimeHostDeps {
  stableMcpPersistence: (name: string) => GuguMcpHostPersistence
  loadEmdashBridge: () => Pick<EmdashBridge, 'emdashExtensionPrograms' | 'emdashAgentSessionContext'> | null
  emdashBridge: () => Pick<EmdashBridge, 'runEmdashExtensionAction'> | null
}

export function createExtensionGatewayRuntimeHost(deps: ExtensionGatewayRuntimeHostDeps) {
  const { stableMcpPersistence, loadEmdashBridge, emdashBridge } = deps
  let extensionGatewayHost: ExtensionGatewayHost | null = null

  /** #6615 扩展网关:会话经它调 main 托管的扩展程序。 */
  function getExtensionGatewayHost(): ExtensionGatewayHost {
    return (extensionGatewayHost ??= createExtensionGatewayHost(() => {
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('session-page extensions are unavailable')
      return emdash.emdashExtensionPrograms()
    }, stableMcpPersistence('extension-gateway'), { sessionContext: extensionCallerSessionContext }))
  }

  /** #6615 问题 11 The caller's task and working copy, stamped into every extension program call's `_meta`. */
  function extensionCallerSessionContext(agentId: string) {
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error('session-page extensions are unavailable')
    return emdash.emdashAgentSessionContext(agentId)
  }

  /** #6634 问题 14 app_* for one session-page session: a relative folder its agent passes is taken from its working copy. */
  function extensionActionsFor(sessionId: string) {
    return (action: unknown, signal?: AbortSignal) => emdashBridge()!.runEmdashExtensionAction(action, {
      sessionId: sessionId,
      ...(signal ? { signal } : {}),
      workspaceRoot: async () => (await extensionCallerSessionContext(sessionId))?.workspaceRoot ?? null,
      hasApp: (extensionId) => inScopeOf(sessionpageSurfaceKey(sessionId), extensionId),
    })
  }

  return {
    currentHost: () => extensionGatewayHost,
    getExtensionGatewayHost,
    extensionCallerSessionContext,
    extensionActionsFor,
  }
}
