import { isTransientAgentConversationStatus } from '@gugu/core/shared/ui/agentConversationStatusModels'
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

/** Use the same calls and ordinary-news semantics as the conversation list. */
export function roomTopicsMark(chatId: string | null, rows: readonly TopicMenuRowModel[], chats: readonly ChatItem[]) {
  const marks = [chats.find(chat => chat.id === chatId), ...rows.map(row => row.chat)].map(roomLineMark)
  return { calls: marks.reduce((total, mark) => total + mark.calls, 0), news: marks.some(mark => mark.news) }
}

/** This entry never creates an Agent DM when its task session cannot be opened. */
export function roomAgentEntry(profile: Pick<MemberProfileCardModel, 'type' | 'ownerUserId'>, userId: string | null, hasSession: boolean) {
  return profile.type === 'agent' && !!userId && profile.ownerUserId === userId && hasSession ? 'session' : 'profile'
}

// Match the status shown on the row. Within each group use the session's last activity, then creation time and id.
export function roomAgentsByRecentActivity<T extends Pick<MemberProfileCardModel, 'id' | 'agentStatus'>>(agents: readonly T[], activityMs: (id: string) => number): T[] {
  return agents.map(agent => ({
    agent, id: agent.id, activityMs: activityMs(agent.id),
    working: isTransientAgentConversationStatus(agent.agentStatus ?? 'offline'),
  })).sort((a, b) => Number(b.working) - Number(a.working) || compareByRecentActivity(a, b)).map(row => row.agent)
}
