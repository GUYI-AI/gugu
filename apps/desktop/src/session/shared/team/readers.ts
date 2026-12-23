import { creditDecimal, creditUnits } from '@gugu/core/billing/creditAmount'
import { TeamResponseError, teamStopReason } from './errors'
import type {
  CurrentAccountContext, CurrentTeamContext, MyTeamUsage, TeamBillingSummary, TeamDirectoryMember,
  TeamMember, TeamMemberState, TeamMembership, TeamMonthScope, TeamPageResult, TeamProfile, TeamRole,
  TeamDirectorySummary, TeamMemberUsage, TeamTopupRecord, TeamUsageRanking,
} from './types'

export function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TeamResponseError(field)
  return value as Record<string, unknown>
}
export function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new TeamResponseError(field)
  return value
}
export function nullableText(value: unknown, field: string): string | null {
  if (value === null || typeof value === 'string') return value
  throw new TeamResponseError(field)
}
export function revision(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new TeamResponseError(field)
  return value
}
export function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new TeamResponseError(field)
  return value
}
export function credits(value: unknown, field: string) {
  try { return creditDecimal(value) } catch { throw new TeamResponseError(field) }
}
export function nullableCredits(value: unknown, field: string) {
  return value === null ? null : credits(value, field)
}
export function role(value: unknown): TeamRole {
  if (value !== 'superadmin' && value !== 'admin' && value !== 'member') throw new TeamResponseError('role')
  return value
}
export function memberState(value: unknown): TeamMemberState {
  if (value !== 'active' && value !== 'disabled' && value !== 'invited' && value !== 'provisioning') throw new TeamResponseError('state')
  return value
}
function monthScope(value: unknown): TeamMonthScope {
  const row = object(value, 'scope')
  const starts_at = text(row.starts_at, 'scope.starts_at'), ends_at = text(row.ends_at, 'scope.ends_at')
  const label = text(row.label, 'scope.label')
  if (row.timezone !== 'Asia/Shanghai' || !/^\d{4}-\d{2}$/.test(label)
    || !Number.isFinite(Date.parse(starts_at)) || !Number.isFinite(Date.parse(ends_at))
    || Date.parse(ends_at) <= Date.parse(starts_at)) throw new TeamResponseError('scope')
  return { starts_at, ends_at, label, timezone: 'Asia/Shanghai' }
}
function stop(value: unknown) {
  if (value === null) return null
  const result = teamStopReason(value)
  if (!result) throw new TeamResponseError('stop_reason')
  return result
}
export function currentContext(value: unknown): CurrentAccountContext {
  const row = object(value, 'context')
  if (row.kind === 'personal') return { kind: 'personal' }
  if (row.kind !== 'team' || (row.region !== 'cn' && row.region !== 'hk')) throw new TeamResponseError('context.kind')
  return {
    kind: 'team', region: row.region, team_id: text(row.team_id, 'team_id'), team_name: text(row.team_name, 'team_name'),
    member_id: text(row.member_id, 'member_id'), member_identity_id: text(row.member_identity_id, 'member_identity_id'),
    membership_revision: revision(row.membership_revision, 'membership_revision'), role: role(row.role),
    member_state: memberState(row.member_state), cap_credits: nullableCredits(row.cap_credits, 'cap_credits'),
    used_credits: credits(row.used_credits, 'used_credits'), cap_revision: revision(row.cap_revision, 'cap_revision'),
    scope: monthScope(row.scope), stop_reason: stop(row.stop_reason),
  } satisfies CurrentTeamContext
}
export function membership(value: unknown): TeamMembership {
  const row = object(value, 'membership')
  return { id: text(row.id, 'membership.id'), identity_id: text(row.identity_id, 'membership.identity_id'),
    role: role(row.role), state: memberState(row.state), revision: revision(row.revision, 'membership.revision') }
}
export function profile(value: unknown): TeamProfile {
  const row = object(value, 'profile'), team = object(row.team, 'team'), person = object(row.profile, 'profile.profile')
  const member = membership(row.membership), membership_revision = revision(row.membership_revision, 'membership_revision')
  if (member.revision !== membership_revision) throw new TeamResponseError('membership_revision')
  const pending = row.pending_email_change == null ? null : object(row.pending_email_change, 'pending_email_change')
  return { membership_revision, team: { id: text(team.id, 'team.id'), name: text(team.name, 'team.name') }, membership: member,
    profile: { name: text(person.name, 'profile.name'), avatar: nullableText(person.avatar, 'profile.avatar'),
      bio: nullableText(person.bio, 'profile.bio'), email: text(person.email, 'profile.email') }, entitlements: object(row.entitlements, 'entitlements'),
    pending_email_change: pending ? { challenge_id: text(pending.challenge_id, 'challenge_id'), new_email: text(pending.new_email, 'new_email'), expires_at: text(pending.expires_at, 'expires_at') } : null }
}
export function directory(value: unknown): TeamPageResult<TeamDirectoryMember> {
  const row = object(value, 'directory')
  return { members: list(row.members, 'members').map(value => { const member = object(value, 'member'); return {
    identity_id: text(member.identity_id, 'identity_id'), name: text(member.name, 'name'),
    avatar: nullableText(member.avatar, 'avatar'), role: role(member.role),
  } }), next_cursor: nullableText(row.next_cursor, 'next_cursor') }
}
export function members(value: unknown): TeamPageResult<TeamMember> {
  const row = object(value, 'members')
  return { members: list(row.members, 'members').map(value => {
    const member = object(value, 'member'), state = memberState(member.state), identity_id = nullableText(member.identity_id, 'identity_id')
    if (state === 'active' && !identity_id) throw new TeamResponseError('identity_id')
    return {
    id: text(member.id, 'member.id'), identity_id, state, role: role(member.role), revision: revision(member.revision, 'revision'),
    name: text(member.name, 'name'), email: text(member.email, 'email'),
  } }), next_cursor: nullableText(row.next_cursor, 'next_cursor') }
}
export function myUsage(value: unknown): MyTeamUsage {
  const row = object(value, 'my_usage')
  return { used_credits: credits(row.used_credits, 'used_credits'), cap_credits: nullableCredits(row.cap_credits, 'cap_credits'),
    headroom_credits: nullableCredits(row.headroom_credits, 'headroom_credits'), scope: monthScope(row.scope), stop_reason: stop(row.stop_reason),
    records: list(row.records, 'records').map(value => { const entry = object(value, 'usage record')
      const occurred_at = text(entry.occurred_at, 'record.occurred_at'), amount = credits(entry.credits, 'record.credits')
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(occurred_at) || !Number.isFinite(Date.parse(occurred_at)) || creditUnits(amount) <= 0n) throw new TeamResponseError('record')
      return {
      id: text(entry.id, 'record.id'), occurred_at,
      label: text(entry.label, 'record.label'), credits: amount,
    } }), next_cursor: nullableText(row.next_cursor, 'next_cursor') }
}
export function summary(value: unknown): TeamBillingSummary {
  const row = object(value, 'summary'), unit = object(row.unit, 'unit')
  if (unit.version !== 2 || unit.currency !== 'CNY' || unit.face_value !== 1) throw new TeamResponseError('unit')
  return { team_balance_credits: credits(row.team_balance_credits, 'team_balance_credits'), unit: { version: 2, currency: 'CNY', face_value: 1 },
    revision: revision(row.revision, 'revision'), members: list(row.members, 'members').map(value => {
      const member = object(value, 'member usage')
      return { member_id: text(member.member_id, 'member_id'), used_credits: credits(member.used_credits, 'used_credits'),
        cap_credits: nullableCredits(member.cap_credits, 'cap_credits'), cap_revision: revision(member.cap_revision, 'cap_revision'), scope: monthScope(member.scope) }
    }) }
}
export function directorySummary(value: unknown): TeamDirectorySummary {
  const row = object(value, 'directory summary'), unit = object(row.unit, 'unit')
  if (unit.version !== 2 || unit.currency !== 'CNY' || unit.face_value !== 1) throw new TeamResponseError('unit')
  const members = list(row.members, 'members').map(value => {
    const member = object(value, 'member'), membership_revision = revision(member.membership_revision, 'membership_revision')
    if (membership_revision !== revision(member.revision, 'revision')) throw new TeamResponseError('membership_revision')
    const gugu_number = member.gugu_number === null ? null : revision(member.gugu_number, 'gugu_number')
    if (gugu_number !== null && (gugu_number <= 0 || gugu_number > 2147483647)) throw new TeamResponseError('gugu_number')
    const used_credits = credits(member.used_credits, 'used_credits'), cap_credits = nullableCredits(member.cap_credits, 'cap_credits')
    if (creditUnits(used_credits) < 0n || (cap_credits !== null && creditUnits(cap_credits) < 0n)) throw new TeamResponseError('member usage')
    return { id: text(member.id, 'member.id'), identity_id: text(member.identity_id, 'identity_id'),
      name: text(member.name, 'name'), avatar: nullableText(member.avatar, 'avatar'), role: role(member.role),
      revision: membership_revision, membership_revision, gugu_number,
      ...(member.email === undefined ? {} : { email: text(member.email, 'email') }),
      used_credits, cap_credits,
      cap_revision: revision(member.cap_revision, 'cap_revision'), stop_reason: stop(member.stop_reason) }
  })
  const total_count = revision(row.total_count, 'total_count'), matching_count = revision(row.matching_count, 'matching_count')
  const next_cursor = row.next_cursor === null ? null : text(row.next_cursor, 'next_cursor')
  if (matching_count > total_count || members.length > matching_count || new Set(members.map(member => member.id)).size !== members.length
    || (next_cursor !== null && members.length === 0)) throw new TeamResponseError('directory page')
  return { team_id: text(row.team_id, 'team_id'), team_name: text(row.team_name, 'team_name'), total_count, matching_count,
    team_balance_credits: credits(row.team_balance_credits, 'team_balance_credits'), billing_revision: revision(row.billing_revision, 'billing_revision'),
    scope: monthScope(row.scope), unit: { version: 2, currency: 'CNY', face_value: 1 }, members, next_cursor }
}
const AGENT_BUCKETS = ['up_to_10', 'dozens', 'about100', 'hundreds', 'thousands'] as const
export type AgentBucket = typeof AGENT_BUCKETS[number]
export function agentBucket(input: unknown): AgentBucket {
  const bucket = AGENT_BUCKETS.find(value => value === input)
  if (!bucket) throw new TeamResponseError('agent_count_bucket')
  return bucket
}
export function unitIds(value: unknown) {
  const ids = list(value, 'unit_ids').map(id => text(id, 'unit_ids'))
  if (new Set(ids).size !== ids.length) throw new TeamResponseError('unit_ids')
  return ids
}

