import { createLogger } from '../lib/logger'

/**
 * Antigravity 等原生引擎首次接收消息时，须已拿到这条会话授权的 Gugu `tools/list` 回包。
 * 就绪便开门。达到启动预算仍开放并告警，以免 MCP 故障阻塞消息。
 */
const MCP_READY_GATE_BUDGET_MS = 60_000

interface ToolsListedSource {
  onToolsListed(key: string, listener: () => void): () => void
}

export function guguMcpToolsListedGate(
  host: ToolsListedSource,
  grantKey: string,
  sessionId: string,
  budgetMs: number = MCP_READY_GATE_BUDGET_MS,
): Promise<void> {
  return watchToolsListed(host, grantKey, sessionId, budgetMs)()
}

/**
 * 现在就订阅,预算从**第一次调返回的函数**起算:订阅要赶在引擎进程起来之前,而「等多久算等不到」只能从真正
 * 开始等算 —— 中间隔着起进程、开会话、回放旧会话,哪一段都可能比预算长。
 */
function watchToolsListed(host: ToolsListedSource, grantKey: string, sessionId: string, budgetMs: number): () => Promise<void> {
  const { promise: listed, resolve: markListed } = Promise.withResolvers<void>()
  const unsubscribe = host.onToolsListed(grantKey, () => {
    unsubscribe()
    markListed()
  })
  let waiting: Promise<void> | undefined
  return () => waiting ??= new Promise<void>((resolve) => {
    const budget = setTimeout(() => {
      createLogger('sessionpage').warn(
        { sessionId, budgetMs, grantKey },
        'MCP tools/list did not arrive within the startup budget; opening the startup gate anyway',
      )
      unsubscribe()
      resolve()
    }, budgetMs)
    void listed.then(() => {
      clearTimeout(budget)
      resolve()
    })
  })
}

/** 咕咕自己那台之外的托管 server(集成、App)等这么久:它们起不来时,首句不该陪着等满一分钟。 */
const HOSTED_MCP_READY_GATE_BUDGET_MS = 15_000

interface HostedToolsListedSource extends ToolsListedSource {
  grantKeyFor(url: string): string | undefined
}

/**
 * 聊天面板腿的首句门(引擎先连上 MCP 才有工具的那几家,Antigravity `agy acp`):等这条会话里**由咕咕托管**的每一台
 * 都送出过 `tools/list` —— 咕咕那台、集成、App(浏览器等,实测比首句晚到近 1 秒)。别处的地址(资源库里的远端
 * server)看不见它的应答,不等。调用即订阅;返回的函数才开始等、开始计预算。
 */
export function hostedMcpToolsListedGate(
  hosts: ReadonlyArray<HostedToolsListedSource | null | undefined>,
  servers: ReadonlyArray<{ url?: string; owner?: string }>,
  sessionId: string,
): () => Promise<void> {
  const watched = servers.flatMap(({ url, owner }) => {
    if (url === undefined) return []
    for (const host of hosts) {
      const key = host?.grantKeyFor(url)
      if (host && key !== undefined) {
        return [watchToolsListed(host, key, sessionId,
          owner === 'gugu' ? MCP_READY_GATE_BUDGET_MS : HOSTED_MCP_READY_GATE_BUDGET_MS)]
      }
    }
    return []
  })
  return async () => { await Promise.all(watched.map((wait) => wait())) }
}

export function createSessionMcpStartupHooks(readHosts: () => Parameters<typeof hostedMcpToolsListedGate>[0]) {
  return {
    openedProviderSession: (info: { forkFromProviderSessionId?: string; providerSessionId?: string | null }) =>
      info.forkFromProviderSessionId ?? info.providerSessionId ?? undefined,
    sessionToolsListed: (servers: Parameters<typeof hostedMcpToolsListedGate>[1], sessionId: string) =>
      hostedMcpToolsListedGate(readHosts(), servers, sessionId),
  }
}
