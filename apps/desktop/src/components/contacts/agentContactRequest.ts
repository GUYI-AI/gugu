import { hasProfile, type ContactGroupChat, type ContactUser } from '@gugu/core/shared/types/contacts'

export type AgentRequestState = 'available' | 'requesting' | 'requested' | 'joined'

/** A group of mine whose roster cell seats the agent (@@@roster-cell). */
export function commonGroupForAgent(agentId: string, groups: ContactGroupChat[], rosterIds: Readonly<Record<string, readonly string[]>>): ContactGroupChat | null {
  return groups.find((group) => rosterIds[group.id]?.includes(agentId)) ?? null
}

export function requestStateForAgent({
  agent,
  currentUserId,
  commonGroup,
  sentRequestIds,
  requestingAgentId,
}: {
  agent: ContactUser
  currentUserId?: string | null
  commonGroup: ContactGroupChat | null
  sentRequestIds: Set<string>
  requestingAgentId: string | null
}): AgentRequestState | null {
  if (!currentUserId || !agent.owner_user_id || agent.owner_user_id === currentUserId) return null
  if (commonGroup) return 'joined'
  if (requestingAgentId === agent.id) return 'requesting'
  if (sentRequestIds.has(agent.id)) return 'requested'
  return hasProfile(agent) && agent.agent_public ? 'available' : null
}
