import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { integrationPluginRegistry } from '@gugu/session-plugins/integrations';
import { libraryMcpToolOf, type LibraryMcpCheck, type LibraryMcpProvided, type LibraryMcpProvidedServer } from '@shared/mcp-library';
import { GUGU_MCP_SERVER_NAME } from '../../../../foundation/gugu-mcp-name.mjs';
import { connectedSessionIntegrations } from '../integrations/session-integrations';
import { providedToolsHost } from './provided-host';
import { mcpLibraryService } from './service';

export type AppMcpProvided = { servers(): LibraryMcpProvidedServer[]; tools(key: string): Promise<readonly Tool[]> };

/** 集成那台的名字 —— 与 integration-mcp-bridge 里 `new McpServer({ name: 'connected-apps' })` 同一个。 */
const INTEGRATION_SERVER = 'connected-apps';

/**
 * 「咕咕提供」里递给 agent 的那几台,取自递送本身的来源:集成 = `connectedSessionIntegrations` 汇成的那一台 `connected-apps`;
 * App = `appProgramRegistry.installed()`(会话网关递的就是这份程序描述),名字照 `appServerName`。❌ 另抄一份。
 * 工具列表在 `providedTools` 里按需取:列 App 的工具会把程序起起来。
 */
export async function libraryMcpProvided(apps: AppMcpProvided): Promise<LibraryMcpProvided> {
  const integrations = await connectedSessionIntegrations();
  const servers: LibraryMcpProvidedServer[] = integrations.length ? [{
    key: 'integrations',
    group: 'integrations',
    name: INTEGRATION_SERVER,
    transport: 'http',
    from: integrations.map(({ integrationId }) => integrationPluginRegistry.get(integrationId)?.metadata.name ?? integrationId),
    reach: 'every-task',
  }] : [];
  const appServers = apps.servers();
  return { builtIn: [GUGU_MCP_SERVER_NAME], guguToolsOff: await mcpLibraryService.guguToolsOff(), servers: servers.concat(appServers) };
}

/**
 * 一台的工具列表,和递给 agent 时 `tools/list` 答的是同一份(内置:宿主组装的那台 server;集成:桥的 `listConnectedTools`;
 * App:`appProgramRegistry.tools`)。
 */
export async function libraryMcpProvidedTools(key: string, apps: AppMcpProvided): Promise<LibraryMcpCheck> {
  const signal = AbortSignal.timeout(30_000);
  const at = new Date().toISOString();
  let tools: readonly Tool[];
  if (key === GUGU_MCP_SERVER_NAME) tools = await providedToolsHost().guguMcpTools();
  else if (key === 'integrations') tools = await providedToolsHost().listConnectedTools(await connectedSessionIntegrations(), signal, { requestId: 'library' });
  else tools = await apps.tools(key);
  return { status: 'ok', at, tools: tools.map(libraryMcpToolOf) };
}
