// Shared by ChatListPanel and chat/chatList/ChatRow; a plain module so the component files export only components
// (react-refresh/only-export-components).
import type { ChatItem } from '@gugu/core/shared/types/chat'

// @@@chat-list-agent-status (#437) - an agent chat is glanceable in the list when its presence shows
export function chatIsAgent(chat: ChatItem, identity?: { type: 'human' | 'agent' }): boolean {
  return chat.kind === 'ai' || identity?.type === 'agent'
}
