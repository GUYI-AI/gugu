import type { ChatItem, TopicSummary } from '@gugu/core/shared/types/chat'
import { chatAttention, compareAskingYouFirst, compareByRecentActivity, compareChatsByActivityDesc } from '@gugu/core/shared/ui/chatModels'
import { chatLineNews } from '@/lib/chatLineUnread'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import type { TopicMenuRowModel } from '@/components/chat/GroupTopicsRows'

/**
 * The phone's topic rows: every topic the group lists, also one the reader can see and has not joined (no chat-list row,
 * so no marks and no menu of its own). The desktop menu's order: calling you first, then by activity; the ones without a
 * row after them, as the group lists them.
 */
export function phoneTopicRows(topics: readonly TopicSummary[], chats: readonly ChatItem[]): TopicMenuRowModel[] {
  const byId = new Map(chats.map(chat => [chat.id, chat]))
  const rows = topics.map(topic => ({ id: topic.chat_id, name: topic.name, chat: byId.get(topic.chat_id) ?? null }))
  const own = rows.filter(row => row.chat).sort((a, b) => compareAskingYouFirst(a.chat!, b.chat!) || compareChatsByActivityDesc(a.chat!, b.chat!))
  return [...own, ...rows.filter(row => !row.chat)]
}

/** A line's mark, the chat-list rule: calls you (red @N, chatAttention.callsYou), else news (grey dot). */
export function roomLineMark(chat: ChatItem | null | undefined) {
  const calls = chat ? chatAttention(chat).callsYou : 0
  return { calls, news: !!chat && chatLineNews(chat, calls) }
}

/** The dot on the Topics button: something calls you in the group or one of its topics (red), else news there (grey). */
export function roomTopicsDot(chatId: string, rows: readonly TopicMenuRowModel[], chats: readonly ChatItem[]) {
  const marks = [chats.find(chat => chat.id === chatId), ...rows.map(row => row.chat)].map(roomLineMark)
  return marks.some(mark => mark.calls > 0) ? 'call' as const : marks.some(mark => mark.news) ? 'news' as const : undefined
}

/** This entry never creates an Agent DM when its task session cannot be opened. */
export function roomAgentEntry(profile: Pick<MemberProfileCardModel, 'type' | 'ownerUserId'>, userId: string | null, hasSession: boolean) {
  return profile.type === 'agent' && !!userId && profile.ownerUserId === userId && hasSession ? 'session' : 'profile'
}

/**
 * The Agents menu's order, the same as the desktop Agents column, chats and topics (compareByRecentActivity): the last
 * session activity first, else when the agent was made, then id (`activityMs`, useAgentActivityMs). No status tiers:
 * status is the avatar badge and the row text, never the position.
 */
export function roomAgentsByRecentActivity<T extends { id: string }>(agents: readonly T[], activityMs: (id: string) => number): T[] {
  const stamp = (agent: T) => ({ id: agent.id, activityMs: activityMs(agent.id) })
  return [...agents].sort((a, b) => compareByRecentActivity(stamp(a), stamp(b)))
}