export function usageMemberPage(value: unknown, page: number): TeamUsageRanking {
  const row = object(value, 'member ranking'), unit = object(row.unit, 'unit')
  const scope = monthScope(row.scope), total_count = revision(row.total_count, 'total_count'), start = (page - 1) * 10
  const values = list(row.rows, 'rows')
  if (row.version !== 1 || unit.version !== 2 || unit.currency !== 'CNY' || unit.face_value !== 1 || row.page !== page || row.page_size !== 10
    || values.length !== Math.min(10, Math.max(0, total_count - start))) throw new TeamResponseError('member ranking')
  const seen = new Set<string>()
  const rows = values.map((item, index) => {
    const entry = object(item, 'ranked member'), member_id = text(entry.member_id, 'member_id')
    const used_credits = credits(entry.used_credits, 'used_credits'), cap_credits = nullableCredits(entry.cap_credits, 'cap_credits')
    const rank = start + index + 1
    if (entry.rank !== rank || seen.has(member_id) || creditUnits(used_credits) < 0n || (cap_credits !== null && creditUnits(cap_credits) < 0n)
      || (entry.active_agent_count !== undefined && entry.agent_count_bucket !== undefined)) throw new TeamResponseError('ranked member')
    seen.add(member_id)
    return { rank, member_id, identity_id: text(entry.identity_id, 'identity_id'), scope, name: text(entry.name, 'name'), avatar: nullableText(entry.avatar, 'avatar'),
      agents: entry.agent_count_bucket === undefined ? revision(entry.active_agent_count, 'active_agent_count') : agentBucket(entry.agent_count_bucket),
      unit_ids: unitIds(entry.unit_ids), used_credits, cap_credits, cap_revision: revision(entry.cap_revision, 'cap_revision') }
  })
  return { team_id: text(row.team_id, 'team_id'), total_count, rows }
}

