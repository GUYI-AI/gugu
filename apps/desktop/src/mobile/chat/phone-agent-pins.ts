import type { ChatItem } from '@gugu/core/shared/types/chat'
import { isConversationOf } from '@/lib/agents/ownedAgentConversation'

/** The chat-list row of an agent's conversation: its 置顶 is the agent's 置顶, as in the session menus (row-pin.ts). */
export function agentChatRow(chats: readonly ChatItem[], agentUserId: string | null | undefined): ChatItem | undefined {
  return agentUserId ? chats.find(chat => isConversationOf(chat.kind, chat.peer_user_id, agentUserId)) : undefined
}

/** Pinned agents first; everyone else keeps their order. */
export function pinnedAgentsFirst<T>(items: readonly T[], agentUserIdOf: (item: T) => string | null | undefined, chats: readonly ChatItem[]): T[] {
  const pinned = (item: T) => Number(Boolean(agentChatRow(chats, agentUserIdOf(item))?.is_pinned))
  return [...items].sort((a, b) => pinned(b) - pinned(a))
}
