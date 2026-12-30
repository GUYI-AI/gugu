import { rankPickMatches } from '@/lib/pick/rankMatches'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { GrowingList, scrollingAncestor, type GrowingListWindow } from '@gugu/session-ui/react/growing-list'
import { useTranslation } from 'react-i18next'
import type { ChatItem, NotificationLevel, TopicSummary } from '@gugu/core/shared/types/chat'
import { chatAttention, chatHasUnread } from '@gugu/core/shared/ui/chatModels'
import { TopicHash } from './TopicHash'
import { Archive, Pin, PinOff } from '@/lib/icons'
import { cn } from '@/session/renderer/utils/utils'
import {
  SidebarMenuAction, SidebarMenuRow, sidebarRowActionsSlotClass, sidebarRowContentInsetX,
  sidebarRowHoverActionsClass, sidebarRowRestActionsClass,
} from '@/session/renderer/features/sidebar/sidebar-primitives'
import { SidebarRowQuickAction } from '@/session/renderer/features/sidebar/sidebar-row-quick-action'
import { SidebarSessionTitle } from '@/session/renderer/features/sidebar/sidebar-session-title'
import { clearDraggedScreenContent, startChatDrag } from '@/session/renderer/lib/drag-screen-content'
import { useChatStore, useChatStoreSelect, useStoreValueBy } from '../../store/chatContext'
import { useRowContextMenu } from '../../hooks/useRowContextMenu'
import { useTopicsOfChat } from '../../hooks/useTopics'
import { useStableHandler } from '../../hooks/useStableHandler'
import { publishInnerSidebarTopicsView, useInnerSidebarTopicsAll } from '../../lib/innerSidebarBridge'
import { readSessionpageViewRequestBridge } from '../../lib/sessionpageViewRequestBridge'
import { useSidebarChatView } from '../../lib/sidebarChatsBridge'
import { blockKey } from '../../lib/sidebarJoinedGroups'
import { SearchField } from '../ui/SearchField'
import { ChatRowContextMenu } from './ChatRowContextMenu'
import { TopicAttention } from './GroupTopicsRows'
import { PinnedMark } from '../ui/PinnedMark'
import { MicroLabel } from '@/session/renderer/lib/ui/label'
import { topicsOfChat } from './innerSidebarTopicsModel'
import { useCloseTopic } from './useCloseTopic'
import { useGroupChatSettings } from './useGroupChatSettings'
import { useToast } from '../toastContext'
import { messageForUser } from '../../lib/userFacingError'
import { RowHoverCardController } from '../ui/rowHoverCardController'
import { useChatPreviewHover } from '../chatPreviewHover'

/**
 * The topic column's hover card: the topic's last messages beside its row, while Ctrl/Cmd is held (a plain hover
 * over the topic list should not pull at the reader, owner 11-30). */
const topicColumnPreviewCard = new RowHoverCardController('topic-column', undefined, { modifier: true })

/**
 * #2548 内层侧栏「话题」那一格里的行(会话页留格子,ChatListSlotHost 画进来)。
 * 行尾静止时显示未读，悬停时显示与智能体行共用的快捷按钮。右键和打开沿用聊天列表话题子行的行为。
 * 露哪几条、什么次序见 innerSidebarTopicsModel;分区头的搜索图标在会话页那一侧。
 * 点搜索图标 = 这一格原地摊开(yangchichi 11-24 msg:a5090525):顶上一个搜索框筛名字,下面是全部话题;主区照旧是当前会话。
 * 全部 = 我加入的那些，再接上这个群其余所有进行中的话题(与手机话题面板同一份 useTopicsOfChat,不另筛):同群成员点进去只读，不算加入(#1792)。
 */
export function InnerSidebarTopics({ chatId, windowId }: { chatId: string; windowId?: string }) {
  const all = useInnerSidebarTopicsAll() === chatId
  // 搜索词只活在摊开的这一段里:‹ 返回 再打开 = 空框。
  return all ? <AllTopics chatId={chatId} windowId={windowId} /> : <TopicRows chatId={chatId} windowId={windowId} all={false} query="" />
}