export function memberUsageBatch(value: unknown, memberIds: string[]): { team_id: string; members: TeamMemberUsage[] } {
  const row = object(value, 'member usage batch'), unit = object(row.unit, 'unit')
  if (row.version !== 1 || unit.version !== 2 || unit.currency !== 'CNY' || unit.face_value !== 1) throw new TeamResponseError('member usage batch')
  const scope = monthScope(row.scope), expected = new Set(memberIds)
  const members = list(row.members, 'members').map(value => {
    const usage = object(value, 'member usage'), member_id = text(usage.member_id, 'member_id')
    const used_credits = credits(usage.used_credits, 'used_credits'), cap_credits = nullableCredits(usage.cap_credits, 'cap_credits')
    const cap_revision = revision(usage.cap_revision, 'cap_revision'), memberScope = monthScope(usage.scope)
    if (!expected.delete(member_id) || memberScope.starts_at !== scope.starts_at || memberScope.ends_at !== scope.ends_at || memberScope.label !== scope.label
      || creditUnits(used_credits) < 0n || (cap_credits !== null && creditUnits(cap_credits) < 0n)) throw new TeamResponseError('member usage batch')
    return { member_id, used_credits, cap_credits, cap_revision, scope }
  })
  if (expected.size) throw new TeamResponseError('member usage batch')
  return { team_id: text(row.team_id, 'team_id'), members }
}
export function topupOrders(value: unknown): { orders: TeamTopupRecord[]; next_cursor: string | null } {
  const row = object(value, 'orders')
  return { orders: list(row.orders, 'orders').map(value => {
    const order = object(value, 'order'), created_at = text(order.created_at, 'order.created_at'), amount_cny = text(order.amount_cny, 'order.amount_cny')
    if (!Number.isFinite(Date.parse(created_at)) || !/^\d+\.\d{2}$/.test(amount_cny)
      || (order.status !== 'paid' && order.status !== 'refunded' && order.status !== 'partially_refunded')) throw new TeamResponseError('order')
    return { out_trade_no: text(order.out_trade_no, 'order.out_trade_no'), created_at, credits: credits(order.credits, 'order.credits'), amount_cny, status: order.status }
  }), next_cursor: nullableText(row.next_cursor, 'next_cursor') }
}
