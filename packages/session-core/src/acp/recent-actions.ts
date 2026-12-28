import { toolDisplayName, type ToolNode } from './models/turns'

/** The product-wide window used by presence and the recent-action popover. */
export const RECENT_ACTION_WINDOW_MS = 5 * 60 * 1000
export const RECENT_ACTION_MAX_ENTRIES = 60

/** Keep the UI vocabulary independent of each provider's raw tool names. */
export function recentActionName(node: ToolNode): string | null {
  if (node.kind === 'execute-tool-call') return 'Bash'
  if (node.kind === 'read-tool-call') return 'Read'
  if (node.kind === 'search-tool-call') return 'Search'
  if (node.kind === 'web-fetch-tool-call') return 'Web'
  if (node.kind === 'mcp-tool-call') return toolDisplayName(node) || 'MCP'
  if (node.kind === 'spawn-subagent-tool-call') return 'Subagent'
  if (node.kind === 'create-plan-tool-call') return 'Plan'
  if (node.kind === 'patch-tool-call') return 'Edit'
  if (node.kind === 'unknown-tool-call') return node.name || null
  return null
}
