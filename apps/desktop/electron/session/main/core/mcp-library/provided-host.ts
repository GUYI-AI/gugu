// The two tool listers behind 资源库 → MCP「咕咕提供」live in the host, not in the session backend: the gugu MCP
// server is assembled from the host's mcp/* registrars, and the connected-apps bridge runs in the host. The host hands
// them in before boot (sessionpage/provided-tools-wiring.ts), so this side never imports the host.
import type { guguMcpTools } from '../../../../acp-engine-utils';
import type { listConnectedTools } from '../../../../integration-mcp-bridge';

export interface ProvidedToolsHost {
  guguMcpTools: typeof guguMcpTools;
  listConnectedTools: typeof listConnectedTools;
}

let host: ProvidedToolsHost | null = null;

export function setProvidedToolsHost(next: ProvidedToolsHost): void {
  host = next;
}

export function providedToolsHost(): ProvidedToolsHost {
  if (!host) throw new Error('MCP library: the host did not hand in its tool listers (setProvidedToolsHost) before boot');
  return host;
}
