import { IdentityDetail } from './IdentityDetail'
import { edition } from '@gugu/edition/renderer'
import type { IdentityDetailProps } from '@gugu/edition-api/contract/renderer'
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider'
import { useNativeAgentChats } from '@/hooks/useNativeAgentChats'
import { memo, useEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { installShellSlots, readShellSlots, type SlotRegistry } from '../lib/shellSlots'
import { subscribeShellChatActions, takeShellChatAction, type ShellChatAction, CHAT_LIST_SLOT_KEY, CHAT_SELECTION_HEAD, CHAT_SELECTION_FOOT, publishSidebarChatSignals, sidebarChatSignals } from '../lib/sidebarChatsBridge'
import { useChatStore } from '../store/chatContext'
import { ChatListPanel } from './ChatListPanel'
import { InnerSidebarTopics } from './chat/InnerSidebarTopics'
import { INNER_SIDEBAR_TOPICS_SLOT_PREFIX, innerSidebarTopicsSlotChat, innerSidebarTopicsSlotWindow } from '../lib/innerSidebarBridge'
import { useMarkChatsRead } from '../hooks/useMarkChatsRead'

installShellSlots(window, { identityDetails: !!edition.directory.IdentityDetail })

const EMPTY: ReadonlyMap<string, HTMLElement> = new Map()

/**
 * 聊天列表画进会话页侧栏「对话」那一格(gugu-dev#181):行就是聊天列表那一行原样搬过来,所以画它的仍是 ChatListPanel
 * (`placement="sidebar"`),❌ 在会话页里另写一份行。侧栏两枚页签上的未读数也从这里发过去 —— 不管「对话」那一格挂没挂着。
 */
export function ChatListSlotHost() {
  const { chats: imChats, chatsRead, loadingChats } = useChatStore('chats', 'chatsRead', 'loadingChats')
  const chats = useNativeAgentChats(imChats)
  const markRead = useMarkChatsRead()
  useCommandProvider({
    scopeId: 'app',
    surface: 'shell',
    getCommands: () => [{ id: 'chat.markAllRead', enabled: !loadingChats, execute: () => markRead() }],
  })
  useEffect(() => {
    const take = () => {
      const action = takeShellChatAction((value): value is Extract<ShellChatAction, { kind: 'mark-read' }> => typeof value === 'object' && value.kind === 'mark-read')
      if (action) markRead(action.chatId)
    }
    take()
    return subscribeShellChatActions(take)
  }, [markRead])
  useEffect(() => {
    publishSidebarChatSignals(sidebarChatSignals(chats, chatsRead))
  }, [chats, chatsRead])
  const slots = readShellSlots()
  const targets = useSyncExternalStore(
    (listener) => slots?.subscribeSlots(listener) ?? (() => undefined),
    () => slots?.getSlots() ?? EMPTY,
  )
  const rows = [...targets].map(([key, element]) => {
    if (key === CHAT_LIST_SLOT_KEY) return createPortal(
      <ChatListPanel placement="sidebar" selectionHead={targets.get(CHAT_SELECTION_HEAD)} selectionFoot={targets.get(CHAT_SELECTION_FOOT)} />, element, key)
    // #2548 内层侧栏「话题」那一格:聊天列表嵌在群下面的那几行,挂到内层侧栏里。
    if (key.startsWith(INNER_SIDEBAR_TOPICS_SLOT_PREFIX)) return createPortal(<InnerSidebarTopics chatId={innerSidebarTopicsSlotChat(key)} windowId={innerSidebarTopicsSlotWindow(key)} />, element, key)
    return null
  })
  return <>{rows}{slots?.identityDetails && <IdentityPortals slots={slots.identityDetails} />}</>
}

const RowDetail = memo(IdentityDetail)

/** Scrolling a virtual list updates these portals alone. Stable rows keep their existing directory subscriptions. */
function IdentityPortals({ slots }: { slots: SlotRegistry }) {
  const targets = useSyncExternalStore(slots.subscribeSlots, slots.getSlots)
  return [...targets].map(([key, element]) => {
    const placement = element.dataset.identityDetail as IdentityDetailProps['placement']
    return createPortal(<RowDetail placement={placement} id={element.dataset.identity} name={slots.getSlotLabel?.(key)} agent />, element, key)
  })
}
