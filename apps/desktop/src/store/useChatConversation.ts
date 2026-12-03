import { readableTopic } from '../lib/readableTopic'
import { useReplica, valueOf } from '../lib/replica'
import { readRevisionResourceKey } from '../lib/accountRevisionCoordinator'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import type { ChatContextValue } from './chatContext'
import { ChatHistoryWindow } from './chatHistoryWindow'
import type { ConversationSnapshot, ConversationViewport } from './chatWindowCache'
import { deriveThreadScope } from './threadScope'

type ConversationActions = Pick<ChatContextValue,
  'sendAttachments' | 'sendMessage' | 'toggleReaction' | 'refreshMessages' | 'loadOlderMessages' | 'loadNewerMessages' |
  'loadMessageAnchor' | 'returnToLatestMessages' | 'markMessageVisible' |
  'removeMessage' | 'deleteMessage' | 'appendMessage' | 'openThread' |
  'openUnreadChat' | 'jumpToUnreadEntry' | 'unreadEntry'>

export type ChatConversationAccess = {
  read: (chatId: string, viewport?: ConversationViewport) => ConversationSnapshot
  subscribe: (chatId: string, listener: (rows: MessageItem[]) => void, viewport: ConversationViewport) => () => void
  setFollowingTail: (chatId: string, viewport: ConversationViewport, following: boolean | undefined) => void
  actions: (chatId: string | null, viewport?: ConversationViewport) => ConversationActions
  errorOf: (chatId: string | null) => Error | null
}
const EMPTY: ConversationSnapshot = {
  messageWindow: new ChatHistoryWindow().getSnapshot(), openSettled: false, loading: false, memberReadSeqs: {},
  activeThreadRootId: null, threadMessages: [], loadingThread: false,
}

/** Every surface observes the account's same conversation, with account read state and a presenter-owned history window. */
export function useChatConversation(chatId: string | null, access: ChatConversationAccess, passive = false) {
  const { subscribe: observe, read: snapshot, actions: actionsOf, setFollowingTail: reportFollowing } = access
  const viewport = useMemo<ConversationViewport>(() => ({ chatId, passive }), [chatId, passive])
  const setFollowingTail = useCallback((following: boolean | undefined) => {
    if (chatId) reportFollowing(chatId, viewport, following)
  }, [reportFollowing, chatId, viewport])
  const subscribe = useCallback((listener: () => void) => chatId ? observe(chatId, listener, viewport) : () => undefined, [observe, chatId, viewport])
  const read = useCallback(() => chatId ? snapshot(chatId, viewport) : EMPTY, [snapshot, chatId, viewport])
  const state = useSyncExternalStore(subscribe, read)
  const actions = useMemo(() => actionsOf(chatId, viewport), [actionsOf, chatId, viewport])
  const { messageWindow, memberReadSeqs, activeThreadRootId, threadMessages, loadingThread } = state
  const { messages, hasOlder: hasMoreOlder } = messageWindow
  const threadScope = useMemo(() => deriveThreadScope({ rootId: activeThreadRootId, messages,
    threadMessages, loadingThread, loadingMessages: state.loading }), [activeThreadRootId, messages, threadMessages, loadingThread, state.loading])
  return { ...actions, setFollowingTail, messages, messageWindow, memberReadSeqs, hasMoreOlder,
    loadingOlder: messageWindow.loading === 'older', loadingMessages: state.loading, messageWindowReady: state.openSettled,
    messagesError: access.errorOf(chatId), activeThreadRootId, threadMessages, loadingThread, threadScope }
}
/** A viewport resolves its chat independently of whether the viewer has an inbox row for it. */
export function useChatLine(chatId: string | null, access: ChatConversationAccess, chats: readonly ChatItem[], subscribe: ChatContextValue['subscribeAccountRevision'], passive = false) {
  const line = useChatConversation(chatId, access, passive)
  const listed = chats.find(chat => chat.id === chatId)
  const reading = useReplica(readableTopic, chatId && !listed ? [chatId] : null)
  const topic = valueOf(reading)
  useEffect(() => {
    if (!topic || listed) return
    return subscribe(['chat_changed', 'chat_members_changed'], operations => {
      if (operations.some(operation => {
        const membership = operation.event === 'chat_members_changed'
        const { chatId, entityId } = readRevisionResourceKey(operation.payload, membership ? 'chat_members_changed' : 'chat_changed')
        return chatId === topic.id || entityId === topic.id || (chatId === topic.source_chat_id && membership)
      })) void readableTopic.refresh(topic.id)
    }, () => { void readableTopic.refresh(topic.id) })
  }, [listed, topic, subscribe])
  return { ...line, activeChat: listed ?? topic ?? null }
}
