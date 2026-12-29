import type { GroupAgentItem, GroupMemberRole } from '@gugu/core/shared/types/chat'
import type { GroupRosterCandidate } from '@/lib/mention'
import type { NotificationAudience } from './notificationAudience'

export type NotificationMember = GroupRosterCandidate & { role: GroupMemberRole }
export type ComposerNotification = {
  kind: 'listening' | 'mentions' | 'directed' | 'everyone' | 'passive'
  everyoneAccepted: boolean
  rawActiveCount: number
  blockedCount: number
  recipients: NotificationMember[]
  active: NotificationMember[]
  agents: NotificationMember[]
}

/** The server decides membership. The roster supplies display names, avatars and roles. `namesAgents`: the draft can name an agent, so it gets a line even where none has joined (a topic whose group has agents), and that line offers those. */
export function composerNotification(audience: NotificationAudience, members: readonly GroupRosterCandidate[],
  roster: readonly GroupAgentItem[], explicit: readonly string[], namesAgents = false): ComposerNotification | null {
  const roles = new Map(roster.map(agent => [agent.id, agent.role]))
  const people = members.map<NotificationMember>(member => ({ ...member, role: roles.get(member.id) ?? 'member' }))
  const select = (ids: readonly string[]) => {
    const known = new Set(ids)
    return people.filter(member => known.has(member.id))
  }
  const recipients = select(audience.recipientIds)
  // Never label an incomplete roster as the full audience.
  if (recipients.length !== audience.recipientIds.length || (!namesAgents && !roster.length && !recipients.some(person => person.type === 'agent'))) return null
  const kind = audience.everyone ? 'everyone' : !recipients.length ? 'passive' : !audience.directed ? 'listening'
    : explicit.length && recipients.every(person => explicit.includes(person.id)) ? 'mentions' : 'directed'
  const agents = select(audience.agentIds)
  return { kind, recipients, active: select(audience.activeIds),
    agents: agents.length || audience.blockedCount || !namesAgents ? agents : people.filter(person => person.type === 'agent'),
    blockedCount: audience.blockedCount, rawActiveCount: audience.rawActiveCount, everyoneAccepted: audience.everyoneAccepted }
}
