import type { GuguMcpContext } from '../acp-engine-utils'
// @ts-expect-error -- the shared IM transport lives in an untyped ESM module.
import { restRpc } from '../mcp/gugu-im-server.mjs'
import { bindComputerTabDirectory } from '../session/main/core/browser/computer-tabs'
import type { Chats } from '../session/main/core/browser/computer-tab-directory'

/** The chats the agent itself is a member of, each as its tabs' `where` says it. */
async function chatsOf(context: GuguMcpContext, signal: AbortSignal): Promise<Chats> {
  if (context.kind !== 'social' || context.forkOf || !context.agentId) return new Map()
  const rows: unknown = await restRpc(context, 'list_my_chats_as', { p_as_user_id: context.agentId }, 'chat', undefined, signal)
  if (!Array.isArray(rows)) throw new Error('The agent membership is unavailable')
  return new Map(rows.flatMap((row: { kind?: unknown; chat_id?: unknown; name?: unknown } | null): [string, string][] => {
    if (typeof row?.chat_id !== 'string') return []
    if (row.kind === 'dm') return [[row.chat_id, 'your private chat']]
    return row.kind === 'group' || row.kind === 'topic' ? [[row.chat_id, `${row.kind} ${typeof row.name === 'string' ? row.name : row.chat_id}`]] : []
  }))
}

/** Private host API for the later computer tool. No agent/renderer IPC accepts an identity from the command payload. */
export function bindComputerTabs(context: GuguMcpContext, lifetime: AbortSignal) {
  if (!context.nativeSessionId) throw new Error('The session has no local tab directory')
  return bindComputerTabDirectory({
    actorId: context.kind === 'social' && !context.forkOf ? context.agentId : null,
    sessionId: context.nativeSessionId,
    signal: lifetime,
    loadChats: signal => chatsOf(context, signal),
  })
}
