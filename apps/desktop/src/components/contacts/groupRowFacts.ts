import { useRosters } from '@/lib/rosterChanges'
import { useCallback, useMemo } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ContactGroupChat } from '@gugu/core/shared/types/contacts'
import { chatActivityAt } from '@gugu/core/shared/ui/chatModels'
import { chatLineCalls, chatLineNews } from '@/lib/chatLineUnread'
import type { Identity } from '@/lib/displayIdentity'
import { useChatStore } from '../../store/chatContext'

// 通讯录群行与群资料要的那几样事实:谁在里面、最近一次动静。全是客户端已有的:
// 会话行(活动时刻、未读:同会话列表一个口径,叫到你的数 + 其余新消息)、身份目录(成员是人还是 Agent:群的名册,@@@roster-cell)。
// ❌ 再读一次。

export type GroupRowFacts = {
  activityAt: string | null
  /** 叫到你的(chatLineCalls),与会话列表同一个数。 */
  calls: number
  /** 其余新消息(chatLineNews)。 */
  news: boolean
  span?: ChatItem['unread_span']
  marked?: boolean
  /** 人在前、Agent 在后。 */
  members: Identity[]
  humans: number
  agents: number
}

export function useGroupRowFacts(): (group: ContactGroupChat) => GroupRowFacts {
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const rosterIds = useRosters(useMemo(() => chats.filter((chat) => chat.kind === 'group').map((chat) => chat.id), [chats]))
  const chatById = useMemo(() => new Map(chats.map((chat) => [chat.id, chat])), [chats])
  const lineCalls = useMemo(() => chatLineCalls(chats), [chats])
  return useCallback((group) => {
    const chat = chatById.get(group.id)
    const calls = lineCalls.get(group.id) ?? 0
    const known = (rosterIds[group.id] ?? []).flatMap((id) => identitiesById[id] ?? [])
    const humans = known.filter((identity) => identity.type !== 'agent')
    const agents = known.filter((identity) => identity.type === 'agent')
    return {
      activityAt: chat ? chatActivityAt(chat) : null,
      calls,
      news: !!chat && chatLineNews(chat, calls),
      span: chat?.unread_span,
      marked: chat?.marked_unread,
      members: [...humans, ...agents],
      humans: humans.length,
      agents: agents.length,
    }
  }, [chatById, lineCalls, identitiesById, rosterIds])
}

/** 置顶在前,其余按最近一次动静排(会话列表同一个键,chatActivityAt @@@2264)。 */
export function sortGroupsByActivity(groups: ContactGroupChat[], chats: readonly ChatItem[], pinned: ReadonlyMap<string, boolean>): ContactGroupChat[] {
  const at = new Map(chats.map((chat) => [chat.id, Date.parse(chatActivityAt(chat)) || 0]))
  const rank = (group: ContactGroupChat) => (pinned.get(group.id) ? 1 : 0)
  return [...groups].sort((a, b) => rank(b) - rank(a) || (at.get(b.id) ?? 0) - (at.get(a.id) ?? 0))
}
