import type { ChatItem } from '@gugu/core/shared/types/chat'
import { isConversationOf } from '@/lib/agents/ownedAgentConversation'

/** Each agent's chat-list row, by agent: its 置顶 is the agent's 置顶, as in the session menus (row-pin.ts).
 * One pass over the chats, for the order of a drawer and for its rows. */
export function agentChats(chats: readonly ChatItem[]): ReadonlyMap<string, ChatItem> {
  const byAgent = new Map<string, ChatItem>()
  for (const chat of chats) {
    const agentUserId = chat.peer_user_id
    if (agentUserId && !byAgent.has(agentUserId) && isConversationOf(chat.kind, agentUserId, agentUserId)) byAgent.set(agentUserId, chat)
  }
  return byAgent
}

/** Pinned agents first; everyone else keeps their order. */
export function pinnedAgentsFirst<T>(items: readonly T[], agentUserIdOf: (item: T) => string | null | undefined, byAgent: ReadonlyMap<string, ChatItem>): T[] {
  const pinned = (item: T) => Number(Boolean(byAgent.get(agentUserIdOf(item) ?? '')?.is_pinned))
  return [...items].sort((a, b) => pinned(b) - pinned(a))
}
