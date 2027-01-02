import { RESTORE_FLASH_MS, useRestoredAgents } from '@/lib/messages/restoredAgents'
import { directoryRows, useDirectoryDevices, useLiveDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { rankPickMatches } from '@/lib/pick/rankMatches'
import { isImeComposing } from '@/lib/ime'
import { useNativeAgentChats } from '@/hooks/useNativeAgentChats'
import { createChatMembershipProjection } from '@/lib/chatRowDerivations'
import { memoizeByReference } from '@/lib/memoizeByReference'
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, type KeyboardEventHandler, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useStableHandler } from '@/hooks/useStableHandler'
import { useTranslation } from 'react-i18next'
import { MessageCircle, Plus } from '@/lib/icons'
import { Sheet } from './ui/Sheet'
import { scrollingAncestor, useGrowingList, useOffsetInScroller } from '@gugu/session-ui/react/growing-list'
import { DropdownMenu } from './ui/Menu'
import { PaneEmptyState } from './ui/PaneEmptyState'
import { ContactsSectionState } from './contacts/ContactsSectionState'
import { SearchField } from './ui/SearchField'
import { Pane, PaneHeader } from './ui/Pane'
import { useBackLayer } from './ui/sheetStack'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useChatStore } from '../store/chatContext'
import { chatPreviewText } from '../lib/systemNoticeText'
import { CreateGroupChatSheet } from './CreateGroupChatModal'
import { PhoneHomeWarning } from './usage/AgentCapacity'
import { clearUnreadReminder } from '@/lib/messages/unreadReminder'
import { chatLineCalls, chatLineIsUnread, chatLinesWithExplicitCalls, latestLineCalls } from '@/lib/chatLineUnread'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import { readSessionpageViewRequestBridge } from '../lib/sessionpageViewRequestBridge'
import { showChatOnPhone } from '@/session/renderer/app/screen-layout-actions'
import { ownedAgents, useNewAccount } from '../lib/ownedAgents'
import { useReplica, valueOf } from '../lib/replica'
import { openOwnedAgentEntry, useOwnedAgentEntries } from '../lib/ownedAgentConversation'
import { useHeldOrder, usePointerHold } from '../lib/heldOrder'
import { livingActivity, matchesSidebarFilters, oneListShows, sidebarPinnedRows, sidebarTaskLines, useAgentHomes, useLiveSidebarChats } from '../lib/sidebarOneList'
import { PhoneInboxTitle, PhoneRunningFilter } from '@/mobile/PhoneInboxControls'
import { FilterControls } from '@renderer/features/sidebar/sidebar-conversation-filters'
import { phoneRunningRows, useGroupAgentSeats } from '@/mobile/phoneRunningRows'
import { PhoneSearchButton } from '@/mobile/PhoneSearchButton'
import { PhoneFirstScreen } from '@/mobile/chat/PhoneFirstScreen'
import { installOneListNeighbour, useOneListHead, type OneListHeadRow, subscribeShellChatActions, takeShellChatAction, readSidebarNotificationsOpen, useSidebarChatView, useSidebarFilters, useSidebarNotificationsOpen, setSidebarNotificationsOpen, useSidebarTasks, useSidebarPinnedAgents, useSidebarRoomAgentActivity, type SidebarTask, type ShellChatDialog } from '../lib/sidebarChatsBridge'
import { NotificationSlot } from './needsYou/NotificationSlot'
import { RETAINED_SURFACE_HIDDEN_STYLE } from '../lib/retainedSurface'
import { blockKey, joinRows, type JoinedGroup, type SidebarJoin } from '../lib/sidebarJoinedGroups'
import { useAgentDisplayStatuses } from '../hooks/useAgentDisplayStatus'
import { useShellTabIs } from '../lib/shellTab'
import { useShownAgentStatus, type ShownAgentStatus } from './chat/useAgentsOnCloudComputer'
import { chatActivityAt, chatDisplayName, isChatListed } from '@gugu/core/shared/ui/chatModels'
import { visibleConversationRows } from '@gugu/core/shared/ui/chatModels'
import type { AgentDisplayStatus, ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { rendererLogger } from '../lib/log'
import { nextChatId } from './chat-list-keyboard-nav'
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider'
import { auxWindows, type AuxWindowContent } from '@renderer/app/aux-windows'
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings'
import { agentChatOf } from '@/lib/chatSummariesBridge'
import { raiseWindow } from '@renderer/app/raise-aux-window'
import { isDom } from '@shared/dom-realm'
import { deepActiveElement } from '@renderer/features/sidebar/session-navigation-focus'
import { AddFriendContent, PlusMenuItems } from './chat/chatList/PlusMenu'
import { ChatRow, type ChatRowActions } from './chat/chatList/ChatRow'
import { GroupSessionRow } from './chat/chatList/GroupAgentRow'
import { groupAgentKey, useGroupAgentRows, type GroupAgentRow } from './chat/chatList/groupAgentRows'
import { useAgentGroupDrop } from './chat/chatList/useAgentGroupDrop'
import { TaskAgentRow } from './chat/chatList/TaskAgentRow'
import { chatIsAgent } from './chat/chatList/chatListRowModel'
import { supportNoticeTitle, useSupport } from '@/features/support/supportContext'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { useConversationSelection } from './chat/selection/useConversationSelection'
import { ConversationSelectionBar, ConversationSelectionHeader, PhoneConversationSelectionActions } from './chat/selection/ConversationSelectionBar'
import { PhoneSelectionHeader } from './chat/selection/PhoneSelectionHeader'


const chatListLog = rendererLogger('chat/list')

// 一行头像上的状态点只属于 agent 行:就是那张 agent 表里那个 agent 的态。群和话题的头像不画状态点 ——
// 头像右上角在群上只说未读(红数字 / 小灰点),群里在跑几个由右下角那枚数说(PhoneProjectChatAvatar)。
function rowAgentStatus(
  chat: ChatItem,
  identities: Readonly<Record<string, { type: 'human' | 'agent' }>>,
  statuses: Record<string, AgentDisplayStatus>,
  shown: ShownAgentStatus,
  explainedErrors?: readonly string[],
): AgentDisplayStatus | undefined {
  if (!chatIsAgent(chat, identities[chat.peer_user_id ?? ''])) return undefined
  const status = statuses[chat.peer_user_id ?? ''] ?? 'pending'
  if (status === 'error' && chat.peer_user_id && explainedErrors?.includes(chat.peer_user_id)) return undefined
  return shown.status(chat.peer_user_id, status)
}

interface ChatListPanelProps {
  mobile?: boolean
  /** 手机上列表被打开的会话 / 创建页整页盖住(隐藏不卸载)。 */
  hidden?: boolean
  onChatSelected?: () => void
  onScan?: () => void
  // #2549/#3195 对话页创建 Agent — all shells hand off to the shared Session Composer assembly.
  onOpenSessionCreate?: () => void
  /**
   * gugu-dev#181 `sidebar` = 画进会话页侧栏「对话」那一格(ChatListSlotHost):只有行。搜索框是侧栏那一个(一个框搜两边),
   * 点一行在会话页这屏打开对话块(⌘ 点并排),高亮的是正看着的那块对话;新建群聊、添加联系人由侧栏那两行入口叫开。
   */
  placement?: 'page' | 'sidebar'
  /** The shell's selection controls stay outside the session sidebar's single scroller. */
  selectionHead?: HTMLElement
  selectionFoot?: HTMLElement
  /** 手机「消息」置顶的第一行(咕咕,owner 10-26 #446):排在置顶会话之前,搜索时不出。 */
  lead?: ReactNode
  /** 第一行代表的那条对话(和咕咕的私聊):❌ 再按普通会话列一行。 */
  leadChatId?: string | null
}

const CHAT_LIST_PLUS_BUTTON_SELECTOR = AUTOMATION_TEST_IDS.chatListPlusButton
const COLOR_PLACEHOLDER = 'var(--muted-fg)'

// @@@ui-ruler — 迁移到 Pane/PaneHeader/ListRow 原语后仍需要的少量结构性 style,提到模块作用域
// 命名常量:既避免每次渲染重建对象,也让 JSX 里的 `style={{` 计数落回原语迁移前的水平。
const NAV_PANE_STYLE: React.CSSProperties = { width: '100%', minWidth: 0, flex: '1 1 auto' }
// 保留 macOS 交通灯让位逻辑(#1238):列头左内距在「基础内距」与「交通灯安全区」间取大值。
const NAV_HEADER_STYLE: React.CSSProperties = { paddingLeft: 'max(var(--pane-pad-x), var(--titlebar-list-header-inset))' }
const LIST_SCROLL_STYLE: React.CSSProperties = { flex: 1, overflowY: 'auto', padding: '4px 8px 16px' }
const MOBILE_LIST_SCROLL_STYLE: React.CSSProperties = { flex: 1, minHeight: 0, overflowY: 'auto' }
// 侧栏那一份不自己滚:滚的是会话页侧栏那一个滚动容器(置顶 / 项目 / 对话共用)。左右与侧栏的行同一道留白。
/** The one list's gutter is its scroll box's (left-sidebar): 14 open, 8 on the rail (界面减法 #48 #53). */
const SIDEBAR_LIST_STYLE: React.CSSProperties = { padding: '0 0 8px' }
/** First guess for a sidebar conversation line before it is measured (one row without topics). */
const SIDEBAR_ENTRY_ESTIMATE = 58

/** A mounted sidebar line, placed by the line window. */
const lineStyle = (top: number): React.CSSProperties => ({ position: 'absolute', top, left: 0, width: '100%', transitionProperty: 'none' })
const chatIdOf = (chat: ChatItem) => chat.id

const NO_JOINED_GROUPS: readonly JoinedGroup[] = []

/** A line of the desktop sidebar's list: a conversation, or a task just created whose conversation is not here yet (#2304). */
type SidebarLine =
  | { readonly row: ChatItem; readonly join?: SidebarJoin; readonly task?: undefined }
  | { readonly task: SidebarTask | GroupAgentRow; readonly row?: undefined; readonly join?: undefined }

const sidebarLineKey = (line: SidebarLine) => !line.task ? line.row.id
  : 'agentId' in line.task ? groupAgentKey(line.task) : `task:${line.task.sessionId}`

const LOADING_STATE_STYLE: React.CSSProperties = { padding: '24px', textAlign: 'center', color: COLOR_PLACEHOLDER, fontSize: 'var(--font-body)' }
const EMPTY_STATE_WRAP_STYLE: React.CSSProperties = { padding: '40px 16px', display: 'flex', justifyContent: 'center' }
const NO_RESULTS_STYLE: React.CSSProperties = { padding: '40px 16px', textAlign: 'center', color: 'var(--muted-fg)', fontSize: 'var(--font-body)' }

// ── Panel ──────────────────────────────────────────────────────────────────────

export function ChatListPanel({
  mobile = false,
  hidden = false,
  onChatSelected,
  onScan,
  onOpenSessionCreate,
  placement = 'page',
  selectionHead,
  selectionFoot,
  lead,
  leadChatId = null,
}: ChatListPanelProps) {
  const inSidebar = placement === 'sidebar'
  // The IM page's list (web / phone) is on screen when the shell shows 消息; the task page's sidebar copy never is.
  const chatsShown = useShellTabIs('chats')
  const tasksShown = useShellTabIs('tasks')
  const sidebarView = useSidebarChatView()
  const { t } = useTranslation('messaging')
  const { t: tMain } = useTranslation('main')
  const support = useSupport()
  const { chats: imChats, identitiesById, profilesById, activeChatId, setActiveChatId, openUnreadChat, loadingChats, chatsLoadFailed, chatsRead, refreshChats, pinChat, hideConversation, setChatNotificationLevel, drafts } = useChatStore('chats', 'identitiesById', 'profilesById', 'activeChatId', 'setActiveChatId', 'openUnreadChat', 'loadingChats', 'chatsLoadFailed', 'chatsRead', 'refreshChats', 'pinChat', 'hideConversation', 'setChatNotificationLevel', 'drafts')
  // The list read failed with nothing to show: that is a failure, not "no conversations" (same rule as the contacts sections).
  const listReadFailed = chatsLoadFailed && imChats.length === 0
  const chats = useNativeAgentChats(useLiveSidebarChats(imChats, identitiesById, profilesById))
  useOwnedAgentEntries()
  // The phone's list with nothing in it: a new account starts from the examples there. null: not known yet, ❌ either drawn.
  const phoneList = mobile && !inSidebar
  const newAccount = useNewAccount(!phoneList ? false : chatsRead ? imChats.length + chats.length === 0 : null)
  const reading = loadingChats || (phoneList && !listReadFailed && chats.length === 0 && (!chatsRead || newAccount === null))
  const membershipProjection = useMemo(createChatMembershipProjection, [])
  const membership = membershipProjection(chats, identitiesById)
  // #2548 the desktop sidebar is one list: the task page's left sidebar publishes that it is mounted (never on the phone).
  // Agents pinned to it (固定到左侧栏) are published by the task page, which knows the sessions and where they live.
  const sidebarPins = useSidebarPinnedAgents()
  const tasks = useSidebarTasks()
  const head = useOneListHead()
  const oneList = inSidebar && !mobile && sidebarView.oneList === true
  const { highlight, reveal } = useRestoredAgents(oneList)
  const devices = useDirectoryDevices()
  const sessions = useLiveDeviceSessions()
  // My agents' tasks by agent: when each was last touched, and which rows a just-restored task flashes.
  const { taskActivity, restoredPeers } = useMemo(() => {
    const taskActivity = new Map<string, number>()
    const restoredPeers = new Map<string, string>()
    for (const row of highlight?.values() ?? []) if (row.agentUserId) restoredPeers.set(row.agentUserId, row.sessionId)
    for (const { session } of directoryRows(devices, sessions)) {
      if (!session.agent) continue
      const at = Date.parse(session.lastInteractedAt ?? '')
      if (at > (taskActivity.get(session.agent.userId) ?? 0)) taskActivity.set(session.agent.userId, at)
      if (highlight?.has(session.conversationId)) restoredPeers.set(session.agent.userId, session.conversationId)
    }
    return { taskActivity, restoredPeers }
  }, [highlight, devices, sessions])
  const filters = useSidebarFilters()
  const grouped = useGroupAgentRows(chats, filters, oneList)
  const [runningOnly, setRunningOnly] = useState(false)
  const owned = useReplica(ownedAgents, mobile || inSidebar ? [] : null)
  const mine = useMemo(() => new Set(valueOf(owned) ?? []), [owned])
  const filtering = (oneList || mobile) && filters.length > 0
  const explicitCalls = useMemo(() => chatLinesWithExplicitCalls(chats), [chats])
  const lineCalls = useMemo(() => chatLineCalls(chats), [chats])
  const matchesFilters = (chat: ChatItem) => {
    if (!filtering) return true
    const identity = identitiesById[chat.peer_user_id ?? '']
    const agent = grouped.direct.get(chat.id)
    const type = chat.kind === 'group' ? 'group' : agent ? 'agent' : identity?.type
    if (grouped.scoped && chat.kind === 'dm' && !agent && identity?.type !== 'human') return false
    return matchesSidebarFilters(filters, type, explicitCalls.has(chat.id), !!agent?.unread || chatLineIsUnread(chat, lineCalls.get(chat.id) ?? 0))
  }
  // One rule for which conversations are rows, on every list (desktop sidebar, phone Messages, web): oneListShows.
  const agentHomes = useAgentHomes(chats, sidebarPins)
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
  const [plusKeyboard, setPlusKeyboard] = useState(false)
  // A picked item opens a dialog that takes the focus: the closing menu ❌ hands it back to the 「+」 (Esc still does).
  const plusPicked = useRef(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [focusedChatId, setFocusedChatId] = useState<string | null>(activeChatId)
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
  const activityAt = useMemo(() => memoizeByReference((chat: ChatItem) => new Date(chatActivityAt(chat)).getTime()), [])
  // A row's time is also that of what lives under it (its topics, my agents living in it): a message there moves the row.
  const roomAgentActivity = useSidebarRoomAgentActivity()
  const living = useMemo(() => livingActivity(chats, roomAgentActivity), [chats, roomAgentActivity])
  const activityOf = (chat: ChatItem) => Math.max(activityAt(chat, undefined), living.get(chat.id) ?? Number.NEGATIVE_INFINITY, grouped.direct.get(chat.id)?.time ?? 0,
    (chat.kind === 'dm' && chat.peer_user_id ? taskActivity.get(chat.peer_user_id) : undefined) ?? 0)
  const byTime = (left: ChatItem, right: ChatItem) => activityOf(right) - activityOf(left)
  // @@@chat-list-agent-status (#437) - one batched presence subscription for the agents the list draws a status for:
  // private peers plus the filtered group agents, even outside the virtual window. Phones also follow my own group members,
  // for the running count.
  const groupSeats = useGroupAgentSeats(mobile ? chats : [], activityOf)
  const followed = useMemo(() => membership.agentIds.concat(Object.values(groupSeats).flat().filter(id => mine.has(id)),
    Array.from(grouped.sessions.values(), agent => agent.agentId)), [groupSeats, mine, membership.agentIds, grouped.sessions])
  const agentStatuses = useAgentDisplayStatuses(followed)
  const shownAgent = useShownAgentStatus() // #7199 宿主闲时收回着的自己的 agent:不画睡团 / 「不在线」
  // 侧栏那一份不搜:搜索是 ⌘K 那一个面板(gugu-dev#181 ⑯);这里只有对话页自己那个搜索框。
  const listQuery = searchQuery
  // 高亮哪一行:侧栏那一份认会话页正看着的那块对话,对话页那一份认它自己打开的那条。
  const selectedChatId = inSidebar ? sidebarView.focusedChatId : activeChatId
  // Topics share their source group's row for both the highlight and keyboard navigation.
  const rowIdOf = (chatId: string | null) => chats.find((chat) => chat.id === chatId && chat.kind === 'topic')?.source_chat_id ?? chatId
  const selectedRowId = rowIdOf(selectedChatId)
  const hasSearchQuery = listQuery.trim().length > 0
  const found = hasSearchQuery ? rankPickMatches(chats, listQuery, chat => [
    chatDisplayName(chat, identitiesById[chat.peer_user_id ?? '']?.display_name), chat.name, supportNoticeTitle(chat, support) ?? chatPreviewText(chat),
  ], { recentAt: activityOf }) : null
  const matchIds = found && new Set(found.map(chat => chat.id))
  const matchesSearch = (chat: ChatItem) => !matchIds || matchIds.has(chat.id)
  // 普通列表走 isChatListed；搜索是明确的指名道姓，不受此约束。
  // 手机消息列表一段对话一行，话题只从对话页签进入(#446)。
  const shownAsLead = lead ? leadChatId : null
  const listedByActivity = (chat: ChatItem) => hasSearchQuery || isChatListed(chat, { identitiesById, activeChatId: selectedChatId, hasDraft: Boolean(drafts[chat.id]?.trim()) })
  const visibleIds = new Set(visibleConversationRows(chats).map(chat => chat.id))
  const isListed = (chat: ChatItem) =>
    (hasSearchQuery || visibleIds.has(chat.id))
      && chat.id !== shownAsLead
      && (grouped.direct.has(chat.id) || oneListShows(chat, listedByActivity(chat), agentHomes))
  // A topic is never a row of this list: the desktop one list leaves it to the inner column (oneListShows), the phone to
  // the conversation's own picker (#446); its calls are counted on its source row (chatLineCalls).
  // #2548 one list: the pinned agents' DM rows sit at the very top, newest interaction first, above the pinned conversations.
  const sidebarPinned = oneList ? sidebarPinnedRows(chats.filter((chat) => chat.id !== shownAsLead), sidebarPins, hasSearchQuery ? matchesSearch : null) : []
  const pinOf = new Map(sidebarPinned.map(({ chat, pin }) => [chat.id, pin]))
  // B3: while the pointer is over the list a row does not move out from under it; the newest-first order returns on leaving.
  const section = (pinned: boolean) => {
    const rows = (found ?? chats).filter(c => !!c.is_pinned === pinned && isListed(c) && !pinOf.has(c.id))
    return found ? rows : rows.sort(byTime)
  }
  const pinnedChats = useHeldOrder(sidebarPinned.map(({ chat }) => chat).concat(section(true)), chatIdOf, pointer.held)
  // My tasks without a conversation here (just created, or without an identity) are drawn among the conversations by
  // time, where a conversation of theirs would be, so a row stays put when one takes its place (gugu-dev#2304).
  const taskRows = !oneList ? [] : grouped.sessions.size ? [...tasks, ...grouped.sessions.values()] : tasks
  // One held order for conversations and tasks, so neither moves under the pointer. Rows are joined into boxes after it:
  // a box is made of the groups as they are now, so it is whole whatever order is held.
  const normalHeld = useHeldOrder<SidebarLine>(
    sidebarTaskLines(taskRows, section(false).map((row) => ({ row })), ({ row }) => activityOf(row))
      .map((line) => line.task ? { task: line.task } : line.chat),
    sidebarLineKey, pointer.held)
  const normalChats = normalHeld.flatMap((line) => line.row ? [line.row] : [])
  const joinedGroups = inSidebar ? sidebarView.groups : NO_JOINED_GROUPS
  const pinnedMatches = pinnedChats.filter(matchesFilters)
  const normalMatches = normalChats.filter(matchesFilters)
  const running = mobile ? phoneRunningRows(pinnedMatches.concat(normalMatches), agentStatuses, groupSeats, mine) : null
  const runningRows = (rows: ChatItem[]) => runningOnly && running ? rows.filter(row => running.rows.has(row.id)) : rows
  const pinnedRows = joinRows(runningRows(pinnedMatches), (chat) => blockKey.chat(chat.id), joinedGroups)
  const restoredId = (chat: ChatItem) => chat.kind === 'dm' && chat.peer_user_id ? restoredPeers.get(chat.peer_user_id) : undefined
  const shownRows = new Set(runningRows(normalMatches))
  const normalAndTasks: SidebarLine[] = joinRows<SidebarLine>(normalHeld.filter((line) => !line.row || shownRows.has(line.row)),
    (line) => line.row ? blockKey.chat(line.row.id) : sidebarLineKey(line), joinedGroups)
    .map(({ row: line, join }) => line.row ? { row: line.row, join } : line)
  const normalLines = normalAndTasks.flatMap((line) => line.row ? [{ row: line.row, join: line.join }] : [])
  // 键盘上下走的次序与画出来的一致:并过组之后的次序。
  const shownChats = pinnedRows.map(({ row }) => row).concat(normalLines.map(({ row }) => row))
  const visibleChats = shownChats
  const visibleChatIds = [...pinnedRows, ...normalAndTasks].flatMap((line): string[] =>
    line.row ? [line.row.id] : 'agentId' in line.task ? [groupAgentKey(line.task)] : [])
  const selection = useConversationSelection(visibleChatIds)
  const agentDrop = useAgentGroupDrop(mine)
  const canDrag = inSidebar && !mobile && !selection.active
  const exitSelection = selection.exit
  // A conversation or another tab brought over the phone's list (a notification) ends the selection: its grid ❌ stays over it.
  const listAway = hidden || (mobile && !chatsShown)
  useEffect(() => { if (listAway) exitSelection() }, [listAway, exitSelection])

  useEffect(() => {
    if (focusedChatId && visibleChatIds.includes(focusedChatId)) return
    setFocusedChatId(activeChatId && visibleChatIds.includes(activeChatId) ? activeChatId : (visibleChatIds[0] ?? null))
  }, [activeChatId, focusedChatId, visibleChatIds])

  // 话题并进来源行,只数叫到你的,其余新消息挂小灰点(手机、桌面同一个口径,owner 11-24)。
  const latestCalls = useMemo(() => latestLineCalls(chats), [chats])
  // 这些处理函数在下面定义、每次渲染新建;行拿到的是调它们最新那一版的稳定入口。
  const activate = useStableHandler((chat: ChatItem, beside?: boolean) => activateChatRow(chat, beside))
  // A conversation in a window of its own; an agent of mine opens its task's window (only offered where windows exist).
  const openRowInWindow = useStableHandler((chat: ChatItem) => {
    const groupedWindow = grouped.direct.get(chat.id)?.openWindow
    if (groupedWindow) return groupedWindow()
    if (chat.kind === 'dm' && openOwnedAgentEntry(chat.id, chat.peer_user_id ?? undefined, undefined, undefined, undefined, 'window')) return
    const sessionPage = readSessionpageViewRequestBridge()
    if (!sessionPage?.openChatInWindow) throw new Error('sessionpage view request bridge cannot open a conversation in a window')
    sessionPage.openChatInWindow(chat.id)
  })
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
  // Windows exist in the desktop sidebar only (the row menu's 在新窗口打开).
  const windows = inSidebar && !mobile
  const rowActions = useMemo<ChatRowActions>(() => ({ activate, openInWindow: windows ? openRowInWindow : undefined, pin, unpinFromSidebar, setNotificationLevel: setLevel, remove, select: selection.enter, toggle: selection.toggle, focus: setFocusedChatId, keyDown }),
    [activate, windows, openRowInWindow, pin, unpinFromSidebar, setLevel, remove, selection.enter, selection.toggle, keyDown])
  const renderChatRow =(chat: ChatItem, join?: SidebarJoin) => {
    return (
      <ChatRow
        key={chat.id}
        chat={chat}
        unreadCount={lineCalls.get(chat.id) ?? 0}
        latestCall={latestCalls.get(chat.id)}
        draggableAgent={canDrag && chat.kind === 'dm' && mine.has(chat.peer_user_id ?? '')}
        oneList={oneList}
        joinPos={join?.pos}
        joinOnScreen={join?.onScreen}
        agentStatus={rowAgentStatus(chat, identitiesById, agentStatuses, shownAgent, inSidebar ? sidebarView.explainedErrors : undefined)}
        groupAgent={grouped.direct.get(chat.id)}
        isActive={grouped.direct.get(chat.id)?.lit ?? (chat.id === selectedRowId)}
        mobile={mobile}
        draft={drafts[chat.id]}
        tabIndex={focusedChatId === chat.id ? 0 : -1}
        actions={rowActions}
        pinnedHome={pinOf.get(chat.id)?.home?.name}
        pinnedSessionId={pinOf.get(chat.id)?.sessionId}
        picked={selection.active ? selection.has(chat.id) : undefined}
      />
    )
  }

  const normalRows = inSidebar ? [] : normalLines.map(({ row, join }) => renderChatRow(row, join))

  // @@@sidebar-chat-window - the sidebar's conversation lines mount only around the visible part of the sidebar's one
  // scroller (@@@sidebar-single-scroller), virtualised with a scrollMargin for where they start in it. A message moves
  // its line to the top; with every line mounted React re-inserted every line above it, so a message to the k-th
  // conversation restyled k whole lines. Now only the mounted window can move. The phone and the conversation page keep
  // their full lists.
  // The conversations wait for the chat list to load; my tasks are this computer's own and do not.
  const sidebarLines: SidebarLine[] = !inSidebar ? [] : !loadingChats ? [...pinnedRows, ...normalAndTasks]
    : oneList ? tasks.map((task) => ({ task })) : []
  const hasSidebarLines = sidebarLines.length > 0
  const sessionOf = (line: SidebarLine) => line.task ? line.task.sessionId : restoredId(line.row)
  const restoredIndex = reveal ? sidebarLines.findIndex(line => sessionOf(line) === reveal.sessionId) : -1
  const showWindow = hasSidebarLines || (inSidebar && head.length > 0)
  const [sidebarScroller, setSidebarScroller] = useState<HTMLElement | null>(null)
  const windowRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // In the shell that is the sidebar's one scroller (@@@sidebar-single-scroller).
    if (inSidebar && listboxRef.current) setSidebarScroller(scrollingAncestor(listboxRef.current) ?? document.documentElement)
  }, [inSidebar])
  // Where the lines start inside the shared scroller moves with everything above them (sections, the lead row).
  const windowMargin = useOffsetInScroller(windowRef, sidebarScroller, [showWindow, head.length])
  const lineWindow = useGrowingList({
    count: sidebarLines.length,
    getKey: (index) => sidebarLineKey(sidebarLines[index]!),
    scroller: sidebarScroller,
    estimateSize: () => SIDEBAR_ENTRY_ESTIMATE,
    scrollMargin: windowMargin,
    enabled: inSidebar,
  })
  const revealed = useRef<typeof reveal>(undefined)
  useLayoutEffect(() => {
    if (!sidebarScroller || restoredIndex < 0 || !reveal || revealed.current === reveal) return
    revealed.current = reveal
    lineWindow.scrollToIndex(restoredIndex, { align: 'auto' })
  }, [restoredIndex, reveal, sidebarScroller, lineWindow])
  // Reduced-motion CSS supplies a duration even to elements with no declared transition. Keep the spacer height
  // and row offsets in the same paint so a newly inserted row cannot overlap an old row or the sidebar tail.
  const windowStyle: React.CSSProperties = { height: lineWindow.getTotalSize(), position: 'relative', transitionProperty: 'none' }
  // @@@pinned-tray - the virtualizer measures from the scroller, including pinned agents above its window.
  // Keep the tray there even when its last line is off-screen or the only pins are agents without chats.
  const lastPin = pinnedRows.length - 1
  const trayEnd = lastPin >= 0 ? lineWindow.measurementsCache[lastPin]?.end : head.length ? windowMargin : 0
  const trayStyle: React.CSSProperties = { top: -windowMargin, height: trayEnd }
  const showChatRow = (chatId: string) => {
    setFocusedChatId(chatId)
    // An off-screen line has no node in the sidebar window: bring its line in by index first (a topic rides its source line).
    if (inSidebar) {
      const target = visibleChats.find((chat) => chat.id === chatId)
      const line = sidebarLines.findIndex(line => sidebarLineKey(line) === (target?.kind === 'topic' ? target.source_chat_id : chatId))
      if (line >= 0) lineWindow.scrollToIndex(line, { align: 'auto' })
    }
  }
  const focusChatRow = useStableHandler((chatId: string | null) => {
    if (!chatId) return
    showChatRow(chatId)
    requestAnimationFrame(() => {
      listboxRef.current?.querySelector<HTMLElement>(`[data-chat-row="${CSS.escape(chatId)}"]`)?.focus()
    })
  })

  const selectChat = useCallback((chat: ChatItem, beside = false) => {
    // Beside exists only on the desktop screen the sidebar list opens into; elsewhere (the phone) a modified tap is a tap.
    const aside = beside && inSidebar
    const agent = grouped.direct.get(chat.id)
    if (agent) return agent.open(aside)
    if (chat.kind === 'dm' && openOwnedAgentEntry(chat.id, chat.peer_user_id ?? undefined, drafts[chat.id], undefined, undefined, aside ? 'beside' : undefined)) return
    // gugu-dev#181 侧栏那一份:对话是会话页这屏的一块,请会话页摆出来(话题和群一样是一条主会话,#62)。
    if (inSidebar) {
      const sessionPage = readSessionpageViewRequestBridge()
      if (!sessionPage) throw new Error('sessionpage view request bridge is not installed')
      if (!aside && chat.id === selectedChatId) sessionPage.returnToChat(chat.id); else sessionPage.openChat(chat.id, aside)
      if (chat.first_unread) void openUnreadChat(chat.id, selectedChatId === chat.id).catch((error: unknown) => {
        chatListLog.error({ error: String(error) }, 'unread locator open failed')
      })
      return
    }
    // A phone's list covers the chat it reopens, so a tap there is an opening (#6530), not a jump inside a chat on screen;
    // a group's row reopens the topic standing under it, as on the desktop screen (showChatOnPhone).
    if (chat.first_unread || mobile) {
      void (mobile ? openUnreadChat(showChatOnPhone(chat.id, true), false) : openUnreadChat(chat.id)).catch((error: unknown) => {
        chatListLog.error({ error: String(error) }, 'unread locator open failed')
      })
    } else {
      setActiveChatId(chat.id)
    }
    onChatSelected?.()
  }, [drafts, inSidebar, mobile, onChatSelected, openUnreadChat, setActiveChatId, selectedChatId, grouped.direct])

  const activateChatRow = (chat: ChatItem, beside = false) => {
    // A pinned agent or a group can open a different conversation from the row the person chose.
    if (chat.marked_unread) clearUnreadReminder(chat.id)
    // #2548 a pinned agent's row opens the group it lives in, the agent selected in its column (task page).
    if (grouped.direct.has(chat.id)) return selectChat(chat, beside)
    const pin = pinOf.get(chat.id)
    if (pin?.home) {
      const sessionPage = readSessionpageViewRequestBridge()
      if (!sessionPage?.openSidebarPin) throw new Error('sessionpage view request bridge cannot open a pinned agent')
      sessionPage.openSidebarPin(pin.sessionId, pin.home.chatId)
      return
    }
    selectChat(chat, beside)
  }

  // ⌘↑/⌘↓ walk the list that is on screen: the IM page's on 消息; with the desktop sidebar as one list (#2548) the task
  // page's copy, whose rows are the sidebar's conversations (the task page's own key chain then holds none of them).
  const walksListKeys = inSidebar ? oneList && tasksShown : chatsShown
  // The keys are commands (session.next/previous, chat.select1–9) answered by the one dispatcher; this list is their
  // handler while it is on screen and the focused control permits list navigation.
  // #2548 the one list's order: its pinned agents (the task page publishes them,
  // sidebarChatsBridge), then these rows. Each row opens and lights itself as its click does; ❌ a chats-only order that
  // skips the rest and, with one of them open, starts over from an end.
  type WalkRow = { id: string; chat?: ChatItem; lit: () => boolean; open: () => void }
  const walkRows = (): WalkRow[] => {
    const chatRow = (chat: ChatItem): WalkRow => ({ id: chat.id, chat, lit: () => grouped.direct.get(chat.id)?.lit ?? (chat.id === selectedRowId), open: () => {
      // The opened conversation takes the keyboard; the list only brings its row into view.
      selectChat(chat)
      showChatRow(chat.id)
    } })
    if (!oneList) return visibleChats.map(chatRow)
    const end = (row: OneListHeadRow): WalkRow => ({ id: row.id, lit: row.lit, open: () => row.open() })
    // A task's row is walked where it is drawn, among the conversations.
    const body: WalkRow[] = sidebarLines.map((line) => line.task
      ? { id: sidebarLineKey(line), lit: () => Boolean(line.task?.lit), open: () => {
        line.task?.open()
        showChatRow(sidebarLineKey(line))
      } }
      : chatRow(line.row))
    return [...head.map(end), ...body]
  }
  /** The lit row: a pinned agent / task / sample row lit by its open page first (the chat list may still hold a chat lit). */
  const litAt = (rows: readonly WalkRow[]) => {
    const own = rows.findIndex((row) => !row.chat && row.lit())
    return own >= 0 ? own : rows.findIndex((row) => row.lit())
  }
  /** The row a pop-out holds: its conversation's, or its session's (the agent's conversation, else the session's own row). */
  const poppedRowOf = (content: AuxWindowContent): string | null => {
    if (content.kind === 'chat') return rowIdOf(content.chatId)
    if (content.kind !== 'session') return null
    // An agent without a DM is keyed by its agent ID in the filtered list, even when the binding is not loaded.
    for (const [id, row] of grouped.sessions) if (row.sessionId === content.sessionId) return id
    const agentUserId = sessionAgentBindings.bindingFor(content.sessionId)?.agentUserId
    return (agentUserId ? agentChatOf(agentUserId)?.chatId : undefined) ?? `task:${content.sessionId}`
  }
  /** One step along the order; with nothing lit, from the end the step comes from. */
  const step = (direction: 1 | -1, accepts: (row: WalkRow) => boolean = () => true) => (rows: readonly WalkRow[], at: number) => {
    const start = at === -1 && direction === -1 ? rows.length : at
    for (let i = start + direction; i >= 0 && i < rows.length; i += direction) if (accepts(rows[i]!)) return rows[i]
    return undefined
  }
  const unreadIds = useMemo(() => {
    const ids = new Set(visibleChats.filter(chat => chatLineIsUnread(chat, lineCalls.get(chat.id) ?? 0)).map(chat => chat.id))
    for (const [id, agent] of grouped.selected) if (agent.unread) ids.add(id)
    return ids
  }, [visibleChats, lineCalls, grouped.selected])
  useCommandProvider({
    scopeId: 'session',
    surface: 'shell',
    isActive: () => walksListKeys,
    getCommands: (doc = document, event) => {
      if (readSidebarNotificationsOpen()) return []
      // ⌘↑/⌘↓ pressed in a pop-out walk on from the row that window holds: a pop-out never lights its row here.
      const view = doc.defaultView
      const popOut = view && view !== window ? [...auxWindows.windows.values()].find((aux) => aux.handle === view) : undefined
      const focused = deepActiveElement(doc)
      const path = isDom(focused, 'HTMLElement') ? focused : null
      if (path?.closest('[role="dialog"], [role="menu"], [data-slot="popover-content"], [data-slot="popover-popup"], [data-slot="sheet-content"]')) return []
      // #2548 on the task page the one list's rows are walked from its composer too, as its old task rows were.
      const composerSelector = `[data-testid="${AUTOMATION_TEST_IDS.chatComposer}"]${inSidebar ? ', [data-testid="prompt-editor"]' : ''}`
      const insideChatComposer = !!path?.closest(composerSelector)
      // Explicit commands stay available when an unrelated text field owns the physical keystrokes.
      if (event && !insideChatComposer && path?.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) return []
      const listbox = path?.closest('[role="listbox"]')
      if (listbox && listbox !== listboxRef.current) return []
      const walkTo = (pick: (rows: readonly WalkRow[], at: number) => WalkRow | undefined) => {
        const rows = walkRows()
        // A tab, an App or a filtered-out session has no row. Walk from the lit row in that case.
        const poppedRow = popOut ? poppedRowOf(popOut.content) : null
        const popped = poppedRow === null ? -1 : rows.findIndex((row) => row.id === poppedRow)
        const from = popped >= 0 ? popped : litAt(rows)
        const target = pick(rows, from)
        // A missing row still belongs to this shortcut. Never scroll, move the caret or raise a window.
        if (!target) return
        if (popOut) {
          // Out of a pop-out the main window comes back to the front; a row drawn in another pop-out raises that one after it.
          raiseWindow(window)
          if (target.lit()) return
        }
        target.open()
      }
      return [
        { id: 'chat.nextUnread', execute: () => walkTo(step(1, (row) => unreadIds.has(row.id))) },
        { id: 'chat.previousUnread', execute: () => walkTo(step(-1, (row) => unreadIds.has(row.id))) },
        { id: 'session.next', execute: () => walkTo(step(1)) },
        { id: 'session.previous', execute: () => walkTo(step(-1)) },
        ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => ({
          id: `chat.select${n}` as const, execute: () => walkTo((rows) => rows[n - 1]),
        })),
      ]
    },
  }, 'global') // pop-outs too: the walk goes on from the window the key was pressed in

  // #2548 ⌃X⌃X on the task page archives the open task, then opens the row after the lit one as ⌘↓ does (the one before it
  // at the end); false = no other row, and the task page goes to New task (sidebarChatsBridge.installOneListNeighbour).
  const openNeighbour = useStableHandler((): boolean => {
    const rows = walkRows()
    const at = litAt(rows)
    const target = at === -1 ? undefined : rows[at + 1] ?? rows[at - 1]
    if (!target) return false
    target.open()
    return true
  })
  useEffect(() => (oneList ? installOneListNeighbour(openNeighbour) : undefined), [oneList, openNeighbour])

  const handleChatKeyDown = (event: Parameters<KeyboardEventHandler<HTMLDivElement>>[0], chat: ChatItem) =>
    navigateRow(event, chat.id, () => selection.active ? selection.toggle(chat.id) : activateChatRow(chat))
  const navigateRow = (event: Parameters<KeyboardEventHandler<HTMLDivElement>>[0], id: string, activate: () => void) => {
    if (isImeComposing(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusChatRow(nextChatId(visibleChatIds, id, event.key === 'ArrowDown' ? 1 : -1))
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
      activate()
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
  const empty = (
    <div style={EMPTY_STATE_WRAP_STYLE}>
      <PaneEmptyState
        icon={<MessageCircle size={26} color="var(--faint-fg)" />}
        caption={t('chatList.empty')}
        hint={t(mobile ? 'chatList.emptyHintMobile' : 'chatList.emptyHint')}
      />
    </div>
  )
  const list = (
    <div ref={listboxRef} {...(canDrag ? agentDrop : {})} role="listbox" aria-label={t('chatList.listLabel')} aria-multiselectable={selection.active || undefined}
      {...(!mobile && selection.active ? selection.menuHandlers : {})}
      data-selecting={mobile && selection.active ? '' : undefined}
      onPointerMove={pointer.onPointerMove} onPointerLeave={pointer.onPointerLeave}
      data-phone-nav-clearance={mobile && !inSidebar ? '' : undefined}
      style={inSidebar ? SIDEBAR_LIST_STYLE : mobile ? MOBILE_LIST_SCROLL_STYLE : LIST_SCROLL_STYLE}>
      {/* #6158 列表行不再按 tab 卸载:聊天面在别的 tab 上由 MainLayout 隐藏而非卸载,行留着滚动位置才在。 */}
      {reading && (
        <div style={LOADING_STATE_STYLE}>
          <AwaitingNetwork>{t('common.loading')}</AwaitingNetwork>
        </div>
      )}

      {!hasSearchQuery && !selection.active && lead}

      {listReadFailed && !hasSearchQuery && (
        <ContactsSectionState status="error" isEmpty align="center" failed={t('panel.chatsUnread', { ns: 'contacts' })} onRetry={() => refreshChats()} />
      )}

      {!inSidebar && !lead && !filtering && !runningOnly && !reading && !listReadFailed && !hasSearchQuery && pinnedChats.length === 0 && normalChats.length === 0 && (
        newAccount && onOpenSessionCreate ? <PhoneFirstScreen onOpen={onOpenSessionCreate} usual={empty} /> : empty
      )}
      {!loadingChats && !listReadFailed && ((hasSearchQuery && pinnedChats.length === 0 && normalRows.length === 0) || (oneList && filtering && !hasSidebarLines && head.length === 0) || (mobile && (filtering || runningOnly) && !visibleChats.length)) && (
        <div style={NO_RESULTS_STYLE}>
          {t('chatList.noResults')}
        </div>
      )}

      {showWindow && (
        <div ref={windowRef} style={windowStyle}>
          {!!trayEnd && <div data-pinned-tray="" style={trayStyle} />}
          {lineWindow.getVirtualItems().map((item) => {
            const line = sidebarLines[item.index]!
            const flash = highlight?.has(sessionOf(line) ?? '')
            const style = lineStyle(item.start - windowMargin)
            if (flash) style.animationDuration = RESTORE_FLASH_MS + 'ms'
            return (
              <div key={item.key} data-index={item.index} data-restored-agent={flash || undefined} className={flash ? 'msg-src-flash' : undefined}
                data-tray-line={item.index === lastPin ? 'last' : undefined} ref={lineWindow.measureElement} style={style}>
                {line.row ? renderChatRow(line.row, line.join) : 'agentId' in line.task
                  ? <GroupSessionRow draggableAgent={canDrag && mine.has(line.task.agentId)} agent={line.task} selection={selection}
                    status={shownAgent.status(line.task.agentId, agentStatuses[line.task.agentId] ?? 'pending')}
                    focused={focusedChatId === item.key} focus={setFocusedChatId} navigate={navigateRow} />
                  : line.task.draw ? line.task.draw() : <TaskAgentRow draggableAgent={canDrag && mine.has(line.task.agentUserId ?? '')} agent={line.task} />}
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
  const selectionTitle = !selection.active ? null : mobile
    ? <PhoneSelectionHeader count={selection.selected.length} onCancel={selection.exit} onSelectAll={selection.selectAll} />
    : <ConversationSelectionHeader selection={selection} />
  const selectionActions = !selection.active || listAway ? null : mobile
    ? <PhoneConversationSelectionActions selectedIds={selection.selected} />
    : <ConversationSelectionBar selection={selection} groupAgents={grouped.selected} />
  const dialogs = (
    <>
      {selectionFoot ? createPortal(selectionActions, selectionFoot) : selectionActions}
      <Sheet open={showAddFriendModal} onClose={() => setShowAddFriendModal(false)} desktopWidth="360px" desktopMaxHeight="480px" ariaLabel={t('chatList.addContact')}>
        {showAddFriendModal ? <AddFriendContent onClose={() => setShowAddFriendModal(false)} /> : null}
      </Sheet>

      <CreateGroupChatSheet open={showGroupModal === true} onClose={() => setShowGroupModal(false)} onCreated={setShowGroupModal}
        onClosed={() => { if (typeof showGroupModal === 'string') { openCreatedGroup(showGroupModal); setShowGroupModal(false) } }} />
    </>
  )
  if (inSidebar) return <>{selectionHead ? createPortal(selectionTitle, selectionHead) : selectionTitle}{list}{dialogs}</>

  return (
    <Pane paneRole="nav" mobile={mobile} data-phone-root-list={mobile ? 'chats' : undefined} style={NAV_PANE_STYLE}>
      {mobile && !listAway && !showGroupModal && !showAddFriendModal && <PhoneHomeWarning />}
      {selectionTitle ?? <PaneHeader
        title={mobile ? <PhoneInboxTitle runningFilter={<PhoneRunningFilter count={running?.count ?? 0} pressed={runningOnly}
          onToggle={() => setRunningOnly(value => !value)} />} /> : tMain('shell.chats')}
        mobile={mobile}
        titleLevel={mobile ? 'page' : undefined}
        style={mobile ? undefined : NAV_HEADER_STYLE}
        actions={
          <>
            {mobile && <PhoneSearchButton />}
            <NotificationSlot part="toggle" />

            <DropdownMenu.Root
              open={showPlusMenu}
              modal={false}
              onOpenChange={(open, details) => {
                if (open) { plusPicked.current = false; setPlusKeyboard(details.event instanceof KeyboardEvent) }
                setShowPlusMenu(open)
              }}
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
              <DropdownMenu.Content
                className={mobile ? 'gg-phone-plus-menu' : undefined}
                data-testid={mobile ? 'phone-plus-menu' : undefined}
                data-keyboard-menu={mobile && plusKeyboard ? '' : undefined}
                onKeyDownCapture={mobile ? () => setPlusKeyboard(true) : undefined}
                aria-label={t('chatList.create')}
                side="bottom"
                align="end"
                sideOffset={mobile ? 12 : 4}
                onClick={() => { plusPicked.current = true }}
                finalFocus={() => !plusPicked.current}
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
            </DropdownMenu.Root>
          </>
        }
      />}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <NotificationListSwap active={chatsShown && !hidden}>
          {mobile && filtering && !selection.active && <FilterControls phone chipsOnly />}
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
  // The phone's list is a page of its own here, so Android Back leaves it as its own back pill does. `active` is off while a
  // conversation covers it: Back then belongs to that conversation.
  useBackLayer(() => setSidebarNotificationsOpen(false), useMobileShell() && open && active)
  return <>
    <div data-notification-original-list="" className="flex min-h-0 flex-1 flex-col" style={open ? RETAINED_SURFACE_HIDDEN_STYLE : undefined}>
      {children}
    </div>
    <NotificationSlot part="list" active={open && active} />
  </>
}
