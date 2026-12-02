import { app } from 'electron'
import { createDesktopGuguMcpHost, type DesktopGuguMcpHost } from './acp-engine-utils'
import type { GuguMcpHostPersistence } from './gugu-mcp-host'
import { createLogger } from './lib/logger'
import { createStableMcpPersistence, persistedMcpGrantCount } from './stable-mcp-persistence'

interface PersistenceDeps {
  sessionpageAgentRehydration: () => Promise<void>
  isQuitting: () => boolean
  loadEmdashBridge: () => Pick<typeof import('./sessionpage/emdash-main-bridge'), 'ensureEmdashSession'> | null
}

export function createSessionMcpPersistence({ sessionpageAgentRehydration, isQuitting, loadEmdashBridge }: PersistenceDeps) {
  /** #6264 咕咕 MCP / 集成转发口活过宿主进程重启(见 stable-mcp-persistence.ts);唤醒走「投递唤醒」同一个入口。 */
  return (name: string): GuguMcpHostPersistence => {
    const logger = createLogger('stable-endpoint')
    return createStableMcpPersistence({
      name,
      dataDir: app.getPath('userData'),
      ready: () => sessionpageAgentRehydration().catch(() => undefined),
      quitting: isQuitting,
      wake: async (sessionId) => {
        const emdash = loadEmdashBridge()
        if (!emdash) throw new Error('session-page session lifecycle is unavailable')
        await emdash.ensureEmdashSession(sessionId)
      },
      log: {
        info: (message, fields) => logger.info(fields ?? {}, message),
        warn: (message, fields) => logger.warn(fields ?? {}, message),
      },
    })
  }
}

function hasPersistedMcpGrants(name: string): boolean {
  return persistedMcpGrantCount(app.getPath('userData'), name) > 0
}

interface PersistedMcpHostDeps {
  primaryGuguMcpHost: () => DesktopGuguMcpHost | null
  setPrimaryGuguMcpHost: (host: DesktopGuguMcpHost) => void
  stableMcpPersistence: (name: string) => GuguMcpHostPersistence
  ensureIntegrationMcpHost: () => { start: () => Promise<unknown> }
  getExtensionGatewayHost: () => { start: () => Promise<unknown> }
}

export function startPersistedMcpHosts(deps: PersistedMcpHostDeps): void {
  const { primaryGuguMcpHost, setPrimaryGuguMcpHost, stableMcpPersistence, ensureIntegrationMcpHost, getExtensionGatewayHost } = deps
  // #6264 重启前发出去的卡还有 agent 拿着(tmux 里的会话):开机**第一步**就把端口绑回来。agent 的 HTTP MCP 客户端在宿主
  // 一退就开始重连(claude:5 次、退避 1/2/4/8 s,15 s 内用完就永远放弃),而开机到会话页就绪要十几秒;端口晚绑,
  // 这段时间里它每一发都是「连接被拒绝」(10-08 ThinkPad 换版实测:端口在退出后约 20 s 才开,五条车道全部失联)。
  // 绑上以后,开机期间进来的请求挂在 restore 上,等会话页就绪再处理(见 stableMcpPersistence 的 wake)。集成那台、扩展网关同理。
  if (hasPersistedMcpGrants('gugu-mcp')) {
    let host = primaryGuguMcpHost()
    if (!host) {
      host = createDesktopGuguMcpHost(stableMcpPersistence('gugu-mcp'))
      setPrimaryGuguMcpHost(host)
    }
    void host.start().catch((err: unknown) => createLogger('stable-endpoint').warn({ err }, '咕咕 MCP 没能提前绑回端口'))
  }
  if (hasPersistedMcpGrants('integration-mcp')) {
    void ensureIntegrationMcpHost().start().catch((err: unknown) => createLogger('stable-endpoint').warn({ err }, '集成转发口没能提前绑回端口'))
  }
  if (hasPersistedMcpGrants('extension-gateway')) {
    void getExtensionGatewayHost().start().catch((err: unknown) => createLogger('stable-endpoint').warn({ err }, '扩展网关没能提前绑回端口'))
  }
}
