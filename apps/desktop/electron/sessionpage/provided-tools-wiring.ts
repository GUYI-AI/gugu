// 资源库 → MCP「咕咕提供」: the session backend lists the gugu server's and the connected apps' tools with the host's own
// listers. Every entry hands them in before boot: the desktop/server bridge when it loads (emdash-main-bridge.ts;
// main.ts has already loaded both modules), the headless host after its electron hook (session-host-entry.ts).
import { guguMcpTools } from '../acp-engine-utils'
import { listConnectedTools } from '../integration-mcp-bridge'
import { setProvidedToolsHost } from '../session/main/core/mcp-library/provided-host'

export function wireProvidedTools(): void {
  setProvidedToolsHost({ guguMcpTools, listConnectedTools })
}