function AllTopics({ chatId, windowId }: { chatId: string; windowId?: string }) {
  const { t } = useTranslation('messaging')
  const [query, setQuery] = useState('')
  const others = useTopicsOfChat(chatId).topics ?? []
  return (
    <>
      <div className="pb-1">
        <SearchField
          variant="nav"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={t('history.searchTopics')}
          clearLabel={t('history.searchTopics')}
          onClear={() => setQuery('')}
          autoFocus
        />
      </div>
      <TopicRows chatId={chatId} windowId={windowId} all query={query} others={others} />
    </>
  )
}

function selectTopicRows(topics: readonly ChatItem[], others: readonly TopicSummary[], query: string, focusedChatId: string | null) {
  const needle = query.trim()
  const rows = needle ? rankPickMatches(topics, needle, topic => [topic.name]) : topics
  const joined = new Set(topics.map(topic => topic.id))
  const unjoined = rankPickMatches(others.filter(topic => !joined.has(topic.chat_id)), needle, topic => [topic.name])
  const calling = topics.reduce((sum, topic) => sum + chatAttention(topic).callsYou, 0)
  const active = topics.some(topic => topic.id === focusedChatId) ? focusedChatId : null
  return { needle, rows, unjoined, calling, active }
}

/** The # in the agents' face cell and the agents' own title: both lists of the column share one name column, and a long name
 * runs to its end under the pointer. */
function TopicRowName({ name }: { name: string }) {
  return <>
    <TopicHash />
    <SidebarSessionTitle title={name} className="text-left text-foreground" />
  </>
}

// One topic row (SidebarMenuRow, h-8) before the window measures it.
const topicRowEstimate = () => 32

/**
 * @@@topic-rows-window - the rows mount only around the visible part of their scroller (@@@growing-list): the topic
 * viewport for level one, the column's own scroller when All spreads them out. Opening a group with 1000 topics mounts
 * as many rows as opening one with 5. Navigation may reveal an offscreen topic (by index: its row may not be mounted);
 * list updates and manual scrolling leave the viewport alone.
 */
function useTopicRowsWindow(active: string | null, activeIndex: number, all: boolean) {
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const lineWindow = useRef<GrowingListWindow | null>(null)
  useLayoutEffect(() => {
    if (!list) return
    const found = scrollingAncestor(list)
    if (!found) throw new Error('inner sidebar topic rows are not inside a scroller')
    setScroller(found)
  }, [list, all])
  const activeIndexNow = useRef(activeIndex)
  activeIndexNow.current = activeIndex
  useLayoutEffect(() => {
    if (!active || all || !scroller) return
    lineWindow.current?.scrollToIndex(activeIndexNow.current, { align: 'auto' })
  }, [active, all, scroller])
  const windowRef = useCallback((window: GrowingListWindow) => { lineWindow.current = window }, [])
  return { setList, scroller, windowRef }
}

function useWindowChatId(windowId: string | undefined): string | null {
  return useSyncExternalStore(useCallback((listener: () => void) => {
    if (!windowId) return () => {}
    const bridge = readSessionpageViewRequestBridge()
    if (!bridge?.subscribeWindowContent) throw new Error('sessionpage view request bridge cannot subscribe to a window')
    return bridge.subscribeWindowContent(windowId, listener)
  }, [windowId]), () => {
    if (!windowId) return null
    const bridge = readSessionpageViewRequestBridge()
    if (!bridge?.windowChatId) throw new Error('sessionpage view request bridge cannot read a window')
    return bridge.windowChatId(windowId)
  })
}

