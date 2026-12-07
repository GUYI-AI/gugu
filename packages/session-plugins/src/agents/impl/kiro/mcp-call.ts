import type { NormalizedEvent } from '@gugu/session-core/acp';
import type { AcpClientFactory } from '@gugu/session-core/agents/plugins';

type ToolEvent = Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>;

/**
 * Kiro 3.8 reports a loaded MCP tool's call as one more tool call titled `@<server>/<tool>`, naming its server only in
 * `_meta.kiro.serverName`; the proxy's own steps (`Tool Load` / `Tool Call`) carry neither. That call is
 * `mcp__<server>__<tool>`, as every other part of Gugu knows an MCP call.
 */
function mcpName(event: ToolEvent): string | null {
  const server = (event._meta as { kiro?: { serverName?: unknown } } | null | undefined)?.kiro?.serverName;
  if (event.toolName || typeof server !== 'string' || !server || !event.title?.startsWith(`@${server}/`)) return null;
  const tool = event.title.slice(server.length + 2);
  return tool ? `mcp__${server}__${tool}` : null;
}

/**
 * Kiro hands such a call's result back as `{response, message, imageBase64Urls}`, `response` being the tool's own
 * result as text (3.8.2, 2026-12-07); the tool's own result is read.
 */
function toolResult<Raw extends string | null | undefined>(rawOutput: Raw): Raw | string {
  try {
    const value = JSON.parse(rawOutput ?? '') as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const response = (value as { response?: unknown }).response;
      if (typeof response === 'string') return response;
    }
  } catch { /* not that wrapper */ }
  return rawOutput;
}

/** Live updates and approval cards read the same identity (3.8.2 real turns, 2026-12-06 and 12-07). */
export function withServerTitledMcpIdentity(toClient: AcpClientFactory): AcpClientFactory {
  return (agent) => {
    const client = toClient(agent);
    const mcpCalls = new Set<string>();
    const withIdentity = <Event extends ToolEvent>(event: Event): Event => {
      const name = mcpName(event);
      if (name) mcpCalls.add(event.toolCallId);
      if (!mcpCalls.has(event.toolCallId)) return event;
      return { ...event, ...(name ? { toolName: name } : {}), ...(event.rawOutput !== undefined ? { rawOutput: toolResult(event.rawOutput) } : {}) };
    };
    return {
      ...client,
      sessionEvent: (params) => client.sessionEvent(params.event.kind === 'tool_call' || params.event.kind === 'tool_update'
        ? { ...params, event: withIdentity(params.event) } : params),
      requestPermission: (params) => client.requestPermission(params.toolCall ? { ...params, toolCall: withIdentity(params.toolCall) } : params),
    };
  };
}
