import type { PersonalConversationHiding } from '../../../lib/hideListedConversation'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { memo, type KeyboardEventHandler } from 'react'
import { useTranslation } from 'react-i18next'
import { BellOff, ChevronDown, ChevronRight, MessageSquare, PanelLeft } from '@/lib/icons'
import { ListRow } from '../../ui/ListRow'
import { Chip } from '../../ui/Chip'
import { Button } from '../../ui/Button'
import { IconButton } from '../../ui/IconButton'
import { useChatStore } from '../../../store/chatContext'
import { ChatRowContextMenu } from '../ChatRowContextMenu'
import { warmRowAuthority } from '../useGroupChatSettings'
import { chatPreviewText } from '../../../lib/systemNoticeText'
import { formatCalendarDay } from '@/i18n/format'
import { Avatar } from '../../Avatar'
import { chatLineNews } from '@/lib/chatLineUnread'
import { AvatarUnread } from '../../AvatarUnread'
import { ONE_LIST_AVATAR_PX } from '../../../lib/sidebarOneList'
import type { SidebarJoin } from '../../../lib/sidebarJoinedGroups'
import { splitSunkTopics } from '../../chatListTopicNesting'
import { useLongPress } from '../../../hooks/useLongPress'
import { useRowContextMenu } from '../../../hooks/useRowContextMenu'
import { AgentHostStaleBadge } from '../../AgentHostStaleBadge'
import { chatActivityAt, chatDisplayName, isRoomChat } from '@gugu/core/shared/ui/chatModels'
import type { AgentDisplayStatus, ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { useUnavailableProjects } from '@/lib/projectRecovery'
import { ProjectRecoverySubtitle } from '../../projects/ProjectRecoverySubtitle'
import { chatIsAgent } from './chatListRowModel'

// @@@5856 「更早」分段头:一行低调的可点条,不做成折叠箭头家具。
const SUNK_SECTION_STYLE: React.CSSProperties = {
  width: '100%',
  justifyContent: 'flex-start',
  padding: '8px 16px 8px calc(40px + 13px + var(--row-gap))',
  border: 0,
  minHeight: 0,
  color: 'var(--muted-fg)',
  // #7333 标注档 12/18:Button 自带 leading-none,不写行高这一行就是 12/12。
  fontSize: 'var(--font-caption)',
  lineHeight: 'var(--lh-caption)',
}

// ── Chat row ───────────────────────────────────────────────────────────────────

/** 一列会话行共用的那一份动作:身份不随列表重渲染而换,行(memo)才认得出「我这一行没变」。 */
export interface ChatRowActions {
  /**
   * `beside`: a Ctrl/Cmd-click: opens beside what the screen view shows, as a sidebar or topic row's does (desktop sidebar only).
   * `clicks`: the click's count (event.detail): the second click of a double-click leaves the row to openInWindow.
   */
  activate: (chat: ChatItem, beside?: boolean, clicks?: number) => void
  /** 点话题子行:换成它这条主会话(selectChat),❌ 不走来源行的「重复点击收起」。 */
  openTopic: (topic: ChatItem) => void
  /**
   * The conversation opens in a window of its own — an agent of mine as its task's 在新窗口打开. Only in the desktop sidebar
   * (absent elsewhere): a group or 1:1 row's double-click, a topic row's menu item.
   */
  openInWindow?: (chat: ChatItem) => void
  toggleTopics: (chatId: string) => void
  pin: (chat: ChatItem) => void
  /** #2548 取消固定到左侧栏: the pinned session of an agent pinned to the one list. */
  unpinFromSidebar: (sessionId: string) => void
  setNotificationLevel: (chatId: string, level: NotificationLevel) => void
  remove: (chatId: string) => Promise<PersonalConversationHiding | undefined>
  focus: (chatId: string) => void
  keyDown: (event: Parameters<KeyboardEventHandler<HTMLDivElement>>[0], chat: ChatItem) => void
}

interface ChatRowProps {
  chat: ChatItem
  /** 这一行叫到你的数(chatLineCalls,话题并进来源行);其余新消息是头像右上的小灰点(chatLineNews)。 */
  unreadCount: number
  /** #2548 the desktop one list's layout: the bigger avatar, no time. */
  oneList?: boolean
  agentStatus?: AgentDisplayStatus
  isActive: boolean
  topicsExpanded?: boolean
  draft?: string
  // @@@1787 移动触控放大(对齐 ContactsPanel.ContactRow 的 mobile 规格)
  mobile?: boolean
  tabIndex: number
  actions: ChatRowActions
  /** 侧栏那一份:这一行是拼在一屏的某一组的框的哪一段(只有一行、或没有话题子行时框画在这一行上)。 */
  joinPos?: SidebarJoin['pos']
  joinOnScreen?: boolean
  /** #2548 this agent is pinned to the one list (固定到左侧栏): where it lives, said before its preview. */
  pinnedHome?: string
  /** …and the pinned session, which its menu unpins. */
  pinnedSessionId?: string
}

// @@@5856 会话列表里的话题子行。
//
// 它要读起来是「来源那条线底下的一条支线」,❌ 不是一条平级会话 —— 所以与 ChatRow 的差别是刻意的:
//   · 没有头像。头像是**身份**的东西(人、agent、群的成员组合),话题不是一个身份;
//     给它一个头像,它在列表里立刻长得和群一模一样,这正是 owner 指出的那个问题。
//   · 只有一行:名字 + 有未读时贴右的那个数字。时间和预览都留给来源那条线的行去说 ——
//     一条支线不该和它的来源在同一屏上比谁的信息多。
//   · 左边一条竖轨(.gg-topic-subrows)把同一条线下的话题圈成一组。
const TOPIC_SUBROW_STYLE: React.CSSProperties = { paddingLeft: 40, paddingTop: 4, paddingBottom: 4 }
const TOPIC_SUBROW_ICON_STYLE: React.CSSProperties = { color: 'var(--text-tertiary)' }
const TOPIC_SUBROW_NAME_STYLE: React.CSSProperties = { fontSize: 'var(--font-body)', color: 'var(--text-secondary)' }

// 与 ChatRow 同一做法(@@@chat-row-memo):一条消息只重画它那一行,子行也一样。
export const TopicSubRow = memo(function TopicSubRow({ topic, mobile, isActive, tabIndex, actions }: {
  topic: ChatItem
  mobile: boolean
  isActive: boolean
  tabIndex: number
  actions: ChatRowActions
}) {
  // @@@5856 子行与普通会话行共用同一份右键菜单(置顶 / 免打扰 / 删除)。
  // 缺了它话题就成了「删不掉、置顶不了、免打扰不了」的一等会话 —— 而 isSunkTopic 读的
  // is_pinned / is_marked_unread 也会变成没人写得进的死字段(找茬第十轮实测)。
  const menu = useRowContextMenu()
  const longPress = useLongPress(at => { if (mobile) menu.openMenu(at) })
  return (
    <>
    <ListRow
      data-chat-id={topic.id}
      data-chat-row={topic.id}
      data-topic-subrow={topic.id}
      selected={isActive}
      emphasis={topic.unread_count > 0}
      role="option"
      aria-selected={isActive}
      tabIndex={tabIndex}
      onClick={() => actions.openTopic(topic)}
      onFocus={() => actions.focus(topic.id)}
      onKeyDown={(event) => actions.keyDown(event, topic)}
      onContextMenu={menu.onContextMenu} onPointerEnter={() => warmRowAuthority(topic.id)}
      {...(mobile ? longPress : {})}
      style={TOPIC_SUBROW_STYLE}
      leading={<MessageSquare size={13} style={TOPIC_SUBROW_ICON_STYLE} />}
      title={<span style={TOPIC_SUBROW_NAME_STYLE}>{topic.name}</span>}
      meta={topic.unread_count > 0 ? <Chip tone="danger" shape="count">{topic.unread_count > 99 ? '99+' : topic.unread_count}</Chip> : undefined}
    />
    {menu.menuPos && (
      <ChatRowContextMenu
        x={menu.menuPos.x}
        y={menu.menuPos.y}
        chat={topic}
        onClose={menu.closeMenu}
        onOpenInWindow={actions.openInWindow ? () => actions.openInWindow!(topic) : undefined}
        onPin={() => actions.pin(topic)}
        onSetNotificationLevel={(level) => actions.setNotificationLevel(topic.id, level)}
        onHide={() => actions.remove(topic.id)}
      />
    )}
    </>
  )
})

/** The same topic branch and More disclosure under every source conversation. */
export function TopicSubRows({ topics, isSunk, expanded, onExpand, children }: {
  topics: readonly ChatItem[]
  isSunk: (topic: ChatItem) => boolean
  expanded: boolean
  onExpand: () => void
  children: (topic: ChatItem) => React.ReactNode
}) {
  const { t } = useTranslation('messaging')
  const { live, sunk } = splitSunkTopics(topics, isSunk, undefined, expanded)
  return (
    <div className="gg-topic-subrows">
      {live.map(children)}
      {sunk.length > 0 && <Button variant="ghost" size="sm" data-testid="topic-sunk-section" data-source-chat-id={topics[0]?.source_chat_id} aria-expanded={false} onClick={onExpand} style={SUNK_SECTION_STYLE}>
        {t('chatList.moreTopics', { count: sunk.length })}
      </Button>}
    </div>
  )
}

// @@@chat-row-memo - 一条消息只重画它那一行:props 只有这一行自己的数据(store 里没变的会话行是同一个对象,
// 见 applyFetchedChatList 的结构共享) + 一份稳定的动作。❌ 每次渲染新建的闭包 / 对象 props —— 那会让一次更新重画整列。
export const ChatRow = memo(function ChatRow({ chat, unreadCount, oneList = false, agentStatus, isActive, topicsExpanded, draft, mobile = false, tabIndex, actions, joinPos, joinOnScreen, pinnedHome, pinnedSessionId }: ChatRowProps) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const menu = useRowContextMenu()
  const longPress = useLongPress(at => { if (mobile) menu.openMenu(at) })
  const peerIdentity = identitiesById[chat.peer_user_id ?? '']
  const isAgentChat = chatIsAgent(chat, peerIdentity)
  // @@@5856 这四处判的都是「这是不是一个**场所**」(有自己的名字/头像/成员),不是「是不是群」。
  // 写 kind === 'group' 的后果:话题落进私聊分支 → peer_user_id 为 null → resolveOrLoud 在正式包
  // 返回空串 ⇒ 会话列表里话题是**一行没有名字的空行**,还每渲染一次刷一条 console.error。
  const isRoom = isRoomChat(chat.kind)
  const peerName = isRoom ? '' : resolveOrLoud(peerIdentity?.display_name, `chat-list peer ${chat.peer_user_id ?? 'missing'} for chat ${chat.id}`)
  const displayName = chatDisplayName(chat, peerName)
  const shownName = useShownAgentName({ name: displayName, createdAt: isAgentChat ? peerIdentity?.created_at ?? undefined : undefined })
  const preview = chatPreviewText(chat)
  const newsDot = chatLineNews(chat, unreadCount)
  const unavailable = useUnavailableProjects(!mobile)?.find(project => project.chatId === chat.id)

  return (
    <>
      <ListRow
        data-chat-id={chat.id}
        data-chat-row={chat.id}
        data-unavailable-project={unavailable?.id}
        data-join={joinPos}
        data-join-on={joinOnScreen || undefined}
        data-unread-stream-id={chat.unread_locator?.stream_id ?? undefined}
        data-unread-message-id={chat.unread_locator?.message_id ?? undefined}
        selected={isActive}
        pinned={chat.is_pinned}
        emphasis={unreadCount > 0 || newsDot}
        mobile={mobile}
        role="option"
        aria-selected={isActive}
        aria-expanded={topicsExpanded}
        tabIndex={tabIndex}
        onClick={(event) => actions.activate(chat, event.metaKey || event.ctrlKey, event.detail)}
        onDoubleClick={actions.openInWindow ? () => actions.openInWindow!(chat) : undefined}
        onFocus={() => actions.focus(chat.id)}
        onKeyDown={(event) => { if (event.target === event.currentTarget) actions.keyDown(event, chat) }}
        onContextMenu={menu.onContextMenu} onPointerEnter={chat.kind === 'group' ? () => warmRowAuthority(chat.id) : undefined}
        {...(mobile ? longPress : {})}
        leading={
          // Avatar — agent status lives in the corner badge (AvatarStatusBadge); the old
          // top-right dot was consolidated into it (#793 follow-up).
          <AvatarUnread calls={unreadCount} news={newsDot}><Avatar
            name={shownName}
            avatarUrl={isRoom ? chat.avatar : peerIdentity?.avatar}
            seed={isRoom ? chat.id : chat.peer_user_id ?? undefined}
            size={mobile ? 48 : oneList ? ONE_LIST_AVATAR_PX : 'sm'}
            isAgent={isAgentChat}
            agentStatus={agentStatus}
            variant={isRoom ? 'group' : 'default'}
          /></AvatarUnread>
        }
        title={
          <>
            {isAgentChat && chat.peer_user_id && <AgentHostStaleBadge agentUserId={chat.peer_user_id} size={13} />}
            {shownName}
          </>
        }
        accessory={
          <>
            {topicsExpanded !== undefined && (
              <span className="relative size-3.5 shrink-0">
                <IconButton size="sm" className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
                  aria-label={t(topicsExpanded ? 'common.collapse' : 'common.expand')} aria-expanded={topicsExpanded}
                  onClick={(event) => { event.stopPropagation(); actions.toggleTopics(chat.id) }}
                  onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() }}
                >
                  {topicsExpanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                </IconButton>
              </span>
            )}
          </>
        }
        // 界面减法 #66: the one list shows no time; a row pinned to it keeps the menu item's sidebar glyph.
        meta={pinnedSessionId !== undefined ? <PanelLeft size={13} strokeWidth={1.8} aria-hidden="true" /> : oneList ? undefined : formatCalendarDay(chatActivityAt(chat))}
        subtitle={
          unavailable ? <ProjectRecoverySubtitle project={unavailable} /> : draft ? (
            <>
              {pinnedHome !== undefined && `${pinnedHome} · `}
              <span style={{ color: 'var(--color-draft)' }}>{t('chatList.draft')}</span>
              {' '}{draft}
            </>
          ) : pinnedHome !== undefined ? [pinnedHome, preview].filter(Boolean).join(' · ') : preview
        }
        // owner 10-28:agent 行不再标它在哪台机器上(「本机」/ 设备名);机器只在悬停卡与对话标题栏里说。未读在头像右上(AvatarUnread)。
        trailing={chat.is_muted ? (
          <span className="gg-chat-row-muted" aria-label={t('chatList.muted')} title={t('chatList.muted')} style={{ color: 'var(--text-tertiary)' }}>
            <BellOff size={13} strokeWidth={1.8} aria-hidden="true" />
          </span>
        ) : undefined}
      />

      {/* Context menu — portalled to body */}
      {menu.menuPos && (
        <ChatRowContextMenu
          x={menu.menuPos.x}
          y={menu.menuPos.y}
          chat={chat}
          onClose={menu.closeMenu}
          onPin={() => actions.pin(chat)}
          onUnpinFromSidebar={pinnedSessionId === undefined ? undefined : () => actions.unpinFromSidebar(pinnedSessionId)}
          onSetNotificationLevel={(level) => actions.setNotificationLevel(chat.id, level)}
          onHide={() => actions.remove(chat.id)}
        />
      )}
    </>
  )
})
