// gugu-dev#181 会话页侧栏里的「对话」:列表本身由壳画进 `chat-list` 那一格(components/ChatListSlotHost.tsx),
// 这里是两棵树之间剩下的两样东西,各一个 window 对象 + 一个 window 事件(谁先起来都接得上,形制同 chatSummariesBridge):
//   · 壳 → 会话页:列表里有哪些群。
//   · 会话页 → 壳:侧栏此刻在看什么 —— 搜索框里的字(一个框搜两边)、正看着的那块对话(那一行高亮)、拼在一屏的几组
//     (同一组的几行并在一处,同「项目」那边,lib/sidebarJoinedGroups)。
// 两边都只 import 这一个文件,❌ 各写一份键名。
import { readWindowPublication as read, writeWindowPublication as write } from '../windowPublication';
import { subscribeWindowSignal } from '../windowSignal';
import { useSyncExternalStore, type ReactNode } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { chatActivityAt } from '@gugu/core/shared/ui/chatModels'
import type { JoinedGroup } from '../sidebarJoinedGroups'

/** 会话页侧栏「对话」那一格在 lib/shellSlots 里的键:会话页登记,壳的 components/ChatListSlotHost.tsx 往里画。 */
export const CHAT_LIST_SLOT_KEY = 'chat-list'
export const CHAT_SELECTION_HEAD = 'chat-selection-head'
export const CHAT_SELECTION_FOOT = 'chat-selection-foot'

type SidebarChatSignals = {
  /** #2569 the group chats the chat list has; null = the list has not loaded yet. */
  readonly listedGroups: ReadonlySet<string> | null
  /** 群引导「群导览」重走:最近有动静的那个群(会话列表的排序键 chatActivityAt);null = 没有群或列表还没读完。 */
  readonly latestGroup: string | null
}

type SidebarChatView = {
  readonly focusedChatId: string | null
  /** 拼在一屏的几组(这屏那一组和收起来的那些):「对话」里同一组的几行并在一处。 */
  readonly groups: readonly JoinedGroup[]
  /** 并排着的几块各装的什么(blockKey;一块时为空,screen-layout `splitKeys`):壳画的行据此给「取消并排」。 */
  readonly split?: readonly string[]
  /** Agent ids whose workspace failure is already shown on an open page. */
  readonly explainedErrors?: readonly string[]
  /**
   * #2548 the task page's desktop sidebar (one list) is mounted and published this view. The phone never mounts it, so
   * absent = the phone: shared components (chat list, composer verbs, the rail's 消息) read this to tell, never settings.
   */
  readonly oneList?: boolean
}

/**
 * #2548 固定到左侧栏: an agent of mine that lives in a group, pinned to the top of the one list.
 * 会话页 → 壳: the task page knows my sessions and where their agents live; the shell draws the agent's DM row.
 */
export type SidebarPinnedAgent = {
  readonly agentUserId: string
  /** The pinned session: 取消固定到左侧栏 writes it. */
  readonly sessionId: string
  /** Where the agent lives (the group): its row says so, and clicking it opens that. */
  readonly projectId: string
  readonly home: { readonly kind: 'group'; readonly name: string; readonly chatId: string } | null
}

/**
 * gugu-dev#2304 a task the task page just created whose agent has no conversation in the chat list yet.
 * 会话页 → 壳: the task page knows the task; the chat list draws its row where the agent's conversation will land, by
 * the order it keeps for every row (sidebarFreshLines), so the row never moves when that conversation takes its place.
 */
export type SidebarFreshAgent = {
  readonly sessionId: string
  /** null until the host has minted the agent's identity (provisioning), and while it is not on this computer's roster. */
  readonly agentUserId: string | null
  /** The task's name, shown until the identity directory has the agent. */
  readonly title: string
  /** When it was created (ms): placed by it as a conversation is by its activity. */
  readonly time: number
  /** Its page is the one on screen. Data, ❌ a predicate: the chat list draws it, and its tree observes nothing here. */
  readonly lit: boolean
  /** `beside`: a Ctrl/Cmd-click, as a conversation row's (ChatRow). */
  readonly open: (beside?: boolean) => void
  /** Its right-click menu, drawn at a point: the one every other row without a conversation has. */
  readonly menu: (at: { x: number; y: number }, onClose: () => void) => ReactNode
}

