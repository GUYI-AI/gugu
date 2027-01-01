import { useMemo } from 'react'
import type { AgentDisplayStatus, ChatItem } from '@gugu/core/shared/types/chat'
import { isTransientAgentConversationStatus } from '@gugu/core/shared/ui/agentConversationStatusModels'
import { useRosterCells } from '@/lib/rosterChanges'

type Row = Pick<ChatItem, 'id' | 'kind' | 'peer_user_id'>

/** A group quiet longer than this is not followed, so an agent still working there goes uncounted. */
const FOLLOW_GROUP_MS = 24 * 3600_000

/**
 * The agents seated in each group with activity in the last day, as its running bar counts them (@@@roster-cell);
 * a room not read yet is absent.
 */
export function useGroupAgentSeats<T extends Pick<ChatItem, 'id' | 'kind'>>(chats: readonly T[], activityOf: (chat: T) => number): Readonly<Record<string, readonly string[]>> {
  const since = Date.now() - FOLLOW_GROUP_MS
  const rooms = useRosterCells(chats.filter(chat => chat.kind === 'group' && activityOf(chat) > since).map(chat => chat.id))
  return useMemo(() => Object.fromEntries(Object.entries(rooms).flatMap(([id, room]) =>
    room && room !== 'error' ? [[id, room.seats.filter(seat => seat.type === 'agent').map(seat => seat.user_id)]] : [])), [rooms])
}

/**
 * The phone's running count and filter: each working agent of mine once, over the listed conversations — those seated in
 * a group (a sub-agent like any other) and a private chat's agent. Other people's agents are not counted.
 */
export function phoneRunningRows(
  visible: readonly Row[],
  status: Readonly<Record<string, AgentDisplayStatus>>,
  seats: Readonly<Record<string, readonly string[]>>,
  mine: ReadonlySet<string>,
) {
  const agents = new Set<string>()
  const rows = new Set<string>()
  for (const row of visible) {
    const here = row.kind === 'group' ? seats[row.id] ?? [] : row.kind === 'dm' && row.peer_user_id ? [row.peer_user_id] : []
    for (const agent of here) {
      if (!mine.has(agent) || !isTransientAgentConversationStatus(status[agent] ?? 'offline')) continue
      agents.add(agent)
      rows.add(row.id)
    }
  }
  return { count: agents.size, rows }
}
