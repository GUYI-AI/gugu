import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { ANTIGRAVITY_GUGU_SERVERS } from './session-bundle';

/**
 * Gugu's own tools need no approval: Antigravity asks for every MCP call outside full access, and `agy acp` takes no
 * approved list up front. It names the target in structured fields, never in the title alone (1.5.16): the lazily loaded
 * call's `rawInput` is exactly `{ServerName, ToolName, Arguments}`, `kind` `execute`, titled `MCP Tool <ToolName>`.
 * Gugu's server is `gugu-mcp`, and `gugu` in the entry a conversation opened before the rename restores — exact names,
 * ❌ never a suffix: `browser-use-mcp` is another server. Everything else — other MCP
 * servers (Gugu's other ones included), commands, file edits — still asks. The request names the server only, so a user's
 * own `gugu` entry in the managed MCP config would pass too (the same limit as Kiro's).
 */
export function preApproveGuguTool(request: RequestPermissionRequest): string | undefined {
  if (!isAgyGuguCall(request.toolCall)) return undefined;
  return request.options.find((option) => option.kind === 'allow_once')?.optionId;
}

const PROXY_FIELDS: ReadonlySet<string> = new Set(['ServerName', 'ToolName', 'Arguments']);

function isAgyGuguCall({ kind, title, rawInput }: RequestPermissionRequest['toolCall']): boolean {
  if (kind !== 'execute' || !rawInput || typeof rawInput !== 'object') return false;
  const input = rawInput as Record<string, unknown>;
  return Object.keys(input).every((key) => PROXY_FIELDS.has(key))
    && ANTIGRAVITY_GUGU_SERVERS.includes(input.ServerName as string)
    && typeof input.ToolName === 'string'
    && title === `MCP Tool ${input.ToolName}`;
}
