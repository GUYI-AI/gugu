import { readableTopic } from '../lib/readableTopic'
import { useReplica, valueOf } from '../lib/replica'
import { subscribeTopicLineChanges } from '../lib/topicLineChanges'
import { useAuth } from './auth'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import type { ChatContextValue } from './chatContext'
import { ChatHistoryWindow } from './chatHistoryWindow'
import type { ConversationSnapshot, ConversationViewport } from './chatWindowCache'
import { deriveThreadScope } from './threadScope'

type ConversationActions = Pick<ChatContextValue,
  'sendAttachments' | 'sendMessage' | 'toggleReaction' | 'refreshMessages' | 'loadOlderMessages' | 'loadNewerMessages' |
  'loadMessageAnchor' | 'returnToLatestMessages' | 'markMessageVisible' |
  'removeMessage' | 'deleteMessage' | 'appendMessage' | 'openThread' |
  'openUnreadChat' | 'jumpToUnreadEntry' | 'unreadEntry' | 'unreadOpening'>

export type ChatConversationAccess = {
  read: (chatId: string, viewport?: ConversationViewport) => ConversationSnapshot
  subscribe: (chatId: string, listener: (rows: MessageItem[]) => void, viewport: ConversationViewport) => () => void
  setFollowingTail: (chatId: string, viewport: ConversationViewport, following: boolean | undefined) => void
  actions: (chatId: string | null, viewport?: ConversationViewport) => ConversationActions
  errorOf: (chatId: string | null) => Error | null
}
const EMPTY: ConversationSnapshot = {
  messageWindow: new ChatHistoryWindow().getSnapshot(), openSettled: false, openCovered: false, loading: false, memberReadSeqs: {}, memberJoinSeqs: {},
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
  const { messageWindow, memberReadSeqs, memberJoinSeqs, activeThreadRootId, threadMessages, loadingThread } = state
  const { messages, hasOlder: hasMoreOlder } = messageWindow
  const threadScope = useMemo(() => deriveThreadScope({ rootId: activeThreadRootId, messages,
    threadMessages, loadingThread, loadingMessages: state.loading }), [activeThreadRootId, messages, threadMessages, loadingThread, state.loading])
  return { ...actions, setFollowingTail, messages, messageWindow, memberReadSeqs, memberJoinSeqs, hasMoreOlder,
    loadingOlder: messageWindow.loading === 'older', loadingMessages: state.loading, messageWindowReady: state.openSettled, messageWindowCovered: state.openCovered,
    messagesError: access.errorOf(chatId), activeThreadRootId, threadMessages, loadingThread, threadScope }
}
/** A viewport resolves its chat independently of whether the viewer has an inbox row for it. */
export function useChatLine(chatId: string | null, access: ChatConversationAccess, chats: readonly ChatItem[], passive = false) {
  const line = useChatConversation(chatId, access, passive)
  const userId = useAuth().user?.id ?? null
  const listed = chats.find(chat => chat.id === chatId)
  const reading = useReplica(readableTopic, chatId && !listed ? [chatId] : null)
  const topic = valueOf(reading)
  const watched = !listed && topic ? topic : null
  // @@@watched-topic — a topic I read without a seat is kept by its group's head channel, as the group's topic list is
  // (@@@topic-lines): its row there (a rename, its seats, its archival) or a gap in that channel reads it again.
  useEffect(() => {
    if (!watched || !userId) return
    return subscribeTopicLineChanges((viewerId, groupId, change) => {
      if (viewerId !== userId || groupId !== watched.source_chat_id) return
      if (change.kind === 'all' || (change.kind === 'row' && change.topicId === watched.id)) void readableTopic.refresh(watched.id)
    })
  }, [watched, userId])
  // It is readable only while I sit in its group: the group leaving my list, or coming back, reads it again.
  const sourceListed = !!watched && chats.some(chat => chat.id === watched.source_chat_id)
  const seenSource = useRef<{ topicId: string; listed: boolean } | null>(null)
  useEffect(() => {
    const before = seenSource.current
    seenSource.current = watched ? { topicId: watched.id, listed: sourceListed } : null
    if (watched && before?.topicId === watched.id && before.listed !== sourceListed) void readableTopic.refresh(watched.id)
  }, [watched, sourceListed])
  return { ...line, activeChat: listed ?? topic ?? null }
}
