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
  providerAccountRegistry.onChanged(() => { void integrationMcpHost?.notifyToolsListChanged() })
  platformCredentials.onConnectionChanged(() => { void integrationMcpHost?.notifyToolsListChanged() })

  /**
   * 这条会话该带哪些**已连接集成**的 MCP server。
   *
   * 集成 ≠ MCP:十二家里只有走托管 MCP 授权的那几家能这样递(见 session-integrations)。
   * 递过去的地址是咕咕自己的转发口,❌ 不是对方的地址加用户令牌 —— 理由见 integration-mcp-bridge。
   *
   * 一家都没连也带常驻 server,以后连接时通知工具变化;取不到身份时不带:agent 少一台 server
   * 是能用的,起不来是不能用的。
   */
  async function serversFor(grantKey: string, subjectId: string): Promise<AcpMcpServer[]> {
    if (!getAuthProvider()) return []
    try {
      const entries = await connectedSessionIntegrations()
      // 一条会话到底带了哪几家,日志里要看得见 —— 「没带」和「带了但对方连不上」是两个不同的故障,
      // 没有这一行就只剩 agent 那句「没有 Linear 工具」,指不到成因。
      logger.info(
        { grantKey, integrations: entries.map((entry) => entry.integrationId) },
        'integrations available to this session',
      )
      const { userId } = await requireRuntimeAuth(getAuthProvider()!, 'gugu integration MCP bridge')
      return await buildIntegrationBridge(ensureHost(), grantKey, userId, subjectId, async () => {
        const auth = await requireRuntimeAuth(getAuthProvider()!, 'gugu integration MCP bridge')
        if (auth.userId !== userId) throw new Error('This session belongs to a different signed-in account.')
        return connectedSessionIntegrations()
      })
    } catch (error) {
      logger.warn(
        { error: (error as Error).message },
        'integration MCP bridge skipped for this session',
      )
      return []
    }
  }

  function ensureHost(): IntegrationMcpHost {
    return (integrationMcpHost ??= createIntegrationMcpHost(persistence()))
  }

  return { serversFor, ensureHost, currentHost: () => integrationMcpHost }
}