const SIGNALS_KEY = '__GUGU_SIDEBAR_CHAT_SIGNALS__'
const SIGNALS_EVENT = 'gugu:sidebar-chat-signals'
const VIEW_KEY = '__GUGU_SIDEBAR_CHAT_VIEW__'
const VIEW_EVENT = 'gugu:sidebar-chat-view'
const NOTIFICATIONS_KEY = '__GUGU_SIDEBAR_NOTIFICATIONS_OPEN__'
const NOTIFICATIONS_EVENT = 'gugu:sidebar-notifications-open'
const PINNED_AGENTS_KEY = '__GUGU_SIDEBAR_PINNED_AGENTS__'
const PINNED_AGENTS_EVENT = 'gugu:sidebar-pinned-agents'
const ROOM_AGENT_ACTIVITY_KEY = '__GUGU_SIDEBAR_ROOM_AGENT_ACTIVITY__'
const ROOM_AGENT_ACTIVITY_EVENT = 'gugu:sidebar-room-agent-activity'
const FRESH_AGENTS_KEY = '__GUGU_SIDEBAR_FRESH_AGENTS__'
const FRESH_AGENTS_EVENT = 'gugu:sidebar-fresh-agents'
const TOUR_KEY = '__GUGU_TOUR_ON_SCREEN__'
const TOUR_EVENT = 'gugu:tour-on-screen'

/** 壳:从聊天列表那一份算出列表里有哪些群。 */
export function sidebarChatSignals(chats: readonly ChatItem[], loaded = true): SidebarChatSignals {
  return {
    listedGroups: loaded ? new Set(chats.flatMap((chat) => (chat.kind === 'group' ? [chat.id] : []))) : null,
    latestGroup: loaded ? latestGroupOf(chats) : null,
  }
}

function latestGroupOf(chats: readonly ChatItem[]): string | null {
  let latest: ChatItem | null = null
  for (const chat of chats) if (chat.kind === 'group' && (!latest || chatActivityAt(chat) > chatActivityAt(latest))) latest = chat
  return latest?.id ?? null
}

const NO_VIEW: SidebarChatView = { focusedChatId: null, groups: [] }

const subscribeTo = (event: string) => (listener: () => void) => subscribeWindowSignal(event, listener)

// The two renderer roots share a window. Opening even the already selected row reveals the workspace.
// Filtering, focusing, selecting for bulk actions and receiving messages leave the current surface alone.
const SIDEBAR_ENTRY = 'gugu:sidebar-entry'
export const subscribeSidebarEntry = subscribeTo(SIDEBAR_ENTRY)
export function enterFromSidebar(): void {
  window.dispatchEvent(new Event(SIDEBAR_ENTRY))
}

export const SIDEBAR_CONVERSATION_TYPES = ['group', 'agent', 'human'] as const
export const SIDEBAR_MESSAGE_FILTERS = ['mentions', 'unread'] as const
export type SidebarFilter = (typeof SIDEBAR_CONVERSATION_TYPES)[number] | (typeof SIDEBAR_MESSAGE_FILTERS)[number]
const NO_FILTERS: readonly SidebarFilter[] = []
const FILTERS_KEY = '__GUGU_SIDEBAR_SELECTED_FILTERS__'
const FILTERS_EVENT = 'gugu:sidebar-filters'
const readFilters = () => read<readonly SidebarFilter[]>(FILTERS_KEY) ?? NO_FILTERS
const subscribeFilters = subscribeTo(FILTERS_EVENT)
export const useSidebarFilters = () => useSyncExternalStore(subscribeFilters, readFilters, () => NO_FILTERS)

export function toggleSidebarFilter(filter: SidebarFilter) {
  const current = readFilters()
  const selected = current.includes(filter) ? current.filter(value => value !== filter) : [...current, filter]
  if (filter === 'agent') setSidebarBirthGroup(null)
  write(FILTERS_KEY, FILTERS_EVENT, selected)
}

/** Filtered desktop sessions, published by the same tree as sidebar pins. Never a synthetic ChatItem. */
export type SidebarGroupAgent = {
  readonly agentId: string
  readonly sessionId: string
  readonly home: { chatId: string; name: string }
  readonly time: number
  readonly title: string
  readonly lit: boolean
  readonly unread: boolean
  readonly open: (beside?: boolean) => void
  readonly openWindow?: () => void
}

