import type { NormalizedEvent } from '@gugu/session-core/acp';
import type { AcpClientFactory } from '@gugu/session-core/agents/plugins';

type ToolEvent = Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>;

/**
 * Kiro 3.8 reports a loaded MCP tool's call as one more tool call titled `@<server>/<tool>`, naming its server only in
 * `_meta.kiro.serverName`; the proxy's own steps (`Tool Load` / `Tool Call`) carry neither (3.8.2 real turn,
 * 2026-12-06). That call is `mcp__<server>__<tool>`, as every other part of Gugu knows an MCP call. Anything else stays
 * as it came.
 */
function withIdentity<Event extends ToolEvent>(event: Event): Event {
  const server = (event._meta as { kiro?: { serverName?: unknown } } | null | undefined)?.kiro?.serverName;
  if (event.toolName || typeof server !== 'string' || !server || !event.title?.startsWith(`@${server}/`)) return event;
  const tool = event.title.slice(server.length + 2);
  return tool ? { ...event, toolName: `mcp__${server}__${tool}` } : event;
}

/** Live updates and approval cards read the same identity. */
export function withServerTitledMcpIdentity(toClient: AcpClientFactory): AcpClientFactory {
  return (agent) => {
    const client = toClient(agent);
    return {
      ...client,
      sessionEvent: (params) => client.sessionEvent(params.event.kind === 'tool_call' || params.event.kind === 'tool_update'
        ? { ...params, event: withIdentity(params.event) } : params),
      requestPermission: (params) => client.requestPermission(params.toolCall ? { ...params, toolCall: withIdentity(params.toolCall) } : params),
    };
  };
}
