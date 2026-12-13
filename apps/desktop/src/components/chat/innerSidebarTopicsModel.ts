import type { ChatItem } from '@gugu/core/shared/types/chat'
import { compareChatsByActivityDesc, comparePinnedFirst } from '@gugu/core/shared/ui/chatModels'

/** 这个对话的话题,先按 `first`(侧栏:置顶的在前,同会话列表)、再按最近活动;归档的不算。 */
export function topicsOfChat(chats: readonly ChatItem[], chatId: string, first: (a: ChatItem, b: ChatItem) => number = comparePinnedFirst): ChatItem[] {
  return chats
    .filter((chat) => chat.kind === 'topic' && chat.source_chat_id === chatId && chat.status !== 'archived')
    .sort((a, b) => first(a, b) || compareChatsByActivityDesc(a, b))
}