const GROUP_AGENTS_KEY = '__GUGU_SIDEBAR_GROUP_AGENTS__'
const GROUP_AGENTS_EVENT = 'gugu:sidebar-group-agents'
const subscribeGroupAgents = subscribeTo(GROUP_AGENTS_EVENT)
const NO_GROUP_AGENTS: readonly SidebarGroupAgent[] = []
export const readSidebarGroupAgents = () => read<readonly SidebarGroupAgent[]>(GROUP_AGENTS_KEY) ?? NO_GROUP_AGENTS
export function publishSidebarGroupAgents(agents: readonly SidebarGroupAgent[]) {
  write(GROUP_AGENTS_KEY, GROUP_AGENTS_EVENT, agents)
}
export const useSidebarGroupAgents = () => useSyncExternalStore(subscribeGroupAgents, readSidebarGroupAgents, () => NO_GROUP_AGENTS)

const BIRTH_GROUP_KEY = '__GUGU_SIDEBAR_BIRTH_GROUP__'
const BIRTH_GROUP_EVENT = 'gugu:sidebar-birth-group'
const subscribeBirthGroup = subscribeTo(BIRTH_GROUP_EVENT)
const readBirthGroup = () => read<string>(BIRTH_GROUP_KEY) ?? null
export const useSidebarBirthGroup = () => useSyncExternalStore(subscribeBirthGroup, readBirthGroup, () => null)
export const setSidebarBirthGroup = (id: string | null) => write(BIRTH_GROUP_KEY, BIRTH_GROUP_EVENT, id)

const subscribeSignals = subscribeTo(SIGNALS_EVENT)
const subscribeView = subscribeTo(VIEW_EVENT)
const subscribeNotifications = subscribeTo(NOTIFICATIONS_EVENT)
const subscribePinnedAgents = subscribeTo(PINNED_AGENTS_EVENT)
const NO_PINNED_AGENTS: readonly SidebarPinnedAgent[] = []

/** Whether the bell's notifications are open (the desktop's popover, the phone's list), one ephemeral choice across the shell
 * and workspace roots; layout settings stay separate. */
export function setSidebarNotificationsOpen(open: boolean): void {
  if ((read<boolean>(NOTIFICATIONS_KEY) ?? false) === open) return
  write(NOTIFICATIONS_KEY, NOTIFICATIONS_EVENT, open)
}

/** The same value, read without subscribing: for an event handler that only checks it when the event comes. */
export function readSidebarNotificationsOpen(): boolean {
  return read<boolean>(NOTIFICATIONS_KEY) ?? false
}

export function useSidebarNotificationsOpen(): boolean {
  return useSyncExternalStore(subscribeNotifications, readSidebarNotificationsOpen, () => false)
}

const subscribeTour = subscribeTo(TOUR_EVENT)

/** 壳:功能导览或群引导正在屏幕上(#2548:侧栏的提示这时让开,❌ 两个气泡同时出来)。两个导览不同时出,一个开关够用。 */
export function setTourOnScreen(onScreen: boolean): void {
  if ((read<boolean>(TOUR_KEY) ?? false) === onScreen) return
  write(TOUR_KEY, TOUR_EVENT, onScreen)
}

export function useTourOnScreen(): boolean {
  return useSyncExternalStore(subscribeTour, () => read<boolean>(TOUR_KEY) ?? false, () => false)
}

function sameIds(current: ReadonlySet<string> | null, next: ReadonlySet<string> | null): boolean {
  if (current === null || next === null) return current === next
  return current.size === next.size && [...next].every((id) => current.has(id))
}

/** 壳:整份替换;没变不通知。 */
export function publishSidebarChatSignals(next: SidebarChatSignals): void {
  const current = read<SidebarChatSignals>(SIGNALS_KEY)
  if (
    current &&
    sameIds(current.listedGroups, next.listedGroups) &&
    current.latestGroup === next.latestGroup
  ) return
  write(SIGNALS_KEY, SIGNALS_EVENT, next)
}

/** 会话页,在 React 之外(#2569 示例让位给它变成的项目那一下):此刻这一份;壳还没告诉过 = null。 */
export function readSidebarChatSignals(): SidebarChatSignals | null {
  return read<SidebarChatSignals>(SIGNALS_KEY)
}

/** 会话页,在 React 之外:壳每换一份就同步叫一次(叫的那一刻,侧栏还没按新的这一份重画)。 */
export function subscribeSidebarChatSignals(listener: () => void): () => void {
  return subscribeSignals(listener)
}

