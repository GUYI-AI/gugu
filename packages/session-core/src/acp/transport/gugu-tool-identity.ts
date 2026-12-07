import type { McpSurfaceToolNames } from '../../agents/plugins/capabilities/mcp';
import type { AcpClient } from '../../agents/plugins/capabilities/acp';
import type { NormalizedEvent } from '../reducer/normalized-event';

/**
 * How Gugu's tools are spelled in one session's transcript: its harness's declaration on that leg
 * (`capabilities.mcp.toolNames`, resolved by the host), or `host` for a runtime whose every tool is Gugu's own, by its
 * bare name (the phone runtime: it runs Pi with Gugu's tools and nothing else).
 */
export type GuguToolSpelling = McpSurfaceToolNames | { kind: 'host' };

/** The phone runtime's spelling: it runs Pi with Gugu's tools and no others, each by its bare name. */
export const PHONE_TOOL_NAMES: GuguToolSpelling = { kind: 'host' };

type ToolEvent = Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>;

/** The one spelling every reader knows: `mcp__gugu__<tool>`. */
const canonical = (tool: string) => `mcp__gugu__${tool}`;

/** A proxied call's own tool and arguments, when the proxy names exactly one Gugu tool. */
function proxiedCall(spelling: Extract<McpSurfaceToolNames, { kind: 'proxied' }>, rawInput: string | null | undefined) {
  let input: Record<string, unknown> | null;
  try { input = JSON.parse(rawInput ?? '') as Record<string, unknown> | null; } catch { return null; }
  const calls = spelling.callsArg ? input?.[spelling.callsArg] : [input];
  // A batch of several is several calls under one row: it stays the proxy's own row, not one of them.
  if (!Array.isArray(calls) || calls.length !== 1) return null;
  const call = calls[0] as Record<string, unknown> | null;
  const name = call?.[spelling.toolArg];
  if (typeof name !== 'string' || !name.startsWith(spelling.prefix) || name.length === spelling.prefix.length) return null;
  const args = spelling.argsArg ? call?.[spelling.argsArg] ?? {} : Object.fromEntries(Object.entries(call ?? {}).filter(([key]) => key !== spelling.toolArg));
  return { toolName: canonical(name.slice(spelling.prefix.length)), rawInput: JSON.stringify(args) };
}

/**
 * The call under its canonical name (`mcp__gugu__<tool>`), read by the session's own declared spelling: one rule for
 * every harness, no harness named here. A name the spelling does not cover is left as it came (`mcp__<server>__<tool>`
 * is already canonical; anything else is the harness's own tool).
 */
function withGuguToolIdentity<Event extends ToolEvent>(event: Event, spelling: GuguToolSpelling): Event {
  const name = event.toolName ?? event.title;
  if (!name) return event;
  switch (spelling.kind) {
    case 'host':
      return name.startsWith('mcp__') ? event : { ...event, toolName: canonical(name) };
    case 'listed':
      return name.startsWith(spelling.prefix) && name.length > spelling.prefix.length
        ? { ...event, toolName: canonical(name.slice(spelling.prefix.length)) } : event;
    case 'proxied': {
      if (name !== spelling.proxyTool) return event;
      const call = proxiedCall(spelling, event.rawInput);
      return call ? { ...event, ...call } : event;
    }
    // Namespaced and server-proxied calls reach the transcript already canonical: their connection adapters join them
    // (codex `codex-mcp-call.ts`, antigravity `proxied-tool.ts`), approvals included.
    case 'namespaced':
    case 'server-proxied':
    case 'unmeasured':
      return event;
  }
}

/**
 * An event as every reader past ingress knows it: a Gugu tool call under `mcp__gugu__<tool>`. Applied where events
 * enter, never later: the live connection's client (`withGuguToolNames`) and a record source's entries (its locator's
 * `toolNames`).
 */
export function guguToolEvent(event: NormalizedEvent, spelling: GuguToolSpelling | undefined): NormalizedEvent {
  return spelling && (event.kind === 'tool_call' || event.kind === 'tool_update') ? withGuguToolIdentity(event, spelling) : event;
}

/** The live leg's ingress: session updates and approval cards both carry the canonical name. */
export function withGuguToolNames(client: AcpClient, spelling: GuguToolSpelling): AcpClient {
  return {
    ...client,
    sessionEvent: (params) => client.sessionEvent({ ...params, event: guguToolEvent(params.event, spelling) }),
    requestPermission: (params) => client.requestPermission(
      params.toolCall ? { ...params, toolCall: withGuguToolIdentity(params.toolCall, spelling) } : params,
    ),
  };
}
