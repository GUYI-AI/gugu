import { compareAskingYouFirst } from '@gugu/core/shared/ui/chatModels'
import { useStoreValueBy } from '@/store/chatContext'
import { topicsOfChat } from './innerSidebarTopicsModel'

/** The 详情 page's topic menu: the topics calling you first (owner N30), then by activity. Only the sidebar orders by pin. */
export function useGroupTopics(chatId: string | null) {
  // Only this chat's topics: a message elsewhere must not redraw the header that shows them.
  return useStoreValueBy(
    (store) => (chatId ? topicsOfChat(store.chats, chatId, { pinnedFirst: false }).sort(compareAskingYouFirst) : []),
    (store) => [chatId, chatId && store.chats.filter((row) => row.source_chat_id === chatId)],
  )
}
