// Shared by ChatListPanel and chat/chatList/ChatRow; a plain module so the component files export only components
// (react-refresh/only-export-components).
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { SIDEBAR_CONVERSATION_TYPES, SIDEBAR_MESSAGE_FILTERS, type SidebarFilter } from '@/lib/sidebarChatsBridge'

// @@@chat-list-agent-status (#437) - an agent chat is glanceable in the list when its presence shows
export function chatIsAgent(chat: ChatItem, identity?: { type: 'human' | 'agent' }): boolean {
  return identity?.type === 'agent'
}

type ConversationType = (typeof SIDEBAR_CONVERSATION_TYPES)[number]

export function matchesSidebarFilters(
  filters: readonly SidebarFilter[],
  type: ConversationType | undefined,
  mentions: boolean,
  unread: boolean,
): boolean {
  const matchesType = !SIDEBAR_CONVERSATION_TYPES.some(option => filters.includes(option))
    || (type !== undefined && filters.includes(type))
  const matchesState = !SIDEBAR_MESSAGE_FILTERS.some(option => filters.includes(option))
    || (mentions && filters.includes('mentions'))
    || (unread && filters.includes('unread'))
  return matchesType && matchesState
}
