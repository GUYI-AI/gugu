import type { GroupAgentItem, GroupMemberRole } from '@gugu/core/shared/types/chat'
import type { GroupRosterCandidate } from '@/lib/mention'
import { memberAcceptsNotification, memberNotificationLevel, type GroupNotificationRules } from './groupNotificationRuleModel'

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

type ComposerNotificationInput = {
  text: string
  members: readonly GroupRosterCandidate[]
  agents: readonly GroupAgentItem[] | null | undefined
  recipientIds: readonly string[]
  directed: boolean
  mentionsOnly: boolean
  rules?: GroupNotificationRules | null
  currentUserId?: string | null
}

/** Display projection only. Sending keeps its existing explicit → opening call → cited-author precedence. */
export function composerNotification(input: ComposerNotificationInput): ComposerNotification | null {
  if (!input.text.trim() || !input.agents || !input.rules) return null
  const { roster, members, agents } = notificationRoster(input.agents, input)
  if (!agents.length && !members.some(member => member.type === 'agent' && input.recipientIds.includes(member.id))) return null
  const all = input.recipientIds.includes('*')
  const relevant = input.directed ? members.filter(member => all || input.recipientIds.includes(member.id)) : agents
  const level = (member: NotificationMember) => memberNotificationLevel(input.rules!, member.id, input.recipientIds.includes(member.id))
  if (relevant.some(member => level(member) === undefined)) return null
  const creator = input.rules.creatorId === input.currentUserId
  const accepts = (member: NotificationMember, named: boolean) => {
    const known = level(member)
    return known !== undefined && memberAcceptsNotification(known, creator, named)
  }
  const active = agents.filter(member => roster.get(member.id)?.listen_mode === 'active' && accepts(member, false))
  const rawActiveCount = agents.filter(member => roster.get(member.id)?.listen_mode === 'active').length
  const eligibleAgents = agents.filter(member => accepts(member, true))
  const common = { active, agents: eligibleAgents, everyoneAccepted: false, rawActiveCount, blockedCount: agents.length - eligibleAgents.length }
  if (all) {
    const recipients = members.filter(member => accepts(member, input.recipientIds.includes(member.id)))
    return { ...common, kind: 'everyone', recipients, everyoneAccepted: recipients.length === members.length }
  }
  if (input.directed) {
    const ids = new Set(input.recipientIds)
    const recipients = members.filter(member => ids.has(member.id) && accepts(member, true))
    return { ...common, kind: directedNotificationKind(recipients.length, input.mentionsOnly), recipients }
  }
  return { ...common, kind: active.length ? 'listening' : 'passive', recipients: active }
}

function notificationRoster(
  knownAgents: readonly GroupAgentItem[],
  input: Pick<ComposerNotificationInput, 'members' | 'currentUserId' | 'recipientIds'>,
) {
  const roster = new Map(knownAgents.filter(agent => agent.account_status !== 'removed').map(agent => [agent.id, agent]))
  const removed = new Set(knownAgents.filter(agent => agent.account_status === 'removed').map(agent => agent.id))
  const members = input.members.filter(member => member.id !== input.currentUserId)
    .filter(member => !removed.has(member.id) && (member.type !== 'agent' || roster.has(member.id) || input.recipientIds.includes(member.id)))
    .map<NotificationMember>(member => ({ ...member, role: roster.get(member.id)?.role ?? 'member' }))
  const agents = members.filter(member => member.type === 'agent' && roster.has(member.id))
  return { roster, members, agents }
}

function directedNotificationKind(recipientCount: number, mentionsOnly: boolean): ComposerNotification['kind'] {
  if (!recipientCount) return 'passive'
  return mentionsOnly ? 'mentions' : 'directed'
}