/** 会话页:壳还没告诉过 = null(还不知道,页签上先不挂数)。 */
export function useSidebarChatSignals(): SidebarChatSignals | null {
  return useSyncExternalStore(subscribeSignals, () => read<SidebarChatSignals>(SIGNALS_KEY), () => null)
}

/** 会话页:侧栏在看什么;没变不通知。 */
export function publishSidebarChatView(next: SidebarChatView): void {
  const current = read<SidebarChatView>(VIEW_KEY)
  if (
    current &&
    current.focusedChatId === next.focusedChatId &&
    JSON.stringify(current.explainedErrors ?? []) === JSON.stringify(next.explainedErrors ?? []) &&
    JSON.stringify(current.groups) === JSON.stringify(next.groups) &&
    JSON.stringify(current.split ?? []) === JSON.stringify(next.split ?? []) &&
    (current.oneList ?? false) === (next.oneList ?? false)
  ) return
  write(VIEW_KEY, VIEW_EVENT, next)
}

/** 壳:会话页还没说过 = 没看着哪条对话。 */
export function useSidebarChatView(): SidebarChatView {
  return useSyncExternalStore(subscribeView, () => read<SidebarChatView>(VIEW_KEY) ?? NO_VIEW, () => NO_VIEW)
}

/** 会话页:the agents pinned to the one list, in display order (整份替换;没变不通知). */
export function publishSidebarPinnedAgents(next: readonly SidebarPinnedAgent[]): void {
  const current = read<readonly SidebarPinnedAgent[]>(PINNED_AGENTS_KEY)
  if (current && JSON.stringify(current) === JSON.stringify(next)) return
  write(PINNED_AGENTS_KEY, PINNED_AGENTS_EVENT, next)
}

/** 壳:the agents pinned to the one list, in display order; the task page has not said yet = none. */
export function useSidebarPinnedAgents(): readonly SidebarPinnedAgent[] {
  return useSyncExternalStore(subscribePinnedAgents, () => read<readonly SidebarPinnedAgent[]>(PINNED_AGENTS_KEY) ?? NO_PINNED_AGENTS, () => NO_PINNED_AGENTS)
}

const subscribeRoomAgentActivity = subscribeTo(ROOM_AGENT_ACTIVITY_EVENT)
const NO_ROOM_AGENT_ACTIVITY: Readonly<Record<string, number>> = {}

/**
 * 会话页 → 壳: the last turn (ms) of my agents living in each group, by its chat id — the agents its inner
 * column lists (myAgentsInChat). A turn with one of them is activity of that row, so the list sorts the row by it too.
 */
export function publishSidebarRoomAgentActivity(next: Readonly<Record<string, number>>): void {
  const current = read<Readonly<Record<string, number>>>(ROOM_AGENT_ACTIVITY_KEY)
  if (current && JSON.stringify(current) === JSON.stringify(next)) return
  write(ROOM_AGENT_ACTIVITY_KEY, ROOM_AGENT_ACTIVITY_EVENT, next)
}

/** 壳: the same, by chat id; the task page has not said yet (or never mounts, the phone) = none. */
export function useSidebarRoomAgentActivity(): Readonly<Record<string, number>> {
  return useSyncExternalStore(subscribeRoomAgentActivity, () => read<Readonly<Record<string, number>>>(ROOM_AGENT_ACTIVITY_KEY) ?? NO_ROOM_AGENT_ACTIVITY, () => NO_ROOM_AGENT_ACTIVITY)
}

const subscribeFreshAgents = subscribeTo(FRESH_AGENTS_EVENT)
const NO_FRESH_AGENTS: readonly SidebarFreshAgent[] = []
const freshKey = (agents: readonly SidebarFreshAgent[]) => agents.map((agent) => `${agent.sessionId}:${agent.agentUserId ?? ''}:${agent.time}:${agent.lit}:${agent.title}`).join(',')

/** 会话页:the tasks just created whose agents have no conversation yet (整份替换;没变不通知). */
export function publishSidebarFreshAgents(next: readonly SidebarFreshAgent[]): void {
  const current = read<readonly SidebarFreshAgent[]>(FRESH_AGENTS_KEY) ?? NO_FRESH_AGENTS
  if (freshKey(current) === freshKey(next)) return
  write(FRESH_AGENTS_KEY, FRESH_AGENTS_EVENT, next)
}

