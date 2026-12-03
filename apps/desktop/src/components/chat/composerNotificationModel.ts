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
  const { agents: knownAgents, rules, directed, recipientIds } = input
  if (!input.text.trim() || !knownAgents || !rules) return null
  const named = new Set(recipientIds)
  const roster = new Map(knownAgents.filter(agent => agent.account_status !== 'removed').map(agent => [agent.id, agent]))
  const removed = new Set(knownAgents.filter(agent => agent.account_status === 'removed').map(agent => agent.id))
  const members = input.members.filter(member => member.id !== input.currentUserId)
    .filter(member => !removed.has(member.id) && (member.type !== 'agent' || roster.has(member.id) || named.has(member.id)))
    .map<NotificationMember>(member => ({ ...member, role: roster.get(member.id)?.role ?? 'member' }))
  const agents = members.filter(member => member.type === 'agent' && roster.has(member.id))
  if (!agents.length && !members.some(member => member.type === 'agent' && named.has(member.id))) return null
  const all = named.has('*')
  const relevant = directed ? members.filter(member => all || named.has(member.id)) : agents
  const level = (member: NotificationMember) => memberNotificationLevel(rules, member.id, named.has(member.id))
  if (relevant.some(member => level(member) === undefined)) return null
  const accepts = (member: NotificationMember, named: boolean) => {
    const known = level(member)
    return known !== undefined && memberAcceptsNotification(known, rules.creatorId === input.currentUserId, named)
  }
  const listening = agents.filter(member => roster.get(member.id)?.listen_mode === 'active')
  const active = listening.filter(member => accepts(member, false))
  const eligibleAgents = agents.filter(member => accepts(member, true))
  const common = { active, agents: eligibleAgents, everyoneAccepted: false, rawActiveCount: listening.length, blockedCount: agents.length - eligibleAgents.length }
  if (all || directed) {
    const recipients = (all ? members : relevant).filter(member => accepts(member, named.has(member.id)))
    if (all) return { ...common, kind: 'everyone', recipients, everyoneAccepted: recipients.length === members.length }
    return { ...common, kind: recipients.length ? input.mentionsOnly ? 'mentions' : 'directed' : 'passive', recipients }
  }
  return { ...common, kind: active.length ? 'listening' : 'passive', recipients: active }
}