function TopicRows({ chatId, windowId, all, query, others = [] }: { chatId: string; windowId?: string; all: boolean; query: string; others?: readonly TopicSummary[] }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const closeTopic = useCloseTopic()
  const { pinChat, hideConversation, setChatNotificationLevel } = useChatStore('pinChat', 'hideConversation', 'setChatNotificationLevel')
  // Only this chat's topics: a message elsewhere must not redraw these rows.
  const topics = useStoreValueBy(
    (store) => topicsOfChat(store.chats, chatId),
    (store) => [chatId, store.chats.filter((chat) => chat.source_chat_id === chatId)],
  )
  const { focusedChatId: screenChatId, split = [] } = useSidebarChatView()
  const windowChatId = useWindowChatId(windowId)
  const focusedChatId = windowId ? windowChatId : screenChatId
  const { needle, rows, unjoined, calling, active } = selectTopicRows(topics, others, query, focusedChatId)
  // Only a shown row can be scrolled to: an active topic a search hides is left where it is.
  const activeIndex = active ? rows.findIndex(topic => topic.id === active) : -1
  const { setList, scroller, windowRef } = useTopicRowsWindow(activeIndex >= 0 ? active : null, activeIndex, all)
  const sourceRole = useChatStoreSelect((store) => store.chats.find((chat) => chat.id === chatId)?.my_role ?? 'unknown')
  const { settings, error } = useGroupChatSettings(rows.length ? chatId : null, sourceRole)
  // For group/project topics the server derives can_archive_topic from the source group's management authority.
  const canClose = !error && settings?.can_manage === true && (sourceRole === 'unknown' || settings.my_role === sourceRole)
  useEffect(
    () => publishInnerSidebarTopicsView({ chatId, total: topics.length, calling }),
    [chatId, topics.length, calling],
  )

  // 与聊天列表侧栏那一份点话题同一条路:话题和群一样是一条主会话,请会话页摆出它自己那一块(#62)。
  const prepareUnread = useChatStoreSelect(store => store.conversations.prepareUnread)
  const open = useStableHandler((topic: Pick<ChatItem, 'id'>, beside: boolean) => {
    const sessionPage = readSessionpageViewRequestBridge()
    if (!sessionPage) throw new Error('sessionpage view request bridge is not installed')
    // Only the selected topic starts a read. The mounting conversation consumes the same answer as a group row.
    prepareUnread?.(topic.id)?.()
    if (windowId) {
      if (!sessionPage.openChatWithinWindow) throw new Error('sessionpage view request bridge cannot open a topic inside a window')
      sessionPage.openChatWithinWindow(windowId, topic.id)
      return
    }
    sessionPage.openChat(topic.id, beside)
  })
  // A double-click and the row menu open the same topic window; single-click keeps its normal destination.
  const openInWindow = useStableHandler((topic: Pick<ChatItem, 'id'>) => {
    const sessionPage = readSessionpageViewRequestBridge()
    if (!sessionPage?.openChatInWindow) throw new Error('sessionpage view request bridge cannot open a conversation in a window')
    sessionPage.openChatInWindow(topic.id, ...(windowId ? [windowId] : []))
  })
  const pin = useStableHandler((topic: ChatItem) => {
    void pinChat(topic.id, !topic.is_pinned).catch((error: unknown) => {
      toast(t('chatArea.management.pinFailed', { reason: messageForUser(error) }), 'error')
    })
  })
  const close = useStableHandler((topic: ChatItem) => closeTopic(topic.id, topic.name ?? ''))
  const setLevel = useStableHandler((topicId: string, notificationLevel: NotificationLevel) => setChatNotificationLevel(topicId, notificationLevel))
  const remove = useStableHandler((topicId: string) => hideConversation(topicId))
  const leaveSplit = useStableHandler((topicId: string) => {
    const sessionPage = readSessionpageViewRequestBridge()
    if (!sessionPage?.leaveSplit) throw new Error('sessionpage view request bridge cannot leave a split')
    sessionPage.leaveSplit(blockKey.chat(topicId))
  })

  // My topics first, then the group's others under their own title, as the agents below them have "From other groups".
  const heading = unjoined.length ? 1 : 0
  const renderLine = useCallback((index: number) => {
    const topic = rows[index]
    if (topic) return <InnerTopicRow topic={topic} active={topic.id === focusedChatId} onOpen={open} onOpenInWindow={openInWindow} onPin={pin} onClose={canClose ? close : undefined} onSetLevel={setLevel} onRemove={remove} onLeaveSplit={!windowId && split.includes(blockKey.chat(topic.id)) ? leaveSplit : undefined} />
    if (heading && index === rows.length) return <div role="presentation" data-other-topics=""><MicroLabel className="text-foreground-muted">{t('history.otherTopics')}</MicroLabel></div>
    const other = unjoined[index - rows.length - heading]!
    return (
      <SidebarMenuRow role="listitem" data-topic-line="" className="gap-1 pr-1" onClick={(event) => open({ id: other.chat_id }, event.metaKey || event.ctrlKey)} onDoubleClick={() => openInWindow({ id: other.chat_id })}>
        <SidebarMenuAction data-topic-row={other.chat_id} data-pane-opener="" aria-label={other.name} className={sidebarRowContentInsetX}>
          <TopicRowName name={other.name} />
        </SidebarMenuAction>
      </SidebarMenuRow>
    )
  }, [rows, unjoined, heading, t, focusedChatId, open, openInWindow, pin, canClose, close, setLevel, remove, windowId, split, leaveSplit])
  const keyOf = useCallback((index: number) => rows[index]?.id ?? (heading && index === rows.length ? 'other-topics' : unjoined[index - rows.length - heading]!.chat_id), [rows, unjoined, heading])

  if (needle && rows.length === 0 && unjoined.length === 0) {
    return <p className="py-1 ps-[34px] pe-2 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('history.empty.searchTopics')}</p>
  }
  return (
    <div ref={setList} role="list" aria-label={t('history.tabs.topics')} data-inner-sidebar-topics={chatId}>
      {/* Another search is another list: its window starts over at the visible lines instead of moving every grown one. */}
      <GrowingList key={needle} scroller={scroller} windowRef={windowRef} count={rows.length + heading + unjoined.length} getKey={keyOf} estimateSize={topicRowEstimate} renderLine={renderLine} />
    </div>
  )
}

