import { createElement, type ReactNode } from 'react'
import { ChatStoreProvider, useChatStore, type ChatContextValue } from './chatContext'
import { useChatLine } from './useChatConversation'

/**
 * An explicit viewport keeps its own scope across changes to the main selection. `passive`: it only looks (a preview):
 * it shows what is local and starts the conversation's reads only when nothing is.
 */
export function ChatLineScope({ chatId, children, onNavigate, passive }: {
  chatId: string | null; children?: ReactNode; onNavigate?: ChatContextValue['setActiveChatId']; passive?: boolean
}) {
  const store = useChatStore()
  const line = useChatLine(chatId, store.conversations, store.chats, store.subscribeAccountRevision, passive)
  return createElement(ChatStoreProvider, { draftWriter: store, value: { ...store, ...line, activeChatId: chatId,
    setActiveChatId: onNavigate ?? store.setActiveChatId } }, children)
}
