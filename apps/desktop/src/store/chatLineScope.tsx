import { createElement, type ReactNode } from 'react'
import { ChatStoreProvider, useChatStore, type ChatContextValue } from './chatContext'
import { useChatLine } from './useChatConversation'

/** An explicit viewport keeps its own scope across changes to the main selection. */
export function ChatLineScope({ chatId, children, onNavigate }: {
  chatId: string | null; children?: ReactNode; onNavigate?: ChatContextValue['setActiveChatId']
}) {
  const store = useChatStore()
  const line = useChatLine(chatId, store.conversations, store.chats, store.subscribeAccountRevision)
  return createElement(ChatStoreProvider, { draftWriter: store, value: { ...store, ...line, activeChatId: chatId,
    setActiveChatId: onNavigate ?? store.setActiveChatId } }, children)
}
