import { createElement, type ReactNode } from 'react'
import { ChatStoreProvider, useChatStore, type ChatContextValue } from './chatContext'
import { useChatConversation } from './useChatConversation'
import { chatRowOf } from '../lib/visibleTopicRows'

/** An explicit viewport keeps its own scope across changes to the main selection. */
export function ChatLineScope({ chatId, children, onNavigate }: {
  chatId: string | null; children?: ReactNode; onNavigate?: ChatContextValue['setActiveChatId']
}) {
  const store = useChatStore()
  const line = useChatConversation(chatId, store.conversations)
  return createElement(ChatStoreProvider, { draftWriter: store, value: { ...store, ...line, activeChatId: chatId,
    activeChat: chatRowOf(store.chats, chatId),
    setActiveChatId: onNavigate ?? store.setActiveChatId } }, children)
}
