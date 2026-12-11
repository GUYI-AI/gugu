import type { GuguMcpContext } from '../acp-engine-utils'
// @ts-expect-error -- the shared IM transport lives in an untyped ESM module.
import { restRpc } from '../mcp/gugu-im-server.mjs'
import { bindComputerTabDirectory } from '../session/main/core/browser/computer-tabs'
import type { Groups } from '../session/main/core/browser/computer-tab-directory'

async function actualGroups(context: GuguMcpContext, signal: AbortSignal): Promise<Groups> {
  if (context.kind !== 'social' || context.forkOf || !context.agentId) return new Map()
  const rows: unknown = await restRpc(context, 'list_my_chats_as', { p_as_user_id: context.agentId }, 'chat', undefined, signal)
  if (!Array.isArray(rows)) throw new Error('The agent membership is unavailable')
  return new Map(rows.flatMap((row: { kind?: unknown; chat_id?: unknown; title?: unknown } | null): [string, string][] =>
    row?.kind === 'group' && typeof row.chat_id === 'string' ? [[row.chat_id, typeof row.title === 'string' ? row.title : '']] : []))
}

/** Private host API for the later computer tool. No agent/renderer IPC accepts an identity from the command payload. */
export function bindComputerTabs(context: GuguMcpContext, lifetime: AbortSignal) {
  if (!context.nativeSessionId) throw new Error('The session has no local tab directory')
  return bindComputerTabDirectory({
    actorId: context.kind === 'social' && !context.forkOf ? context.agentId : null,
    sessionId: context.nativeSessionId,
    signal: lifetime,
    loadGroups: signal => actualGroups(context, signal),
  })
}
