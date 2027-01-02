import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import { useMemo, useSyncExternalStore } from 'react'
import { readArchivedGroups, subscribeArchivedGroups } from '@/lib/archivedGroupsRead'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useRosters } from '@/lib/rosterChanges'
import { useSidebarBirthGroup, useSidebarGroupAgents, type SidebarGroupAgent, type SidebarFilter } from '@/lib/sidebarChatsBridge'
import { matchesSidebarFilters, showsGroupAgents } from '@/lib/sidebarOneList'

export type GroupAgentRow = SidebarGroupAgent & { otherGroups: string[] }
const NO_AGENTS: readonly SidebarGroupAgent[] = []
export const groupAgentKey = (agent: SidebarGroupAgent) => 'group-agent:' + agent.agentId

/** A DM has all the usual conversation actions. Without one, the native session is still a selectable agent. */
export function projectGroupAgents(
  agents: readonly SidebarGroupAgent[], chats: readonly (Pick<ChatItem, 'id' | 'kind' | 'peer_user_id'> & Partial<Pick<ChatItem, 'name' | 'alias' | 'hidden'>>)[],
  groupId: string | null, filters: readonly Extract<SidebarFilter, string>[], rosters: Readonly<Record<string, readonly string[]>>,
  archived: ReadonlySet<string> = new Set(),
) {
  const direct = new Map<string, GroupAgentRow>()
  const sessions = new Map<string, GroupAgentRow>()
  const selected = new Map<string, GroupAgentRow>()
  if (agents.length) {
    const dm = new Map(chats.flatMap(chat => chat.kind === 'dm' && chat.peer_user_id ? [[chat.peer_user_id, chat] as const] : []))
    const byAgent = new Map<string, GroupAgentRow>()
    for (const agent of agents) {
      if (groupId && agent.home.chatId !== groupId) continue
      const chat = dm.get(agent.agentId)
      if (chat?.hidden) continue
      const row = { ...agent, otherGroups: [] as string[] }
      byAgent.set(row.agentId, row)
      if (chat) direct.set(chat.id, row)
      else if (matchesSidebarFilters(filters, 'agent', false, row.unread)) sessions.set(groupAgentKey(row), row)
    }
    const names = new Map(chats.filter(chat => chat.kind === 'group' && !archived.has(chat.id)).map(chat => [chat.id, groupDisplayName(chat)]))
    for (const [room, members] of Object.entries(rosters)) {
      const name = names.get(room)
      if (!name) continue
      for (const member of members) {
        const row = byAgent.get(member)
        if (row && room !== row.home.chatId) row.otherGroups.push(name)
      }
    }
    for (const [id, row] of [...direct, ...sessions]) selected.set(id, row)
  }
  return { direct, sessions, selected }
}

export function useGroupAgentRows(chats: readonly ChatItem[], filters: readonly SidebarFilter[], oneList: boolean) {
  const published = useSidebarGroupAgents()
  const groupId = useSidebarBirthGroup()
  const agents = oneList && showsGroupAgents(filters) ? published : NO_AGENTS
  const archived = useSyncExternalStore(subscribeArchivedGroups, readArchivedGroups)
  const rooms = useRosters(agents.length ? chats.filter(chat => chat.kind === 'group' && !archived.has(chat.id)).map(chat => chat.id) : [])
  // SidebarOneList already checked membership before publishing these agents.
  const rowFilters = useMemo(() => filters.filter(filter => typeof filter === 'string'), [filters])
  const rows = useMemo(() => projectGroupAgents(agents, chats, groupId, rowFilters, rooms, archived), [agents, chats, groupId, rowFilters, rooms, archived])
  return { ...rows, rowFilters, scoped: oneList && filters.includes('agent') && groupId !== null }
}
