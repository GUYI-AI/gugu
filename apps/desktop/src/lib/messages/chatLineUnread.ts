import type { ChatItem } from '@gugu/core/shared/types/chat'
import { chatAttention, chatHasUnread } from '@gugu/core/shared/ui/chatModels'

/** An avatar's count; past three digits it no longer fits the face. */
export const unreadLabel = (count: number) => count > 999 ? '…' : count

/** What a line's mark reads of a conversation: the chat list's own rows, or the session page's summaries of them (summaryLineRow). */
export type LineRow = Pick<ChatItem, 'id' | 'kind' | 'source_chat_id' | 'first_unread' | 'calls' | 'is_muted' | 'hidden'>

/**
 * 一段对话一行:话题的数并进它的来源行(手机消息列表、桌面一个列表同一个并法,❌ 各写一份)。
 * 每条会话记几由调用方从 chatAttention 里挑;没有来源的话题不记(列表里没有那一行)。并的时候不看搜索与沉降。
 */
function chatLineCounts<T extends LineRow>(chats: readonly T[], count: (chat: T) => number): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  for (const chat of chats) {
    const source = chat.kind === 'topic' ? chat.source_chat_id : chat.id
    if (source) counts.set(source, (counts.get(source) ?? 0) + count(chat))
  }
  return counts
}

/**
 * 会话行头像右上角的红数字(AvatarUnread)= 叫到你的(chatAttention.callsYou):点名你、@所有人、回复你说的,
 * 群这一行是主聊天里的加上它的话题里的;私聊每一条都算。桌面、手机、通讯录、内层栏的群头同一个口径(owner 11-24、12-18)。
 */
export function chatLineCalls(chats: readonly LineRow[]): ReadonlyMap<string, number> {
  return chatLineCounts(chats, (chat) => chatAttention(chat).callsYou)
}

/**
 * 手动未读只改变列表提示和未读筛选。红数字之外的新消息另行提示(桌面灰色数字,手机小灰点):这一行自己(主聊天,含回复串)有未读、却没有叫到你。
 * 话题里没叫到你的不点亮来源行(owner 10-28,同手机行与项目行);它们在内层栏话题那一行上显示。
 */
export function chatLineNews(chat: Pick<ChatItem, 'first_unread' | 'calls' | 'marked_unread'>, calls: number): boolean {
  return calls === 0 && (chat.marked_unread === true || chatHasUnread(chat))
}

/**
 * Parent rows roll up their topic calls. Sequence numbers are local to a stream,
 * so compare the server creation time across streams and use the ID to break ties.
 */
export function latestLineCalls(chats: readonly ChatItem[]) {
  const latest = new Map<string, NonNullable<ChatItem['latest_call']>>()
  for (const chat of chats) {
    const id = chat.kind === 'topic' ? chat.source_chat_id : chat.id
    const call = chat.latest_call
    if (!id || !call || chat.calls === 0 || call.seq <= chat.last_read_seq) continue
    const prior = latest.get(id)
    if (!prior || (prior.chat_id === call.chat_id ? call.seq > prior.seq
      : Date.parse(call.created_at) > Date.parse(prior.created_at) ||
        (Date.parse(call.created_at) === Date.parse(prior.created_at) && call.message_id > prior.message_id))) latest.set(id, call)
  }
  return latest
}

/** Keyboard navigation's unread rows. Muting only silences notifications. */
export function chatLineIsUnread(chat: Pick<ChatItem, 'first_unread' | 'calls' | 'marked_unread'>, calls: number): boolean {
  return calls > 0 || chatLineNews(chat, calls)
}

export type NativeAgentChat = ChatItem & { nativeOwnerNotificationUnreadCount?: number }

/** Explicit calls exclude ordinary incoming direct messages, including when rolling up a topic onto its room. */
export function chatLinesWithExplicitCalls(chats: readonly NativeAgentChat[]): ReadonlySet<string> {
  const lines = new Set<string>()
  for (const chat of chats) {
    const line = chat.kind === 'topic' ? chat.source_chat_id : chat.id
    if (line && !chat.hidden && (chat.first_call || chat.nativeOwnerNotificationUnreadCount)) lines.add(line)
  }
  return lines
}
