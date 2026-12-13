import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { RuntimeAuth } from '@gugu/core'
import type { GuguMcpRequestTracker } from '../gugu-mcp-host'
import { registerGuguTool } from './register-gugu-tool.mjs'

export interface SessionWebSearch {
  /** Evaluated when the harness connects. */
  available(): boolean
  run(query: string, signal: AbortSignal): Promise<string>
}
/** The host's search, before it is bound to the session's owner: it reads the login through `authenticate`. */
export interface SessionWebSearchSource {
  available(): boolean
  run(query: string, authenticate: (signal: AbortSignal) => Promise<RuntimeAuth>, signal: AbortSignal): Promise<string>
}

export function registerGuguWebSearchTool(server: McpServer, search: SessionWebSearch, track: GuguMcpRequestTracker): void {
  registerGuguTool(server, {
    name: 'web_search',
    description: 'Search the web for current information. Returns the search results, the model that searched and one search\'s estimated price in CNY.',
    schema: z.object({ query: z.string().trim().min(1) }).strict(),
  }, async (args, signal) => ({
    content: [{ type: 'text' as const, text: await search.run((args as { query: string }).query, signal) }],
  }), track)
}
