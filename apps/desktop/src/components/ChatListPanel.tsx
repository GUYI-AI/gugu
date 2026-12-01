import { isImeComposing } from '@/lib/ime'
import { useNativeAgentChats } from '@/hooks/useNativeAgentChats'
import { createChatMembershipProjection } from '@/lib/chatRowDerivations'
import { memoizeByReference } from '@/lib/memoizeByReference'
import { memo, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, type KeyboardEventHandler, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useStableHandler } from '@/hooks/useStableHandler'
import { useTranslation } from 'react-i18next'
import { MessageCircle, Plus, SquarePen, UserRound, Users, X, Zap } from '@/lib/icons'
import { Sheet } from './ui/Sheet'
import { useGrowingList, useOffsetInScroller } from '@gugu/session-ui/react/growing-list'
import { DropdownMenu, MenuItem } from './ui/Menu'
import { PaneEmptyState } from './ui/PaneEmptyState'
import { ContactsSectionState } from './contacts/ContactsSectionState'
import { SearchField } from './ui/SearchField'
import { Pane, PaneHeader } from './ui/Pane'
import { IconButton } from './ui/IconButton'
import { useChatStore } from '../store/chatContext'
import { chatPreviewText } from '../lib/systemNoticeText'
import { CreateGroupChatForm, MEMBER_PICKER_SHEET } from './CreateGroupChatModal'
import { AddFriendSearch } from './AddFriendSearch'
import { chatLineCalls, chatLineIsUnread } from '@/lib/chatLineUnread'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import { readSessionpageViewRequestBridge } from '../lib/sessionpageViewRequestBridge'
import { showChatOnPhone } from '@/session/renderer/app/screen-layout-actions'
import { isOwnedAgentPeer, openOwnedAgentEntry, useOwnedAgentEntries } from '../lib/ownedAgentConversation'
import { useHeldOrder, usePointerHold } from '../lib/heldOrder'
import { isOneListProjectLine, oneListAgentRows, oneListShows, placeProjectLines, sidebarPinnedRows, useAgentHomes, useOneListProjectLines, type OneListProjectLine } from '../lib/sidebarOneList'
import { usePublishOneListAgentRows } from '../lib/innerSidebarBridge'
import { mobileListDiagnostics } from '@/mobile/mobileListDiagnostics'
import { readShellSlots } from '../lib/shellSlots'
import { installOneListNeighbour, oneListProjectSlotKey, readOneListEnds, type OneListEndRow, subscribeShellChatActions, takeShellChatAction, readSidebarNotificationsOpen, useSidebarChatView, useSidebarNotificationsOpen, useSidebarPinnedAgents, type ShellChatDialog } from '../lib/sidebarChatsBridge'
import { NotificationSlot } from './needsYou/NotificationSlot'
import { RETAINED_SURFACE_HIDDEN_STYLE } from '../lib/retainedSurface'
import { blockKey, joinRows, type JoinedGroup, type SidebarJoin } from '../lib/sidebarJoinedGroups'
import { groupTopicsBySource, isTopLevelChatRow, splitSunkTopics } from './chatListTopicNesting'
import { useAgentDisplayStatuses } from '../hooks/useAgentDisplayStatus'
import { useShellTabIs } from '../lib/shellTab'
import { useShownAgentStatus, type ShownAgentStatus } from './chat/useAgentsOnCloudComputer'
import { chatActivityAt, chatDisplayName, isChatListed, isSunkTopic, TOPIC_SINK_AFTER_DAYS } from '@gugu/core/shared/ui/chatModels'
import { platform } from '../platform'
import { visibleConversationRows } from '@gugu/core/shared/ui/chatModels'
import type { AgentDisplayStatus, ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { rendererLogger } from '../lib/log'
import { nextChatId } from './chat-list-keyboard-nav'
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider'
import { deepActiveElement } from '@renderer/features/sidebar/session-navigation-focus'
import { ChatRow, TopicSubRow, TopicSubRows, type ChatRowActions } from './chatList/ChatRow'
import { chatIsAgent } from './chatList/chatListRowModel'

export { TopicSubRow } from './chatList/ChatRow'

const chatListLog = rendererLogger('chat/list')

// 一行头像上的状态点只属于 agent 行:就是那张 agent 表里那个 agent 的态。群和话题的头像不画状态点 ——
// 头像右上角在群上只说未读(红数字 / 小灰点),群里在跑几个由右下角那枚数说(PhoneProjectChatAvatar)。
function rowAgentStatus(
  chat: ChatItem,
  identities: Readonly<Record<string, { type: 'human' | 'agent' }>>,
  statuses: Record<string, AgentDisplayStatus>,
  shown: ShownAgentStatus,
): AgentDisplayStatus | undefined {
  if (!chatIsAgent(chat, identities[chat.peer_user_id ?? ''])) return undefined
  return shown.status(chat.peer_user_id, statuses[chat.peer_user_id ?? ''] ?? 'pending')
}

interface ChatListPanelProps {
  mobile?: boolean
  /** 手机上列表被打开的会话 / 创建页整页盖住(隐藏不卸载)。 */
  hidden?: boolean
  onChatSelected?: (focusTarget?: 'composer' | 'sidebar') => void
  onScan?: () => void
  // #2549/#3195 对话页创建 Agent — all shells hand off to the shared Session Composer assembly.
  onOpenSessionCreate?: () => void
  /**
   * gugu-dev#181 `sidebar` = 画进会话页侧栏「对话」那一格(ChatListSlotHost):只有行。搜索框是侧栏那一个(一个框搜两边),
   * 点一行在会话页这屏打开对话块(⌘ 点并排),高亮的是正看着的那块对话;新建群聊、添加联系人由侧栏那两行入口叫开。
   */
  placement?: 'page' | 'sidebar'
  /** 手机「消息」置顶的第一行(咕咕,owner 10-26 #446):排在置顶会话之前,搜索时不出。 */
  lead?: ReactNode
  /** 第一行代表的那条对话(和咕咕的私聊):❌ 再按普通会话列一行。 */
  leadChatId?: string | null
  /** 手机页头左上角(自己的头像 →「我的」)。 */
  headerLeading?: ReactNode
  /** 手机右上加号菜单里的「新项目」。 */
}

const CHAT_LIST_PLUS_BUTTON_SELECTOR = AUTOMATION_TEST_IDS.chatListPlusButton
const COLOR_PLACEHOLDER = 'var(--muted-fg)'

// @@@ui-ruler — 迁移到 Pane/PaneHeader/ListRow 原语后仍需要的少量结构性 style,提到模块作用域
// 命名常量:既避免每次渲染重建对象,也让 JSX 里的 `style={{` 计数落回原语迁移前的水平。
const NAV_PANE_STYLE: React.CSSProperties = { width: '100%', minWidth: 0, flex: '1 1 auto' }
// 保留 macOS 交通灯让位逻辑(#1238):列头左内距在「基础内距」与「交通灯安全区」间取大值。
const NAV_HEADER_STYLE: React.CSSProperties = { paddingLeft: 'max(var(--pane-pad-x), var(--titlebar-list-header-inset))' }
const LIST_SCROLL_STYLE: React.CSSProperties = { flex: 1, overflowY: 'auto', padding: '4px 8px 16px' }
const MOBILE_LIST_SCROLL_STYLE: React.CSSProperties = { flex: 1, minHeight: 0, overflowY: 'auto', padding: 'var(--spacing-xs) var(--spacing-sm) var(--phone-nav-clearance)' }
// 侧栏那一份不自己滚:滚的是会话页侧栏那一个滚动容器(置顶 / 项目 / 对话共用)。左右与侧栏的行同一道留白。
/** The one list's gutter is its scroll box's (left-sidebar): 14 open, 8 on the rail (界面减法 #48 #53). */
const SIDEBAR_LIST_STYLE: React.CSSProperties = { padding: '0 0 8px' }
/** First guess for a sidebar conversation line before it is measured (one row without topics). */
const SIDEBAR_ENTRY_ESTIMATE = 58

/** A mounted sidebar line, placed by the line window. */
const lineStyle = (top: number): React.CSSProperties => ({ position: 'absolute', top, left: 0, width: '100%', transitionProperty: 'none' })
/** The chat a sidebar line stands for: a conversation's own, a project line's group chat (#2548). */
const chatIdOf = (chat: ChatItem) => chat.id
const lineChatId = (row: ChatItem | OneListProjectLine) => (isOneListProjectLine(row) ? row.projectChatId : row.id)

/**
 * #2548 where an account project with no conversation row yet stands in the one list: the task page draws the project's
 * row into this element (shell slot oneListProjectSlotKey), as it needs the task page's context. Nothing of the shell's
 * goes in it. Its line is measured once that row is in it (`onDrawn`): measured empty, the rows below would cover it
 * until the next measurement.
 */
const OneListProjectSlot = memo(function OneListProjectSlot({ chatId, joinPos, joinOnScreen, onDrawn }: {
  chatId: string
  /** The joined box's segment it draws, as a conversation row does (ChatRow). */
  joinPos?: SidebarJoin['pos']
  joinOnScreen?: boolean
  onDrawn: (slot: HTMLElement) => void
}) {
  const place = useCallback((element: HTMLDivElement) => {
    const slots = readShellSlots()
    if (!slots) throw new Error('shell slots are not installed: the one list cannot place a project row')
    const key = oneListProjectSlotKey(chatId)
    // The task page draws in its own commit, right after this one and before the frame is painted.
    const drawn = new MutationObserver(() => {
      if (!element.firstElementChild) return
      drawn.disconnect()
      onDrawn(element)
    })
    drawn.observe(element, { childList: true })
    slots.setSlot(key, element)
    return () => {
      drawn.disconnect()
      slots.setSlot(key, null)
    }
  }, [chatId, onDrawn])
  return <div ref={place} data-one-list-project={chatId} data-join={joinPos} data-join-on={joinOnScreen || undefined} />
})

/** The element whose scrolling moves this node: in the shell that is the sidebar's one scroller (@@@sidebar-single-scroller). */
function scrollingAncestor(node: HTMLElement): HTMLElement {
  for (let element = node.parentElement; element; element = element.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(element).overflowY)) return element
  }
  return document.documentElement
}
const NO_JOINED_GROUPS: readonly JoinedGroup[] = []