const InnerTopicRow = memo(function InnerTopicRow({ topic, active, onOpen, onOpenInWindow, onPin, onClose, onSetLevel, onRemove, onLeaveSplit }: {
  topic: ChatItem
  active: boolean
  onOpen: (topic: ChatItem, beside: boolean) => void
  onOpenInWindow: (topic: ChatItem) => void
  onPin: (topic: ChatItem) => void
  onClose?: (topic: ChatItem) => void
  onRemove: (topicId: string) => void
  onSetLevel: (topicId: string, level: NotificationLevel) => void
  /** Only while the topic is a block of the split screen. */
  onLeaveSplit?: (topicId: string) => void
}) {
  const { t } = useTranslation('messaging')
  const menu = useRowContextMenu()
  const preview = useChatPreviewHover(topicColumnPreviewCard, topic)
  const calls = chatAttention(topic).callsYou
  const unread = <TopicAttention calls={calls} unread={chatHasUnread(topic)} marked={topic.marked_unread} latest={topic.latest_call} />
  // 拖进聊天区 = 开成一块(startChatDrag);行里那枚按钮因此放开原生拖拽。
  return (
    <>
      <SidebarMenuRow
        role="listitem"
        data-topic-line=""
        isActive={active || Boolean(onLeaveSplit)}
        className="group/row gap-1 pr-1"
        draggable
        onDragStart={(event) => startChatDrag(event, topic, topic.name)}
        onDragEnd={clearDraggedScreenContent}
        onClick={(event) => onOpen(topic, event.metaKey || event.ctrlKey)}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest('[data-row-hover-actions]')) return
          onOpenInWindow(topic)
        }}
        {...preview.hover}
        onContextMenu={(event) => { preview.dismiss(); menu.onContextMenu(event) }}
      >
        <SidebarMenuAction allowNativeDrag data-topic-row={topic.id} data-pane-opener="" aria-current={active ? 'page' : undefined} aria-label={topic.name ?? ''}
          className={sidebarRowContentInsetX}>
          <TopicRowName name={topic.name ?? ''} />
        </SidebarMenuAction>
        <span className={sidebarRowActionsSlotClass} data-row-hover-actions>
          <span className={sidebarRowHoverActionsClass}>
            <SidebarRowQuickAction action="pin" label={t(topic.is_pinned ? 'chatList.unpin' : 'chatList.pin')} onClick={() => onPin(topic)}>
              {topic.is_pinned ? <PinOff /> : <Pin />}
            </SidebarRowQuickAction>
            {onClose && <SidebarRowQuickAction action="archive" label={t('chatList.closeTopic')} onClick={() => onClose(topic)}>
              <Archive />
            </SidebarRowQuickAction>}
          </span>
          <span className={cn(sidebarRowRestActionsClass, 'gap-1')}>{unread}{topic.is_pinned ? <PinnedMark /> : null}</span>
        </span>
      </SidebarMenuRow>
      {preview.card}
      {menu.menuPos && (
        <ChatRowContextMenu
          x={menu.menuPos.x}
          y={menu.menuPos.y}
          chat={topic}
          onClose={menu.closeMenu}
          onPin={() => onPin(topic)}
          onSetNotificationLevel={(level) => onSetLevel(topic.id, level)}
          onHide={() => onRemove(topic.id)}
          onLeaveSplit={onLeaveSplit ? () => onLeaveSplit(topic.id) : undefined}
          onOpenInWindow={() => onOpenInWindow(topic)}
        />
      )}
    </>
  )
})