/** 壳:those tasks; the task page has not said yet = none. */
export function readSidebarFreshAgents(): readonly SidebarFreshAgent[] {
  return read<readonly SidebarFreshAgent[]>(FRESH_AGENTS_KEY) ?? NO_FRESH_AGENTS
}

export function useSidebarFreshAgents(): readonly SidebarFreshAgent[] {
  return useSyncExternalStore(subscribeFreshAgents, readSidebarFreshAgents, () => NO_FRESH_AGENTS)
}

const ONE_LIST_NEIGHBOUR_KEY = '__GUGU_SIDEBAR_ONE_LIST_NEIGHBOUR__'

/**
 * #2548 壳 → 会话页: the one list's rows are the chat list's, and so is their keyboard order (⌘↑/⌘↓). ⌃X⌃X on the task page
 * archives the open task, then moves on as the old sidebar did: to the row after the lit one (the one before it at the
 * end), opened as ⌘↓ opens it. The chat list installs this while it is the one list. Returns the uninstall.
 */
export function installOneListNeighbour(open: () => boolean): () => void {
  const target = window as unknown as Record<string, unknown>
  target[ONE_LIST_NEIGHBOUR_KEY] = open
  return () => {
    if (target[ONE_LIST_NEIGHBOUR_KEY] === open) delete target[ONE_LIST_NEIGHBOUR_KEY]
  }
}

/** 会话页: open the one list's row next to the lit one; false = there is none (no other row, no lit row, no one list). */
export function openOneListNeighbour(): boolean {
  return read<() => boolean>(ONE_LIST_NEIGHBOUR_KEY)?.() ?? false
}

/**
 * #2548 会话页 → 壳: the one list's rows that are not the chat list's: the pinned agents above it (`head`) and the tasks
 * without an agent and the sample after it (`tail`), in the order drawn. With the chat list's rows between them they are
 * the one list's order, the one ⌘↑/⌘↓ and ⌘1–9 walk; each row opens and lights itself as its click does.
 */
export type OneListEndRow = { readonly id: string; readonly lit: () => boolean; readonly open: () => void }
type OneListEnds = { readonly head: readonly OneListEndRow[]; readonly tail: readonly OneListEndRow[] }
const ONE_LIST_ENDS_KEY = '__GUGU_SIDEBAR_ONE_LIST_ENDS__'
const ONE_LIST_ENDS_EVENT = 'gugu:sidebar-one-list-ends'
const NO_ENDS: OneListEnds = { head: [], tail: [] }
const subscribeOneListEnds = subscribeTo(ONE_LIST_ENDS_EVENT)

export function publishOneListEnds(ends: OneListEnds | null): void {
  write(ONE_LIST_ENDS_KEY, ONE_LIST_ENDS_EVENT, ends)
}

export function readOneListEnds(): OneListEnds {
  return read<OneListEnds>(ONE_LIST_ENDS_KEY) ?? NO_ENDS
}

export const useOneListEnds = () => useSyncExternalStore(subscribeOneListEnds, readOneListEnds, () => NO_ENDS)

export type ShellChatDialog = 'create-group' | 'add-contact'
export type ShellChatAction = ShellChatDialog | { kind: 'mark-read'; chatId: string }

const ACTION_KEY = '__GUGU_SIDEBAR_CHAT_ACTION__'
const ACTION_EVENT = 'gugu:sidebar-chat-action'

/**
 * 会话页:新建群聊 / 添加联系人(侧栏「对话」页那两行、⌘K 面板)。弹窗是侧栏里那份对话列表的,那份列表此刻可能还没挂上
 * (人在「项目」页):请求先存着,列表挂上或收到通知时取走 —— ❌ 发一个没人听的事件就丢了。
 */
export function requestShellChatAction(action: ShellChatAction): void {
  write(ACTION_KEY, ACTION_EVENT, action)
}

/** 壳:取走一个还没办、归自己办的请求(侧栏那份对话列表办弹窗);取一次就没了。 */
export function takeShellChatAction<A extends ShellChatAction>(mine: (action: ShellChatAction) => action is A): A | null {
  const action = read<ShellChatAction>(ACTION_KEY)
  if (!action || !mine(action)) return null
  ;(window as unknown as Record<string, unknown>)[ACTION_KEY] = null
  return action
}

export const subscribeShellChatActions = subscribeTo(ACTION_EVENT)