const LOADING_STATE_STYLE: React.CSSProperties = { padding: '24px', textAlign: 'center', color: COLOR_PLACEHOLDER, fontSize: 'var(--font-body)' }
const EMPTY_STATE_WRAP_STYLE: React.CSSProperties = { padding: '40px 16px', display: 'flex', justifyContent: 'center' }
const NO_RESULTS_STYLE: React.CSSProperties = { padding: '40px 16px', textAlign: 'center', color: 'var(--muted-fg)', fontSize: 'var(--font-body)' }
const PLUS_MENU_CONTENT_STYLE: React.CSSProperties = { minWidth: 160 }
const PLUS_MENU_ITEM_STYLE_DESKTOP: React.CSSProperties = { minHeight: 'var(--control-h-lg)', fontSize: 'var(--font-body)' }
const PLUS_MENU_ITEM_STYLE_TOUCH: React.CSSProperties = { minHeight: 'var(--control-h-touch)', fontSize: 'var(--font-title)' }
const ADD_FRIEND_BODY_STYLE: React.CSSProperties = { position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'hidden' }
const ADD_FRIEND_HEADER_STYLE: React.CSSProperties = { display: 'flex', alignItems: 'center', padding: '14px 16px 10px', borderBottom: '1px solid var(--border-color)' }
const ADD_FRIEND_TITLE_STYLE: React.CSSProperties = { flex: 1, fontSize: 'var(--font-title)', lineHeight: 'var(--lh-title)', fontWeight: 600, color: 'var(--text-primary)' } // #7333 弹层标题 16/24

// ── AddFriendModal ─────────────────────────────────────────────────────────────

