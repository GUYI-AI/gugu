import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js'
import { guguToolGroupOf, type GuguToolsOff } from '@shared/gugu-tool-groups'

/** 资源库 → MCP 里关掉的内置工具组(那台机器 KV 里的那一份);宿主就绪前没设 = 全开。 */
let guguToolsOffReader: () => Promise<GuguToolsOff> = async () => []
export function setGuguToolsOffReader(read: () => Promise<GuguToolsOff>): void {
  guguToolsOffReader = read
}
export const guguToolsOff = (): Promise<GuguToolsOff> => guguToolsOffReader()

/** 已连上的那几台,开关一变就当场改它们(`applyGuguToolsOff`)。 */
export const liveGuguServers = new Set<McpServer>()

/** 按开关给一台的工具标 enabled;变了就返回 true。关掉的工具原生清单、catalog 都不列,按名调也被拒(SDK 认 enabled)。 */
export function switchGuguTools(server: McpServer, off: ReadonlySet<string>): boolean {
  let changed = false
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    const enabled = !off.has(guguToolGroupOf(name) ?? '')
    if (tool.enabled !== enabled) { tool.enabled = enabled; changed = true }
  }
  return changed
}

/** 开关改了:作用到每台已连上的 server,发一次 `notifications/tools/list_changed`,支持它的 harness 当场重新列工具。 */
export function applyGuguToolsOff(off: GuguToolsOff): void {
  const set = new Set<string>(off)
  for (const server of liveGuguServers) if (switchGuguTools(server, set) && server.isConnected()) void server.sendToolListChanged()
}

export const registeredTools = (server: McpServer) => (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools
