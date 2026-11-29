// 会话页需要知道的对话摘要(gugu-dev#181):每个对话 id → { 有没有过消息, 叫什么 }。
//   · 有没有过消息:项目群里还没有消息时,项目块正中是文件夹卡和输入框;有了才是消息流。
//   · 叫什么:会话里「来自 X」那一句 —— 投递信封里只有群号(给 agent 寻址),人读群名。
//   · 是群还是私聊:块页签的右键菜单(私聊没有群公告)。
//   · 最后一句、话题从哪个对话开出来:⌘K 那个面板在会话页一次搜对话和话题(名字、最后一句),打开话题要先开它的源对话。
//   · 成员:内层侧栏(#2548)列一个群 / 项目里我的智能体 —— 我的会话里 agent 是这个对话成员的那些。
//   · 头像:内层侧栏头一行画这个群自己(群头像,没设就是成员拼图,同聊天列表那一行)。
//   · 通知档位:我的 agent 的名片 / 详情(第 16 版)里那一个开关和三档,和聊天列表那一行同一个设置。
//
// 壳那棵树知道每个对话(聊天列表那一份),会话页不知道:壳写、会话页读,同一个 window 对象 +
// 一个 window 事件(谁先起来都接得上)。两边都只 import 这一个文件,❌ 各写一份键名。
import { useSyncExternalStore } from 'react'
import { replaceEqualDeep } from '@tanstack/react-query'
import { memoizeByReference } from './memoizeByReference'

export type ChatSummary = {
  readonly historyClearedAt?: string
  readonly peerUserId?: string | null
  readonly firstUnreadMessageId?: string | null
  readonly alias?: string | null
  readonly publicId?: number
  readonly unreadCount: number
  readonly isMarkedUnread: boolean
  /** 置顶 in the chat list (chat.is_pinned). */
  readonly pinned?: boolean
  readonly hasMessages: boolean
  readonly name: string | null
  readonly kind: string | null
  readonly lastMessagePreview: string | null
  /** 话题从哪个对话开出来;别的 = null。 */
  readonly sourceChatId: string | null
  /** 成员(chat.member_user_ids);列表行没带成员的对话 = 空。 */
  readonly memberUserIds: readonly string[]
  /** 群自己设的头像(chat.avatar);没设 = null。 */
  readonly avatar: string | null
  /** 这个对话的通知档位(chat.notification_level;没设 = 'all')。 */
  readonly notificationLevel: 'all' | 'important' | 'none'
}

const KEY = '__GUGU_CHAT_SUMMARIES__'
const EVENT = 'gugu:chat-summaries'
const NAMES_EVENT = 'gugu:chat-names'
const NAMES_VERSION_KEY = '__GUGU_CHAT_NAMES_VERSION__'
const RESTORED_KEY = '__GUGU_CHAT_LIST_RESTORED__'

type Summaries = ReadonlyMap<string, ChatSummary>
type SummarySource = {
  conversation_cleared_at?: string | null; peer_user_id?: string | null; unread_locator?: { message_id: string | null } | null; id: string; kind: string; unread_count: number; is_marked_unread?: boolean; is_pinned?: boolean; name?: string | null; alias?: string | null; public_id?: number | null; last_message_at?: string | null; last_message_preview?: string | null; source_chat_id?: string | null; member_user_ids?: readonly string[] | null; avatar?: string | null; notification_level?: 'all' | 'important' | 'none' | null
}
const summaryOf = memoizeByReference((chat: SummarySource, name: string | null | undefined): ChatSummary =>
  replaceEqualDeep(read()?.get(chat.id), {
    ...(chat.conversation_cleared_at ? { historyClearedAt: chat.conversation_cleared_at } : {}),
    ...(chat.alias ? { alias: chat.alias } : {}),
    ...(typeof chat.public_id === 'number' && Number.isSafeInteger(chat.public_id) && chat.public_id > 0 ? { publicId: chat.public_id } : {}),
    peerUserId: chat.peer_user_id ?? null,
    firstUnreadMessageId: chat.unread_locator?.message_id ?? null,
    unreadCount: chat.unread_count,
    isMarkedUnread: chat.is_marked_unread === true,
    pinned: chat.is_pinned === true,
    hasMessages: Boolean(chat.last_message_at),
    name: name || null,
    kind: chat.kind,
    lastMessagePreview: chat.last_message_preview || null,
    sourceChatId: chat.source_chat_id || null,
    memberUserIds: chat.member_user_ids ?? [],
    avatar: chat.avatar || null,
    notificationLevel: chat.notification_level ?? 'all',
  }))

// Topics opened while only seeing them (lib/visibleTopicRows): no list row, yet the session page draws them as any chat.
const unlisted = new Map<string, SummarySource>()
let listed: { chats: readonly SummarySource[]; nameOf?: (chat: SummarySource) => string | null | undefined } = { chats: [] }

/** 壳:聊天列表那一份(整份替换;没变不通知)。 */
export function publishChatSummaries<T extends SummarySource>(chats: readonly T[], nameOf?: (chat: T) => string | null | undefined): void {
  listed = { chats, nameOf: nameOf as typeof listed.nameOf }
  const current = read()
  const next = new Map<string, ChatSummary>(chats.map(chat => [chat.id, summaryOf(chat, nameOf?.(chat) ?? chat.name)]))
  for (const [id, chat] of unlisted) if (!next.has(id)) next.set(id, summaryOf(chat, chat.name))
  if (current && current.size === next.size && [...next].every(([id, summary]) => current.get(id) === summary)) return
  const namesChanged = !current || current.size !== next.size || [...next].some(([id, summary]) => {
    const was = current.get(id)
    if (was === summary) return false
    return !was || was.name !== summary.name || was.alias !== summary.alias || was.publicId !== summary.publicId || was.kind !== summary.kind || was.peerUserId !== summary.peerUserId
  })
  ;(window as unknown as Record<string, unknown>)[KEY] = next
  window.dispatchEvent(new Event(EVENT))
  if (namesChanged) {
    (window as unknown as Record<string, unknown>)[NAMES_VERSION_KEY] = chatNamesVersion() + 1
    window.dispatchEvent(new Event(NAMES_EVENT))
  }
}

/** 壳:a topic you can see but have not joined, opened: summarized with the list until the list itself has it. */
export function publishUnlistedChat(chat: SummarySource): void {
  unlisted.set(chat.id, chat)
  publishChatSummaries(listed.chats, listed.nameOf)
}

/**
 * The account's stored list has been read: painted from local rows, found empty, or failed. The session tree's first
 * draw waits for this (local only, like the view state it restores), so it never draws "no conversations" for a list
 * that was simply not read yet. On window, as the summaries are.
 */
function listRestored(): { promise: Promise<void>; settle: () => void } {
  const host = window as unknown as Record<string, { promise: Promise<void>; settle: () => void } | undefined>
  return host[RESTORED_KEY] ??= (() => { let settle!: () => void; return { promise: new Promise<void>((resolve) => { settle = resolve }), settle } })()
}
/** 壳:存着的那份列表读过了(先发布摘要,再调这个)。 */
export const markChatListRestored = (): void => listRestored().settle()
/** 会话页:启动时等它。 */
export const chatListRestored = (): Promise<void> => listRestored().promise

/** Changes with what `subscribeChatNames` announces, for a render that reads names as it draws. On window, as the summaries are. */
export function chatNamesVersion(): number {
  return ((window as unknown as Record<string, unknown>)[NAMES_VERSION_KEY] as number | undefined) ?? 0
}

function read(): Summaries | null {
  return ((window as unknown as Record<string, unknown>)[KEY] as Summaries | undefined) ?? null
}

/** 会话页(不在渲染里):壳那份全部对话(属于我的每一个);壳还没读成过 = null。 */
export const readChatSummaries = read

/** A message_send address can be a UUID or a public number; resolve it using the signed-in chat list. */
export function resolveChatId(address: string): string | null {
  const summaries = read()
  if (summaries?.has(address)) return address
  if (address.startsWith('user:')) {
    const userId = address.slice(5)
    for (const [id, summary] of summaries ?? []) if (summary.kind === 'dm' && summary.peerUserId === userId) return id
    return null
  }
  if (!/^[1-9]\d*$/.test(address)) return null
  const publicId = Number(address)
  if (!Number.isSafeInteger(publicId)) return null
  for (const [id, summary] of summaries ?? []) if (summary.publicId === publicId) return id
  return null
}

const PIN_KEY = '__GUGU_CHAT_PIN__'
type PinChat = (chatId: string, pinned: boolean) => Promise<void>

/** 壳:登记聊天列表的「置顶」(同聊天列表那一行的那一个),会话页的页签按 agent 那一行置顶时调它。 */
export function registerChatPin(pin: PinChat | null): void {
  (window as unknown as Record<string, unknown>)[PIN_KEY] = pin
}

/** 会话页:置顶 / 取消置顶聊天列表里的这一行;壳还没登记 = 响亮失败。 */
export function pinChatRow(chatId: string, pinned: boolean): Promise<void> {
  const pin = (window as unknown as Record<string, PinChat | null | undefined>)[PIN_KEY]
  if (!pin) return Promise.reject(new Error('The chat list is not ready to pin this conversation'))
  return pin(chatId, pinned)
}

const NOTIFICATION_KEY = '__GUGU_CHAT_NOTIFICATION_LEVEL__'
type SetNotificationLevel = (chatId: string, level: ChatSummary['notificationLevel']) => Promise<void>

/** 壳:登记聊天列表的「通知档位」(同聊天列表那一行、对话详情里那一个)。 */
export function registerChatNotificationLevel(set: SetNotificationLevel | null): void {
  (window as unknown as Record<string, unknown>)[NOTIFICATION_KEY] = set
}

/** 会话页:改聊天列表里这一行的通知档位;壳还没登记 = 响亮失败。 */
export function setChatRowNotificationLevel(chatId: string, level: ChatSummary['notificationLevel']): Promise<void> {
  const set = (window as unknown as Record<string, SetNotificationLevel | null | undefined>)[NOTIFICATION_KEY]
  if (!set) return Promise.reject(new Error('The chat list is not ready to change this conversation\'s notifications'))
  return set(chatId, level)
}

/** 会话页:我的这个 agent 在聊天列表里那一行(和它的私聊)。 */
export function agentChatOf(agentUserId: string): { chatId: string; summary: ChatSummary } | null {
  for (const [chatId, summary] of read() ?? []) if ((summary.kind === 'dm' || summary.kind === 'ai') && summary.peerUserId === agentUserId) return { chatId, summary }
  return null
}

/** 会话页:壳那边的对话变了(有了消息、改了名)。 */
export function subscribeChatSummaries(listener: () => void): () => void {
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}

/** Transcript names depend on names and address resolution, not unread counts or previews. */
export function subscribeChatNames(listener: () => void): () => void {
  window.addEventListener(NAMES_EVENT, listener)
  return () => window.removeEventListener(NAMES_EVENT, listener)
}

/** 会话页(不在渲染里):这个对话的摘要;壳还没告诉过 = null,壳的列表里没有它 = 没有过消息、不知道名字。 */
export function readChatSummary(chatId: string): ChatSummary | null {
  const summaries = read()
  return summaries ? (summaries.get(chatId) ?? { unreadCount: 0, isMarkedUnread: false, hasMessages: false, name: null, kind: null, lastMessagePreview: null, sourceChatId: null, memberUserIds: [], avatar: null, notificationLevel: 'all' }) : null
}

/** 会话页:这个对话有没有过消息;壳还没告诉过 = null(还不知道,❌ 当成没有)。 */
export function useChatHasMessages(chatId: string | undefined): boolean | null {
  return useSyncExternalStore(subscribeChatSummaries, () => (chatId ? (readChatSummary(chatId)?.hasMessages ?? null) : null), () => null)
}

/** 会话页:壳那边全部对话的摘要(⌘K 面板搜对话和话题);壳还没告诉过 = 空。 */
export function useChatSummaries(): Summaries {
  return useSyncExternalStore(subscribeChatSummaries, () => read() ?? NO_SUMMARIES, () => NO_SUMMARIES)
}

const NO_SUMMARIES: Summaries = new Map()

/** 只订阅从摘要里算出来的一个值(select 要返回原始值或稳定引用):值不变,别的对话来消息也不重渲。 */
export function useChatSummariesSelect<T>(select: (summaries: Summaries) => T): T {
  return useSyncExternalStore(subscribeChatSummaries, () => select(read() ?? NO_SUMMARIES), () => select(NO_SUMMARIES))
}

export type ContactSummary = { id: string; name: string }
const CONTACT_KEY = '__GUGU_CONTACT_SUMMARIES__'
const NO_CONTACTS: readonly ContactSummary[] = []
export function publishContactSummaries(contacts: readonly ContactSummary[]): void {
  (window as unknown as Record<string, unknown>)[CONTACT_KEY] = contacts
  window.dispatchEvent(new Event(EVENT))
}
export function useContactSummaries(): readonly ContactSummary[] {
  return useSyncExternalStore(subscribeChatSummaries,
    () => (window as unknown as Record<string, unknown>)[CONTACT_KEY] as readonly ContactSummary[] ?? NO_CONTACTS,
    () => NO_CONTACTS)
}
