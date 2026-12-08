// A relationship here means "owned by this team member and seen in one of my groups".
// It does NOT assign a group to a team, turn a role into a manager, or publish private agents.
import type { ChatItem, GroupTaskStatus } from '@gugu/core/shared/types/chat'
import type { DisplayIdentity } from '../../lib/displayIdentity'
import type { TeamDirectoryMember } from './types'

type GroupRow = Pick<ChatItem, 'id' | 'kind' | 'status' | 'hidden' | 'my_role' | 'name' | 'member_user_ids'>
type Identity = Pick<DisplayIdentity, 'id' | 'type' | 'display_name' | 'avatar' | 'owner_user_id' | 'removed_at' | 'session_archived_at'>

export interface TeamMapAgent { id: string; name: string; avatar: string | null; groupIds: string[] }
export interface TeamMapMember { id: string; name: string; avatar: string | null; role: TeamDirectoryMember['role']; agents: TeamMapAgent[] }
export interface TeamAgentDirectory { members: TeamMapMember[]; groups: Array<{ id: string; name: string }> }

/** Visibility is checked against the current projection, never a retained picker ID. */
export function teamMapSelectionVisible(directory: TeamAgentDirectory, groupId: string | null, agentId: string | null): boolean {
  if (groupId && !directory.groups.some(group => group.id === groupId)) return false
  return !agentId || directory.members.some(member => member.agents.some(agent =>
    agent.id === agentId && (!groupId || agent.groupIds.includes(groupId))))
}

export class TeamActivityMembershipLost extends Error {
  constructor() { super('Team activity group membership unavailable') }
}

function byLabel(a: { name: string; id: string }, b: { name: string; id: string }) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** A projected list row and the viewer's roster edge are both required for this group. */
function visibleGroupRoster(chat: GroupRow, viewerId: string): readonly string[] | null {
  if (chat.kind !== 'group' || chat.status !== 'active' || chat.hidden || !chat.my_role) return null
  const ids = chat.member_user_ids
  return viewerId && ids?.includes(viewerId) ? ids : null
}

export function projectTeamAgentDirectory(
  viewerId: string, members: readonly TeamDirectoryMember[], chats: readonly GroupRow[],
  identities: Readonly<Record<string, Identity | undefined>>,
): TeamAgentDirectory {
  const owners = new Map<string, TeamMapMember>()
  for (const member of members) {
    if (!member.identity_id || owners.has(member.identity_id)) continue
    owners.set(member.identity_id, { id: member.identity_id, name: member.name, avatar: member.avatar, role: member.role, agents: [] })
  }
  const agents = new Map<string, TeamMapAgent>()
  const groups = new Map<string, { id: string; name: string }>()
  for (const chat of chats) {
    if (groups.has(chat.id)) continue
    const ids = visibleGroupRoster(chat, viewerId)
    if (!ids) continue
    for (const id of new Set(ids)) {
      const identity = identities[id]
      if (identity?.id !== id || identity.type !== 'agent' || identity.removed_at || identity.session_archived_at || !identity.owner_user_id) continue
      const member = owners.get(identity.owner_user_id)
      if (!member) continue
      let agent = agents.get(id)
      if (!agent) {
        agent = { id, name: identity.display_name, avatar: identity.avatar, groupIds: [] }
        agents.set(id, agent)
        member.agents.push(agent)
      }
      agent.groupIds.push(chat.id)
      if (!groups.has(chat.id)) groups.set(chat.id, { id: chat.id, name: chat.name })
    }
  }
  for (const agent of agents.values()) agent.groupIds.sort()
  for (const member of owners.values()) member.agents.sort(byLabel)
  return { members: [...owners.values()], groups: [...groups.values()].sort(byLabel) }
}

// Bound BOTH metadata queries on the server, then intersect those recent group records with the displayed
// team identities. This is a window into shared group activity, not an exhaustive agent audit log.
export const TEAM_ACTIVITY_WINDOW = 24
export interface TeamActivitySource {
  groupId: string
  memberIds: readonly string[]
  signals: readonly { chat_id: string; agent_user_id: string; last_active_at: string | null }[]
  tasks: readonly { chat_id: string; id: string; owner_agent_user_id: string | null; status: string; updated_at: string }[]
}
export interface TeamActivityEvent {
  id: string; agentId: string; kind: 'agent-active' | 'task-update'; at: string; taskStatus: GroupTaskStatus | null
}
const states = new Set<string>(['proposal', 'todo', 'running', 'review', 'done', 'cancelled'])
function isTaskStatus(value: string): value is GroupTaskStatus { return states.has(value) }

export function projectTeamGroupActivity(
  viewerId: string, groupId: string, directory: TeamAgentDirectory, source: TeamActivitySource, onlyAgentId: string | null = null,
): TeamActivityEvent[] {
  if (!viewerId || source.groupId !== groupId || !directory.groups.some(group => group.id === groupId)) return []
  const present = new Set(source.memberIds)
  if (!present.has(viewerId)) return []
  const allowed = new Set<string>()
  for (const member of directory.members) for (const agent of member.agents) {
    if ((!onlyAgentId || agent.id === onlyAgentId) && present.has(agent.id) && agent.groupIds.includes(groupId)) allowed.add(agent.id)
  }
  const window: Array<{ time: number; event: TeamActivityEvent }> = []
  const add = (id: string, agentId: string, kind: TeamActivityEvent['kind'], at: string | null, taskStatus: GroupTaskStatus | null) => {
    if (!at || !allowed.has(agentId)) return
    const time = Date.parse(at)
    if (Number.isFinite(time)) window.push({ time, event: { id, agentId, kind, at: new Date(time).toISOString(), taskStatus } })
  }
  for (const row of source.signals) {
    if (row.chat_id === groupId) add('activity:' + row.agent_user_id, row.agent_user_id, 'agent-active', row.last_active_at, null)
  }
  for (const row of source.tasks) {
    if (row.chat_id === groupId && row.id && row.owner_agent_user_id && isTaskStatus(row.status)) {
      add('task:' + row.id, row.owner_agent_user_id, 'task-update', row.updated_at, row.status)
    }
  }
  return window.sort((a, b) => b.time - a.time || (a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0))
    .slice(0, TEAM_ACTIVITY_WINDOW).map(row => row.event)
}