// @@@add-friend-unify 弹窗只是一层壳：搜索加人的实现复用 AddFriendSearch，与通讯录「添加联系人」
// 路由同一条链路（同一搜索框 / 结果行 / 附言发送流）。此前这里自写了一套搜索 UI + 结果行，与
// NewFriendsPanel 的搜索态重复；unify 后统一走 AddFriendSearch，并因此获得附言 dialog（原弹窗是即发）。
function AddFriendContent({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('messaging')
  return (
      <div style={ADD_FRIEND_BODY_STYLE}>
        {/* Header */}
        <div style={ADD_FRIEND_HEADER_STYLE}>
          <span style={ADD_FRIEND_TITLE_STYLE}>{t('chatList.addContact')}</span>
          <IconButton aria-label={t('common.close')} size="sm" onClick={onClose}>
            <X />
          </IconButton>
        </div>

        <AddFriendSearch autoFocus onBack={onClose} />
      </div>
  )
}

// ── PlusMenu ───────────────────────────────────────────────────────────────────
// The shared social actions are always present. A task-host capability may contribute New task;
// targets without the task renderer omit the action instead of advertising a dead destination.

interface PlusMenuItemsProps {
  onSessionCreate?: () => void
  onGroupChat: () => void
  onAddFriend: () => void
  onScan?: () => void
  /** Phone More contains social/project actions; the separate pen owns Agent creation. */
  mobile?: boolean
}

function PlusMenuItems({ onSessionCreate, onGroupChat, onAddFriend, onScan, mobile = false }: PlusMenuItemsProps) {
  const { t } = useTranslation('messaging')
  const phoneItems = mobile ? [
    { testid: 'plus-menu-create-group', icon: <Users size={15} />, label: t('chatList.createGroupMobile'), onClick: onGroupChat },
    { testid: 'plus-menu-add-friend', icon: <UserRound size={15} />, label: t('chatList.addContact'), onClick: onAddFriend },
  ] : null
  // design line 592: 新建群聊 (contacts icon) + 添加联系人 (add-person icon)
  const items = [
    ...(phoneItems ?? [
    ...(onSessionCreate
      ? [{
          testid: AUTOMATION_TEST_IDS.mobileSessionCreateAction,
          icon: <Zap size={15} />,
          label: t('chatList.createTask'),
          onClick: onSessionCreate,
        }]
      : []),
    {
      testid: 'plus-menu-create-group',
      // design: contacts SVG from line 592 (#pm-newgroup)
      icon: (
        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24">
          <g fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="9" cy="6" r="4"/>
            <path strokeLinecap="round" d="M15 9a3 3 0 1 0 0-6"/>
            <ellipse cx="9" cy="17" rx="7" ry="4"/>
            <path strokeLinecap="round" d="M18 14c1.754.385 3 1.359 3 2.5c0 1.03-1.014 1.923-2.5 2.37"/>
          </g>
        </svg>
      ),
      label: t('chatList.createGroup'),
      onClick: onGroupChat,
    },
    {
      testid: 'plus-menu-add-friend',
      // design: add-person SVG from line 592 (#pm-addcontact)
      icon: (
        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24">
          <g fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="6" r="4"/>
            <circle cx="17" cy="18" r="4"/>
            <path strokeLinecap="round" strokeLinejoin="round" d="M17 16.667v2.666M15.667 18h2.666"/>
            <path d="M14 20.834c-.634.108-1.305.166-2 .166c-3.866 0-7-1.79-7-4s3.134-4 7-4c1.713 0 3.283.352 4.5.936"/>
          </g>
        </svg>
      ),
      label: t('chatList.addContact'),
      onClick: onAddFriend,
    },
    ]),
    // @@@scan-frame-icon (#537) — gated on barcodeScan capability; not in design dropdown but kept for native-scan devices
    ...(onScan && platform.capabilities.barcodeScan
      ? [{
          testid: 'plus-menu-scan',
          icon: (
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M2.5 6V4A1.5 1.5 0 0 1 4 2.5H6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M13.5 10v2A1.5 1.5 0 0 1 12 13.5H10" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ),
          label: t('chatList.scan'),
          onClick: onScan,
        }]
      : []),
  ]

  return (
    <>
      {items.map((item) => (
        <MenuItem
          key={item.label}
          data-testid={item.testid}
          onClick={item.onClick}
          icon={item.icon}
          style={mobile ? PLUS_MENU_ITEM_STYLE_TOUCH : PLUS_MENU_ITEM_STYLE_DESKTOP}
        >
          {item.label}
        </MenuItem>
      ))}
    </>
  )
}

// ── Panel ──────────────────────────────────────────────────────────────────────

export function ChatListPanel({
  mobile = false,
  hidden = false,
  onChatSelected,
  onScan,
  onOpenSessionCreate,
  placement = 'page',
  lead,
  leadChatId = null,
  headerLeading,
}: ChatListPanelProps) {
  const inSidebar = placement === 'sidebar'
  // The IM page's list (web / phone) is on screen when the shell shows 消息; the task page's sidebar copy never is.
  const chatsShown = useShellTabIs('chats')
  const tasksShown = useShellTabIs('tasks')
  const sidebarView = useSidebarChatView()
  const { t } = useTranslation('messaging')
  const { t: tMain } = useTranslation('main')
  const { chats: imChats, identitiesById, activeChatId, setActiveChatId, openUnreadChat, loadingChats, chatsLoadFailed, refreshChats, pinChat, hideConversation, setChatNotificationLevel, drafts } = useChatStore('chats', 'identitiesById', 'activeChatId', 'setActiveChatId', 'openUnreadChat', 'loadingChats', 'chatsLoadFailed', 'refreshChats', 'pinChat', 'hideConversation', 'setChatNotificationLevel', 'drafts')
  // The list read failed with nothing to show: that is a failure, not "no conversations" (same rule as the contacts sections).
  const listReadFailed = chatsLoadFailed && imChats.length === 0
  const chats = useNativeAgentChats(imChats)
  useOwnedAgentEntries()
  const membershipProjection = useMemo(createChatMembershipProjection, [])
  const membership = membershipProjection(chats, identitiesById)
  // #2548 the desktop sidebar is one list: the task page's left sidebar publishes that it is mounted (never on the phone).
  // Agents pinned to it (固定到左侧栏) are published by the task page, which knows the sessions and where they live.
  const sidebarPins = useSidebarPinnedAgents()
  const oneList = inSidebar && !mobile && sidebarView.oneList === true
  const agentHomes = useAgentHomes(oneList, chats, sidebarPins)
  // An account project whose project group is not in this list yet stands among the conversations at its time (#2548).
  const projectLines = useOneListProjectLines(oneList, chats)
  // @@@chat-list-agent-status (#437) - one batched presence subscription for the agents the list draws a status for:
  // the peers of the private chats. A group row draws none, so its agent members are not followed here.
  const agentStatuses = useAgentDisplayStatuses(membership.agentIds)
  const shownAgent = useShownAgentStatus() // #7199 宿主闲时收回着的自己的 agent:不画睡团 / 「不在线」
  const [showGroupModal, setShowGroupModal] = useState<boolean | string>(false)
  const [showAddFriendModal, setShowAddFriendModal] = useState(false)
  // gugu-dev#181 会话页的新建群聊、添加联系人(侧栏「对话」页那两行、⌘K 面板)开的是侧栏那一份的这两个弹窗:
  // 挂上时先取一次(请求可能在这份列表挂上之前就发了),之后每来一个取一个。
  useEffect(() => {
    if (!inSidebar) return
    const take = () => {
      const action = takeShellChatAction((asked): asked is ShellChatDialog => typeof asked === 'string')
      if (action === 'create-group') setShowGroupModal(true)
      if (action === 'add-contact') setShowAddFriendModal(true)
    }
    take()
    return subscribeShellChatActions(take)
  }, [inSidebar])
  const [showPlusMenu, setShowPlusMenu] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [focusedChatId, setFocusedChatId] = useState<string | null>(activeChatId)
  const [collapsedTopicSources, setCollapsedTopicSources] = useState<ReadonlySet<string>>(() => new Set())
  const [expandedTopicSources, setExpandedTopicSources] = useState<ReadonlySet<string>>(() => new Set())
  // @@@ui-ruler — ListRow(见 ui/ListRow.tsx)是纯函数组件,没有声明 `ref` prop,React 19 的
  // ref-as-prop 也够不到它(类型层会拒绝、运行时也不会转发到根 div)。键盘导航要拿真实 DOM 节点调
  // `.focus()`,原来靠一张 chatId→node 的 Map;既然要不到逐行 ref,改为在滚动容器内按
  // `data-chat-row` 现查——容器本就有这个 ref,行元素也已经带着这个 data 属性,不必新增状态。
  const listboxRef = useRef<HTMLDivElement>(null)
  const pointer = usePointerHold()
  const searchInputRef = useRef<HTMLInputElement>(null)

  // @@@2264 排序键 = canonical activity 投影(chatActivityAt:last_message_at ?? created_at)。
  // 无消息的新会话按创建时刻置顶后正常老化——替换掉 #1953 的 null→Infinity 哨兵(#2208 移除建号
  // 问候语后它把空会话永久钉顶,发送后的会话永远排不到它前面,即 #2264)。
  // 现在能走到这个排序键的「无消息会话」只剩群、以及被置顶/标未读/有草稿的单聊(见下面 isListed)。
  const timesOf = useMemo(() => memoizeByReference((chat: ChatItem) => {
    const activity = new Date(chatActivityAt(chat)).getTime()
    const threshold = activity + TOPIC_SINK_AFTER_DAYS * 24 * 60 * 60 * 1000
    return { activity, sinkAt: isSunkTopic(chat, threshold) ? threshold : Number.POSITIVE_INFINITY }
  }), [])
  const activityOf = (chat: ChatItem) => timesOf(chat, undefined).activity
  const byTime = (left: ChatItem, right: ChatItem) => activityOf(right) - activityOf(left)
  // 侧栏那一份不搜:搜索是 ⌘K 那一个面板(gugu-dev#181 ⑯);这里只有对话页自己那个搜索框。
  const listQuery = searchQuery
  // 高亮哪一行:侧栏那一份认会话页正看着的那块对话,对话页那一份认它自己打开的那条。
  const selectedChatId = inSidebar ? sidebarView.focusedChatId : activeChatId
  // A topic open as the main conversation lights its source row wherever the topic's own row is not drawn (稿子 #62:话题里仍高亮它的群).
  const selectedTopicSource = chats.find((chat) => chat.id === selectedChatId && chat.kind === 'topic')?.source_chat_id ?? null
  const matchesSearch = (chat: ChatItem) => {
    const query = listQuery.trim().toLocaleLowerCase()
    if (!query) return true
    // @@@5856 话题和群一样有自己的名字(搜索按名字走);私聊才回落到对端名。
    const name = chatDisplayName(chat, identitiesById[chat.peer_user_id ?? '']?.display_name)
    return `${name} ${chat.name} ${chatPreviewText(chat)}`.toLocaleLowerCase().includes(query)
  }
  const hasSearchQuery = listQuery.trim().length > 0
  // @@@empty-dm-not-listed — 没有过消息的单聊不占列表行(判据在 core,见 isChatListed)。搜索是一次明确的
  // 指名道姓,不受此约束:搜得到就打得开,不然会话页开出来的空私聊只剩通讯录一条路。
  // 手机消息列表一段对话一行，话题只从对话页签进入(#446)。
  const shownAsLead = lead ? leadChatId : null
  const listedByActivity = (chat: ChatItem) => hasSearchQuery || isChatListed(chat, { activeChatId: selectedChatId, hasDraft: Boolean(drafts[chat.id]?.trim()) })
  const visibleIds = new Set(visibleConversationRows(chats).map(chat => chat.id))
  const isListed = (chat: ChatItem) =>
    (hasSearchQuery || visibleIds.has(chat.id))
      && chat.id !== shownAsLead
      && (agentHomes ? oneListShows(chat, listedByActivity(chat), agentHomes, isOwnedAgentPeer)
        : (!mobile || chat.kind !== 'topic') && listedByActivity(chat))
  // @@@5856 沉降:长期无活动的话题落到底部的「更早」。它**只是列表位置**,不是话题的一种状态 ——
  // 话题没有开关(product spec)。任何人发一句,last_message_at 前移,这一条自己就浮回来了。
  // 搜索时不分段:搜索是一次指名道姓,沉下去的照样要搜得到。
  // 沉降判据要一个「当下」。它随每次渲染重取即可 —— ❌ 不 memo 到 chats 上(那是假依赖:
  // chats 没变而时间过去了,沉降照样该发生)。逐渲染取一次 Date.now 的成本可忽略。
  const nowMs = Date.now()
  const isSunk = (chat: ChatItem) => !hasSearchQuery && nowMs >= timesOf(chat, undefined).sinkAt && chat.id !== activeChatId
  // @@@5856 话题**不占一行平级的会话**(owner 2026-09-19:「怎么还有把一个 topic 当做群的形式表达」)。
  // 它挂在来源那条线底下,缩进 + 一条竖轨(见 tokens.css 的 .gg-topic-subrows)。
  // 搜索时例外:搜索是一次指名道姓,搜得到就得点得开 —— 那时它照常出现在结果里(按来源线归组)。
  const topicNesting = useMemo(() => {
    // 来源线此刻在不在列表里。不在(归档 / 已退出)⇒ 挂不上去,那条话题退回顶层,❌ 不许消失。
    const listedIds = new Set(chats.filter((chat) => isListed(chat)).map((chat) => chat.id))
    return groupTopicsBySource(
      chats,
      (chat) => isListed(chat) && matchesSearch(chat),
      byTime,
      (sourceChatId) => listedIds.has(sourceChatId),
    )
    // isListed / matchesSearch 都是每次渲染新建的闭包,进依赖数组等于不缓存;
    // 它们的输入(chats / 搜索词 / 草稿 / 当前会话)已经在下面列全了。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chats, listQuery, selectedChatId, drafts, shownAsLead, mobile, agentHomes, inSidebar])
  const isTopLevel = (c: ChatItem) => isTopLevelChatRow(c, topicNesting, isListed, matchesSearch)
  // #2548 one list: the pinned agents' DM rows sit at the very top, newest interaction first, above the pinned conversations.
  const sidebarPinned = agentHomes ? sidebarPinnedRows(chats.filter((chat) => chat.id !== shownAsLead), sidebarPins, hasSearchQuery ? matchesSearch : null) : []
  const pinOf = new Map(sidebarPinned.map(({ chat, pin }) => [chat.id, pin]))
  // B3: while the pointer is over the list a row does not move out from under it; the newest-first order returns on leaving.
  const pinnedChats = useHeldOrder(sidebarPinned.map(({ chat }) => chat).concat(chats.filter((c) => c.is_pinned && isTopLevel(c) && !pinOf.has(c.id)).sort(byTime)), chatIdOf, pointer.held)
  const normalChats = useHeldOrder(chats.filter((c) => !c.is_pinned && isTopLevel(c) && !pinOf.has(c.id)).sort(byTime), chatIdOf, pointer.held)
  // The Chats tab contains conversations; projectless tasks live in the Projects tab.
  const joinedGroups = inSidebar ? sidebarView.groups : NO_JOINED_GROUPS
  const pinnedRows = joinRows(pinnedChats, (chat) => blockKey.chat(chat.id), joinedGroups)
  const normalLines = joinRows(normalChats, (chat) => blockKey.chat(chat.id), joinedGroups)
  // #2548 the sidebar draws the project lines among them too; the keyboard walks the conversations (normalLines).
  // A project line is its group's conversation row-to-be: same key, so a joined box holds it as it will hold that row.
  const placedLines = useHeldOrder(placeProjectLines(normalChats, activityOf, projectLines), lineChatId, pointer.held)
  const oneListLines = projectLines.length === 0 ? normalLines : joinRows(
    placedLines,
    (row) => blockKey.chat(lineChatId(row)),
    joinedGroups,
  )
  // @@@5856 顶层不再有「沉降」这一段:isSunkTopic 只对话题为真,而话题现在永不占顶层 ⇒ 那一段恒空。
  // 沉降下沉到**子行**这一层(每条来源线自己一行「更多」),见 renderChatRow。
  // 键盘上下走的是「看得见的那些行」,所以子行也要在里面 —— ❌ 不能让话题只能用鼠标点。
  // 没摊开的那些❌ 不在里面:它们不在这条侧边栏上,键盘也不该能走到看不见的行。
  // 键盘上下走的次序与画出来的一致:并过组之后的次序。
  const shownChats = pinnedRows.map(({ row }) => row).concat(normalLines.map(({ row }) => row))
  // #2574 my agents drawn as rows of their own: a standalone agent's inner column opens only on these (one rule, the list's).
  usePublishOneListAgentRows(agentHomes ? oneListAgentRows(shownChats, new Map([...pinOf].filter(([, pin]) => pin.home)), isOwnedAgentPeer, identitiesById) : null)
  const visibleChats = useMemo(
    () => shownChats.flatMap((chat) => {
      if (mobile || collapsedTopicSources.has(chat.id)) return [chat]
      const { live } = splitSunkTopics(topicNesting.bySource.get(chat.id) ?? [], isSunk, undefined, expandedTopicSources.has(chat.id))
      return [chat, ...live]
    }),
    // isSunk 每次渲染新建(它读 Date.now),输入已在下面列全。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shownChats, topicNesting, activeChatId, collapsedTopicSources, expandedTopicSources, mobile],
  )
  const visibleChatIds = useMemo(() => visibleChats.map((chat) => chat.id), [visibleChats])

  useEffect(() => {
    if (!mobile || inSidebar) return
    const visible = new Set(visibleChatIds), source = new Map(imChats.map(chat => [chat.id, chat]))
    mobileListDiagnostics.rows(chats.map(chat => ({ id: chat.id, facts: {
      kind: chat.kind, listed: isListed(chat), rendered: visible.has(chat.id), searchMatch: matchesSearch(chat),
      owned: isOwnedAgentPeer(chat.peer_user_id), imActivity: !!source.get(chat.id)?.last_message_at,
      projectedActivity: !!chat.last_message_at, selected: chat.id === selectedChatId, draft: !!drafts[chat.id]?.trim(),
    } })), loadingChats)
    // Read the exact render predicates; the diagnostic never changes their decisions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobile, inSidebar, imChats, chats, visibleChatIds, loadingChats, selectedChatId, drafts, listQuery, shownAsLead])

  useEffect(() => {
    if (focusedChatId && visibleChatIds.includes(focusedChatId)) return
    setFocusedChatId(activeChatId && visibleChatIds.includes(activeChatId) ? activeChatId : (visibleChatIds[0] ?? null))
  }, [activeChatId, focusedChatId, visibleChatIds])

  // @@@5856 一条线 + 挂在它底下的话题子行。置顶段与常规段共用这一份 ——
  // ❌ 不在两处各抄一遍「记得也画子行」,那种东西漏一处就只在某一段里话题消失。
  // 并在一组里的那一行:框画在它最外面那一层上 —— 有话题子行时是连同子行的那一层,框把子行一起圈住。
  // 话题并进来源行,只数叫到你的,其余新消息挂小灰点(手机、桌面同一个口径,owner 11-24)。
  const lineCalls = useMemo(() => chatLineCalls(chats), [chats])
  // 这些处理函数在下面定义、每次渲染新建;行拿到的是调它们最新那一版的稳定入口。
  const activate = useStableHandler((chat: ChatItem, beside?: boolean) => activateChatRow(chat, beside))
  const openTopic = useStableHandler((topic: ChatItem) => selectChat(topic, 'composer'))
  const toggle = useStableHandler((chatId: string) => toggleTopics(chatId))
  const pin = useStableHandler((chat: ChatItem) => pinChat(chat.id, !chat.is_pinned))
  // The session is the task page's to write (session-view-requests); a pinned row exists only because that page published it.
  const unpinFromSidebar = useStableHandler((sessionId: string) => {
    const sessionPage = readSessionpageViewRequestBridge()
    if (!sessionPage?.unpinFromSidebar) throw new Error('sessionpage view request bridge cannot unpin from the sidebar')
    sessionPage.unpinFromSidebar(sessionId)
  })
  const setLevel = useStableHandler((chatId: string, level: NotificationLevel) => setChatNotificationLevel(chatId, level))
  const remove = useStableHandler((chatId: string) => hideConversation(chatId))
  const keyDown = useStableHandler((event: Parameters<KeyboardEventHandler<HTMLDivElement>>[0], chat: ChatItem) => handleChatKeyDown(event, chat))
  const rowActions = useMemo<ChatRowActions>(() => ({ activate, openTopic, toggleTopics: toggle, pin, unpinFromSidebar, setNotificationLevel: setLevel, remove, focus: setFocusedChatId, keyDown }),
    [activate, openTopic, toggle, pin, unpinFromSidebar, setLevel, remove, keyDown])
  const renderChatRow =(chat: ChatItem, join?: SidebarJoin) => {
    const topics = topicNesting.bySource.get(chat.id) ?? []
    const hasTopics = !mobile && topics.length > 0
    const topicsExpanded = !collapsedTopicSources.has(chat.id)
    const row = (
      <ChatRow
        key={chat.id}
        chat={chat}
        unreadCount={lineCalls.get(chat.id) ?? 0}
        oneList={oneList}
        joinPos={hasTopics ? undefined : join?.pos}
        joinOnScreen={hasTopics ? undefined : join?.onScreen}
        agentStatus={rowAgentStatus(chat, identitiesById, agentStatuses, shownAgent)}
        isActive={chat.id === selectedChatId || (chat.id === selectedTopicSource && !(hasTopics && topicsExpanded))}
        topicsExpanded={hasTopics ? topicsExpanded : undefined}
        mobile={mobile}
        draft={drafts[chat.id]}
        tabIndex={focusedChatId === chat.id ? 0 : -1}
        actions={rowActions}
        pinnedHome={pinOf.get(chat.id)?.home?.name}
        pinnedSessionId={pinOf.get(chat.id)?.sessionId}
      />
    )
    if (!hasTopics) return row
    const subRow = (topic: ChatItem) => (
      <TopicSubRow
        key={topic.id}
        topic={topic}
        mobile={mobile}
        isActive={topic.id === selectedChatId}
        tabIndex={focusedChatId === topic.id ? 0 : -1}
        actions={rowActions}
      />
    )
    return (
      <div key={chat.id} data-join={join?.pos} data-join-on={join?.onScreen || undefined}>
        {row}
        {topicsExpanded && <TopicSubRows topics={topics} isSunk={isSunk} expanded={expandedTopicSources.has(chat.id)} onExpand={() => setExpandedTopicSources((previous) => new Set(previous).add(chat.id))}>
          {subRow}
        </TopicSubRows>}
      </div>
    )
  }

  const normalRows = inSidebar ? [] : normalLines.map(({ row, join }) => renderChatRow(row, join))

  // @@@sidebar-chat-window - the sidebar's conversation lines mount only around the visible part of the sidebar's one
  // scroller (@@@sidebar-single-scroller), virtualised with a scrollMargin for where they start in it. A message moves
  // its line to the top; with every line mounted React re-inserted every line above it, so a message to the k-th
  // conversation restyled k whole lines. Now only the mounted window can move. The phone and the conversation page keep
  // their full lists.
  const sidebarLines: { row: ChatItem | OneListProjectLine; join?: SidebarJoin }[] = inSidebar && !loadingChats ? [...pinnedRows, ...oneListLines] : []
  const hasSidebarLines = sidebarLines.length > 0
  const [sidebarScroller, setSidebarScroller] = useState<HTMLElement | null>(null)
  const windowRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (inSidebar && listboxRef.current) setSidebarScroller(scrollingAncestor(listboxRef.current))
  }, [inSidebar])
  // Where the lines start inside the shared scroller moves with everything above them (sections, the lead row).
  const windowMargin = useOffsetInScroller(windowRef, sidebarScroller, [hasSidebarLines])
  const lineWindow = useGrowingList({
    count: sidebarLines.length,
    // A project line is keyed by its group chat: when that conversation arrives, its row takes the same line.
    getKey: (index) => lineChatId(sidebarLines[index]!.row),
    scroller: sidebarScroller,
    estimateSize: () => SIDEBAR_ENTRY_ESTIMATE,
    scrollMargin: windowMargin,
    enabled: inSidebar,
  })
  // Reduced-motion CSS supplies a duration even to elements with no declared transition. Keep the spacer height
  // and row offsets in the same paint so a newly inserted row cannot overlap an old row or the sidebar tail.
  const windowStyle: React.CSSProperties = { height: lineWindow.getTotalSize(), position: 'relative', transitionProperty: 'none' }
  // A project line (OneListProjectSlot) is measured once the task page has drawn its row, before that frame is painted.
  const measureDrawnLine = useStableHandler((slot: HTMLElement) => {
    flushSync(() => lineWindow.measureElement(slot.parentElement))
  })
  // Stable: the global shortcut effect calls it and must not re-subscribe on every render.
  const focusChatRow = useStableHandler((chatId: string | null) => {
    if (!chatId) return
    setFocusedChatId(chatId)
    // An off-screen line has no node in the sidebar window: bring its line in by index first (a topic rides its source line).
    if (inSidebar) {
      const target = visibleChats.find((chat) => chat.id === chatId)
      const line = sidebarLines.findIndex(({ row }) => lineChatId(row) === (target?.kind === 'topic' ? target.source_chat_id : chatId))
      if (line >= 0) lineWindow.scrollToIndex(line, { align: 'auto' })
    }
    requestAnimationFrame(() => {
      listboxRef.current?.querySelector<HTMLElement>(`[data-chat-row="${CSS.escape(chatId)}"]`)?.focus()
    })
  })

  const selectChat = useCallback((chat: ChatItem, focusTarget: 'composer' | 'sidebar' = 'composer', beside = false) => {
    // Beside exists only on the desktop screen the sidebar list opens into; elsewhere (the phone) a modified tap is a tap.
    const aside = beside && inSidebar
    if ((chat.kind === 'dm' || chat.kind === 'ai') && openOwnedAgentEntry(chat.id, chat.peer_user_id ?? undefined, drafts[chat.id], undefined, undefined, aside)) return
    // gugu-dev#181 侧栏那一份:对话是会话页这屏的一块,请会话页摆出来(话题和群一样是一条主会话,#62)。
    if (inSidebar) {
      const sessionPage = readSessionpageViewRequestBridge()
      if (!sessionPage) throw new Error('sessionpage view request bridge is not installed')
      if (!aside && chat.id === selectedChatId) sessionPage.returnToChat(chat.id); else sessionPage.openChat(chat.id, aside)
      if (chat.unread_locator) void openUnreadChat(chat.id, selectedChatId === chat.id).catch((error) => {
        chatListLog.error({ error: String(error) }, 'unread locator open failed')
      })
      return
    }
    // A phone's list covers the chat it reopens, so a tap there is an opening (#6530), not a jump inside a chat on screen;
    // a group's row reopens the topic standing under it, as on the desktop screen (showChatOnPhone).
    if (chat.unread_locator || mobile) {
      void (mobile ? openUnreadChat(showChatOnPhone(chat.id, true), false) : openUnreadChat(chat.id)).catch((error) => {
        chatListLog.error({ error: String(error) }, 'unread locator open failed')
      })
    } else {
      setActiveChatId(chat.id)
    }
    onChatSelected?.(focusTarget)
  }, [drafts, inSidebar, mobile, onChatSelected, openUnreadChat, setActiveChatId, selectedChatId])

  const toggleTopics = (chatId: string) => {
    setExpandedTopicSources((previous) => {
      const next = new Set(previous)
      next.delete(chatId)
      return next
    })
    setCollapsedTopicSources((previous) => {
      const next = new Set(previous)
      if (next.has(chatId)) next.delete(chatId)
      else next.add(chatId)
      return next
    })
  }

  // 手机整行只导航;桌面重复激活当前来源行才收起/展开。
  const activateChatRow = (chat: ChatItem, beside = false) => {
    // #2548 a pinned agent's row opens the group / project it lives in, the agent selected in its column (task page).
    const pin = pinOf.get(chat.id)
    if (pin?.home) {
      const sessionPage = readSessionpageViewRequestBridge()
      if (!sessionPage?.openSidebarPin) throw new Error('sessionpage view request bridge cannot open a pinned agent')
      sessionPage.openSidebarPin(pin.sessionId, pin.home.chatId)
      return
    }
    if (beside || chat.unread_locator || mobile || chat.id !== selectedChatId || !topicNesting.bySource.get(chat.id)?.length) {
      selectChat(chat, 'composer', beside)
      return
    }
    toggleTopics(chat.id)
  }

  // ⌘↑/⌘↓ walk the list that is on screen: the IM page's on 消息; with the desktop sidebar as one list (#2548) the task
  // page's copy, whose rows are the sidebar's conversations (the task page's own key chain then holds none of them).
  const walksListKeys = inSidebar ? agentHomes !== null && tasksShown : chatsShown
  // The keys are commands (session.next/previous, chat.select1–9) answered by the one dispatcher; this list is their
  // handler while it is the one on screen. A key the list has nothing to do with right now returns false and passes on.
  // #2548 the one list's order: its pinned agents, these rows, then its tasks without an agent and the sample (the task page
  // publishes those ends, sidebarChatsBridge). Each row opens and lights itself as its click does; ❌ a chats-only order that
  // skips the rest and, with one of them open, starts over from an end.
  type WalkRow = { id: string; chat?: ChatItem; lit: () => boolean; open: (focus: 'composer' | 'sidebar') => void }
  const walkRows = (): WalkRow[] => {
    const rows: WalkRow[] = visibleChats.map((chat) => ({ id: chat.id, chat, lit: () => chat.id === selectedChatId, open: (focus) => {
      selectChat(chat, focus)
      if (focus === 'sidebar') focusChatRow(chat.id)
    } }))
    if (!oneList) return rows
    const { head, tail } = readOneListEnds()
    const end = (row: OneListEndRow): WalkRow => ({ id: row.id, lit: row.lit, open: () => row.open() })
    return [...head.map(end), ...rows, ...tail.map(end)]
  }
  /** The lit row: a pinned agent / task / sample row lit by its open page first (the chat list may still hold a chat lit). */
  const litAt = (rows: readonly WalkRow[]) => {
    const own = rows.findIndex((row) => !row.chat && row.lit())
    return own >= 0 ? own : rows.findIndex((row) => row.lit())
  }
  const walkTo = (pick: (rows: readonly WalkRow[], at: number) => WalkRow | undefined): boolean => {
    if (readSidebarNotificationsOpen()) return false
    const focused = deepActiveElement()
    const path = focused instanceof HTMLElement ? focused : null
    if (path?.closest('[role="dialog"], [role="menu"], [data-slot="popover-content"], [data-slot="popover-popup"], [data-slot="sheet-content"]')) return false
    // #2548 on the task page the one list's rows are walked from its composer too, as its old task rows were.
    const composerSelector = `[data-testid="${AUTOMATION_TEST_IDS.chatComposer}"]${inSidebar ? ', [data-testid="prompt-editor"]' : ''}`
    const insideChatComposer = !!path?.closest(composerSelector)
    if (!insideChatComposer && path?.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) return false
    const listbox = path?.closest('[role="listbox"]')
    if (listbox && listbox !== listboxRef.current) return false
    const rows = walkRows()
    const target = pick(rows, litAt(rows))
    if (!target) return false
    target.open(insideChatComposer ? 'composer' : 'sidebar')
    return true
  }
  /** One step along the order; with nothing lit, from the end the step comes from. */
  const step = (direction: 1 | -1, accepts: (row: WalkRow) => boolean = () => true) => (rows: readonly WalkRow[], at: number) => {
    const start = at === -1 && direction === -1 ? rows.length : at
    for (let i = start + direction; i >= 0 && i < rows.length; i += direction) if (accepts(rows[i]!)) return rows[i]
    return undefined
  }
  const unreadIds = useMemo(() => new Set(visibleChats.filter(chat => chatLineIsUnread(chat, lineCalls.get(chat.id) ?? 0)).map(chat => chat.id)), [visibleChats, lineCalls])
  useCommandProvider({
    scopeId: 'session',
    surface: 'shell',
    isActive: () => walksListKeys,
    getCommands: () => [
      { id: 'chat.nextUnread', execute: () => walkTo(step(1, (row) => unreadIds.has(row.id))) },
      { id: 'chat.previousUnread', execute: () => walkTo(step(-1, (row) => unreadIds.has(row.id))) },
      { id: 'session.next', execute: () => walkTo(step(1)) },
      { id: 'session.previous', execute: () => walkTo(step(-1)) },
      ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => ({
        id: `chat.select${n}` as const, execute: () => walkTo((rows) => rows[n - 1]),
      })),
    ],
  })

  // #2548 ⌃X⌃X on the task page archives the open task, then opens the row after the lit one as ⌘↓ does (the one before it
  // at the end); false = no other row, and the task page goes to New task (sidebarChatsBridge.installOneListNeighbour).
  const openNeighbour = useStableHandler((): boolean => {
    const rows = walkRows()
    const at = litAt(rows)
    const target = at === -1 ? undefined : rows[at + 1] ?? rows[at - 1]
    if (!target) return false
    target.open('sidebar')
    return true
  })
  useEffect(() => (oneList ? installOneListNeighbour(openNeighbour) : undefined), [oneList, openNeighbour])

  const handleChatKeyDown = (event: Parameters<KeyboardEventHandler<HTMLDivElement>>[0], chat: ChatItem) => {
    if (isImeComposing(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusChatRow(nextChatId(visibleChatIds, chat.id, event.key === 'ArrowDown' ? 1 : -1))
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusChatRow(
        event.key === 'Home'
          ? visibleChatIds[0] ?? null
          : visibleChatIds[visibleChatIds.length - 1] ?? null,
      )
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      activateChatRow(chat)
      return
    }
  }

  // 建好的群直接打开:侧栏那一份在会话页这屏摆出它那块,对话页那一份照旧切过去。
  const openCreatedGroup = (chatId: string) => {
    if (!inSidebar) {
      setActiveChatId(chatId)
      onChatSelected?.()
      return
    }
    const sessionPage = readSessionpageViewRequestBridge()
    if (!sessionPage) throw new Error('sessionpage view request bridge is not installed')
    sessionPage.openChat(chatId, false)
  }
  const list = (
    <div ref={listboxRef} role="listbox" aria-label={t('chatList.listLabel')} onPointerMove={pointer.onPointerMove} onPointerLeave={pointer.onPointerLeave} style={inSidebar ? SIDEBAR_LIST_STYLE : mobile ? MOBILE_LIST_SCROLL_STYLE : LIST_SCROLL_STYLE}>
      {/* #6158 列表行不再按 tab 卸载:聊天面在别的 tab 上由 MainLayout 隐藏而非卸载,行留着滚动位置才在。 */}
      {loadingChats && (
        <div style={LOADING_STATE_STYLE}>
          {t('common.loading')}
        </div>
      )}

      {!hasSearchQuery && lead}

      {listReadFailed && !hasSearchQuery && (
        <ContactsSectionState status="error" isEmpty align="center" onRetry={() => { void refreshChats() }} />
      )}

      {!inSidebar && !lead && !loadingChats && !listReadFailed && !hasSearchQuery && pinnedChats.length === 0 && normalChats.length === 0 && (
        <div
          style={EMPTY_STATE_WRAP_STYLE}
        >
          <PaneEmptyState
            icon={<MessageCircle size={26} color="var(--text-tertiary)" />}
            caption={t('chatList.empty')}
            hint={t(mobile ? 'chatList.emptyHintMobile' : 'chatList.emptyHint')}
          />
        </div>
      )}
      {!loadingChats && hasSearchQuery && pinnedChats.length === 0 && normalRows.length === 0 && (
        <div style={NO_RESULTS_STYLE}>
          {t('chatList.noResults')}
        </div>
      )}

      {hasSidebarLines && (
        <div ref={windowRef} style={windowStyle}>
          {lineWindow.getVirtualItems().map((item) => {
            const { row, join } = sidebarLines[item.index]!
            return (
              <div key={item.key} data-index={item.index} ref={isOneListProjectLine(row) ? undefined : lineWindow.measureElement} style={lineStyle(item.start - windowMargin)}>
                {isOneListProjectLine(row) ? <OneListProjectSlot chatId={row.projectChatId} joinPos={join?.pos} joinOnScreen={join?.onScreen} onDrawn={measureDrawnLine} /> : renderChatRow(row, join)}
              </div>
            )
          })}
        </div>
      )}

      {/* Pinned section */}
      {!inSidebar && !loadingChats && pinnedChats.length > 0 && (
        <>
          {pinnedRows.map(({ row, join }) => renderChatRow(row, join))}
          {/* #1323 模块1 做减法(owner 授权):删除「折叠置顶聊天」分隔/折叠条——SSOT 列表无此元素,
              置顶会话恒常展示。连带移除 pinnedExpanded 状态。 */}
        </>
      )}

      {/* Normal chats */}
      {!inSidebar && !loadingChats && normalRows}

    </div>
  )
  const dialogs = (
    <>
      <Sheet open={showAddFriendModal} onClose={() => setShowAddFriendModal(false)} desktopWidth="360px" desktopMaxHeight="480px" ariaLabel={t('chatList.addContact')}>
        {showAddFriendModal ? <AddFriendContent onClose={() => setShowAddFriendModal(false)} /> : null}
      </Sheet>

      <Sheet open={showGroupModal === true} onClose={() => setShowGroupModal(false)} onClosed={() => { if (typeof showGroupModal === 'string') { openCreatedGroup(showGroupModal); setShowGroupModal(false) } }} {...MEMBER_PICKER_SHEET} testId="create-group-modal" ariaLabel={t('createGroup.title', { ns: 'contacts' })}>
        {showGroupModal === true ? <CreateGroupChatForm
          onClose={() => setShowGroupModal(false)}
          onCreated={setShowGroupModal}
        />
        : null}
      </Sheet>
    </>
  )
  if (inSidebar) return <>{list}{dialogs}</>

  return (
    <Pane paneRole="nav" mobile={mobile} data-phone-root-list={mobile ? 'chats' : undefined} style={NAV_PANE_STYLE}>
      <PaneHeader
        title={tMain(mobile ? 'shell.messagesMobile' : 'shell.chats')}
        leading={headerLeading}
        mobile={mobile}
        titleLevel={mobile ? 'page' : undefined}
        style={NAV_HEADER_STYLE}
        actions={
          <>
            <NotificationSlot part="toggle" />
            {mobile && onOpenSessionCreate && <IconButton size="md" data-testid={AUTOMATION_TEST_IDS.mobileSessionCreateAction}
              aria-label={t('chatList.createAgent')} title={t('chatList.createAgent')} onClick={onOpenSessionCreate}><SquarePen /></IconButton>}

            <DropdownMenu.Root
              open={showPlusMenu}
              modal={false}
              onOpenChange={setShowPlusMenu}
            >
              <DropdownMenu.Trigger
                data-testid={CHAT_LIST_PLUS_BUTTON_SELECTOR}
                className="gg-icon-btn gg-ghost window-no-drag-region"
                data-size="md"
                data-mobile={mobile || undefined}
                data-on={showPlusMenu || undefined}
                aria-label={t('chatList.create')}
                title={t('chatList.create')}
              >
                <Plus />
              </DropdownMenu.Trigger>
              {showPlusMenu ? (
                <DropdownMenu.Content
                  aria-label={t('chatList.create')}
                  side="bottom"
                  align="end"
                  sideOffset={4}
                  style={PLUS_MENU_CONTENT_STYLE}
                >
                  <PlusMenuItems
                    onSessionCreate={onOpenSessionCreate
                      ? () => {
                          setShowPlusMenu(false)
                          onOpenSessionCreate()
                        }
                      : undefined}
                    onGroupChat={() => setShowGroupModal(true)}
                    onAddFriend={() => setShowAddFriendModal(true)}
                    onScan={onScan}
                    mobile={mobile}
                  />
                </DropdownMenu.Content>
              ) : null}
            </DropdownMenu.Root>
          </>
        }
      />

      <div className="relative flex min-h-0 flex-1 flex-col">
        <NotificationListSwap active={chatsShown && !hidden}>
          {!mobile && (
            <SearchField
              ref={searchInputRef}
              className="mx-3 mb-2 mt-1.5 w-auto shrink-0"
              data-testid={AUTOMATION_TEST_IDS.chatListSearchInput}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t('chatList.search')}
              clearLabel={t('chatList.clearSearch')}
              onClear={() => setSearchQuery('')}
            />
          )}
          {list}
        </NotificationListSwap>
      </div>
      {dialogs}

    </Pane>
  )
}

/**
 * The bell's list takes the conversation list's place while it is open. Only this part reads the bell: opening or closing
 * it re-renders these two slots, never the whole list (its children are the list's elements, passed through unchanged).
 */
function NotificationListSwap({ active, children }: { active: boolean; children: ReactNode }) {
  const open = useSidebarNotificationsOpen()
  return <>
    <div data-notification-original-list="" className="flex min-h-0 flex-1 flex-col" style={open ? RETAINED_SURFACE_HIDDEN_STYLE : undefined}>
      {children}
    </div>
    <NotificationSlot part="list" active={open && active} />
  </>
}
