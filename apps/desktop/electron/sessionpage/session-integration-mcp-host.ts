import { requireRuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import type { AcpMcpServer } from '../acp-engine-utils'
import type { GuguMcpHostPersistence } from '../gugu-mcp-host'
import { buildIntegrationBridge, createIntegrationMcpHost, type IntegrationMcpHost } from '../integration-mcp-bridge'
import type { createLogger } from '../lib/logger'
import { connectedSessionIntegrations, platformCredentials, providerAccountRegistry } from './host-api/session-state'

export function installSessionIntegrationMcp({ getAuthProvider, persistence, logger }: {
  getAuthProvider: () => RuntimeAuthProvider | null
  persistence: () => GuguMcpHostPersistence
  logger: Pick<ReturnType<typeof createLogger>, 'info' | 'warn'>
}) {
  let integrationMcpHost: IntegrationMcpHost | null = null
  // No credentials in notifications: each request re-reads authenticated connections.
  const notifyToolsChanged = () => { void integrationMcpHost?.notifyToolsListChanged() }
  providerAccountRegistry.onChanged(notifyToolsChanged)
  platformCredentials.onConnectionChanged(notifyToolsChanged)
  const readAuth = () => requireRuntimeAuth(getAuthProvider()!, 'gugu integration MCP bridge')

  // 登录后始终挂转发 server，连接集成时通知工具变化。对端地址和用户令牌留在宿主。
  // Only integrations using managed MCP authorization can be forwarded. Other integration families are not MCP servers.
  async function serversFor(grantKey: string, subjectId: string): Promise<AcpMcpServer[]> {
    if (!getAuthProvider()) return []
    try {
      const integrations = (await connectedSessionIntegrations()).map(entry => entry.integrationId)
      // Distinguish an integration that was never supplied from one the agent could not connect to.
      logger.info({ grantKey, integrations }, 'integrations available to this session')
      const { userId } = await readAuth()
      return await buildIntegrationBridge(ensureHost(), grantKey, userId, subjectId, async () => {
        if ((await readAuth()).userId !== userId) throw new Error('This session belongs to a different signed-in account.')
        return connectedSessionIntegrations()
      })
    } catch (error) {
      logger.warn({ error: (error as Error).message }, 'integration MCP bridge skipped for this session')
      return []
    }
  }

  function ensureHost(): IntegrationMcpHost {
    return (integrationMcpHost ??= createIntegrationMcpHost(persistence()))
  }

  return { serversFor, ensureHost, currentHost: () => integrationMcpHost }
}
