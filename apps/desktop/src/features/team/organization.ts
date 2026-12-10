import type { TeamRole } from './types'
import { TeamApiError, TeamResponseError } from './errors'
import * as read from './readers'

export type RosterTab = 'active' | 'pending' | 'disabled'
export type RosterFilter = { unit_ids?: string[]; include_unassigned?: boolean; roles?: TeamRole[]; query?: string }
export type RosterQuery = { tab: RosterTab; filter: RosterFilter; page: number; pageSize: number; viewer: TeamRole }
export type Assignment = { unit_id: string | null } & ({ member_ids: string[] } | { filter: RosterFilter; expected_count: number })
export type AgentCounts = { agent_count: number; working: number; waiting: number; idle: number }
type Seat = { id: string; name: string; role: TeamRole; revision: number }
export type ActiveSeat = Seat & { state: 'active'; identity_id: string; avatar: string | null; unit_id: string | null
  gugu_number: number | null; agent_counts: AgentCounts; email?: string }
export type PendingSeat = Seat & { state: 'invited' | 'provisioning'; email: string; invited_at: string | null
  invitation_state: string | null; invitation_expires_at: string | null }
export type DisabledSeat = Seat & { state: 'disabled'; identity_id: string | null; avatar: string | null; gugu_number: number | null; email: string
  handoff: { availability: 'unavailable' } | { availability: 'recorded'; recipient_member_id: string | null; recipient_name: string | null; state: 'pending' | 'complete' } }
export type RosterSeat = ActiveSeat | PendingSeat | DisabledSeat
export type Department = { id: string; parent_id: string | null; name: string; has_children: boolean }
type Envelope = { team_id: string; organization_revision: number }
type Pagination = { page: number; page_size: number; total_count: number; has_next: boolean }
export type RosterPage = Envelope & Pagination & { tab: RosterTab; tab_counts: { active: number; pending?: number; disabled?: number }; rows: RosterSeat[] }
export type DepartmentTree = Envelope & { nodes: Department[]; memberCount: number }
type OrganizationGroupsPage = Envelope & Pagination & { rows: { id: string; name: string; agent_count: number }[] }
export type BirthGroupScope = { kind: 'group'; id: string } | { kind: 'private' }
type VisibleBirthGroup = { id: string; name: string; counts: AgentCounts }
type PrivateBirthGroup = { counts: AgentCounts }
type RestrictedBirthGroups = { group_count: number; counts: AgentCounts }
export type BirthGroupsPage = Envelope & Pagination & { rows: VisibleBirthGroup[]; private: PrivateBirthGroup | null
  restricted: RestrictedBirthGroups | null; owner_counts: AgentCounts }
export type AgentPreview = { id: string; name: string; avatar: string | null; bucket: 'working' | 'waiting' | 'idle' }
export type AssignmentReceipt = Envelope & { changed_count: number; selected_count: number }
export type TeamOrgRpc = (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>

function jsonDate(value: unknown, field: string): string | null {
  const date = read.nullableText(value, field)
  if (date !== null && !Number.isFinite(Date.parse(date))) throw new TeamResponseError(field)
  return date
}
function count(value: unknown, field: string) {
  return read.revision(value, field)
}
function bool(value: unknown, field: string) {
  if (typeof value !== 'boolean') throw new TeamResponseError(field)
  return value
}
function guguNumber(value: unknown) {
  const result = value === null ? null : count(value, 'gugu_number')
  if (result !== null && (result < 1 || result > 2147483647)) throw new TeamResponseError('gugu_number')
  return result
}
function envelope(row: Record<string, unknown>): Envelope {
  if (row.version !== 1) throw new TeamResponseError('version')
  return { team_id: read.text(row.team_id, 'team_id'), organization_revision: count(row.organization_revision, 'organization_revision') }
}
function pagination(row: Record<string, unknown>, page: number, size: number, rows: unknown[]): Pagination {
  const total_count = count(row.total_count, 'total_count'), has_next = bool(row.has_next, 'has_next')
  if (row.page !== page || row.page_size !== size || row.total_is_estimate !== false ||
    rows.length !== Math.max(0, Math.min(size, total_count - (page - 1) * size)) || has_next !== (page * size < total_count)) {
    throw new TeamResponseError('pagination')
  }
  return { page, page_size: size, total_count, has_next }
}
function agentCounts(value: unknown): AgentCounts {
  const row = read.object(value, 'agent_counts')
  const agent_count = count(row.agent_count, 'agent_count'), working = count(row.working, 'working')
  const waiting = count(row.waiting, 'waiting'), idle = count(row.idle, 'idle')
  if (working + waiting + idle !== agent_count) throw new TeamResponseError('agent_counts')
  return { agent_count, working, waiting, idle }
}
function rosterSeat(value: unknown, tab: RosterTab, viewer: TeamRole): RosterSeat {
  const row = read.object(value, 'seat'), id = read.text(row.id, 'seat.id'), name = read.text(row.name, 'seat.name')
  const base = { id, name, role: read.role(row.role), revision: count(row.revision, 'seat.revision') }
  if (tab === 'active') return { ...base, state: 'active', identity_id: read.text(row.identity_id, 'identity_id'),
    avatar: read.nullableText(row.avatar, 'avatar'), unit_id: read.nullableText(row.unit_id, 'unit_id'),
    gugu_number: guguNumber(row.gugu_number), agent_counts: agentCounts(row.agent_counts),
    ...(viewer === 'member' ? {} : { email: read.text(row.email, 'email') }) }
  const email = read.text(row.email, 'email')
  if (tab === 'pending' && (row.state === 'invited' || row.state === 'provisioning')) {
    return { ...base, state: row.state, email, invited_at: jsonDate(row.invited_at, 'invited_at'),
      invitation_expires_at: jsonDate(row.invitation_expires_at, 'invitation_expires_at'), invitation_state: read.nullableText(row.invitation_state, 'invitation_state') }
  }
  if (tab === 'disabled' && row.state === 'disabled') {
    const handoff = read.object(row.handoff, 'handoff')
    if (handoff.availability !== 'unavailable' &&
      (handoff.availability !== 'recorded' || (handoff.state !== 'pending' && handoff.state !== 'complete'))) throw new TeamResponseError('handoff')
    return { ...base, state: row.state, email, identity_id: read.nullableText(row.identity_id, 'identity_id'),
      avatar: read.nullableText(row.avatar, 'avatar'), gugu_number: guguNumber(row.gugu_number),
      handoff: handoff.availability === 'unavailable' ? { availability: 'unavailable' } :
        { availability: 'recorded', recipient_member_id: read.nullableText(handoff.recipient_member_id, 'recipient_member_id'),
          recipient_name: read.nullableText(handoff.recipient_name, 'recipient_name'), state: handoff.state as 'pending' | 'complete' } }
  }
  throw new TeamResponseError('seat.state')
}

export function createTeamOrgApi(rpc: TeamOrgRpc = async () => { throw new TeamApiError('dependency_unavailable') }) {
  return {
    async roster(input: RosterQuery, signal?: AbortSignal): Promise<RosterPage> {
      const { tab, filter, page, pageSize, viewer } = input
      const row = read.object(await rpc('team_org_members_page', { p_tab: tab,
        p_unit_ids: filter.unit_ids ?? null, p_include_unassigned: filter.include_unassigned ?? false,
        p_roles: filter.roles ?? null, p_query: filter.query ?? '', p_page: page, p_page_size: pageSize,
      }, signal), 'roster')
      if (row.tab !== tab || (viewer === 'member' && tab !== 'active')) throw new TeamResponseError('tab')
      const sums = read.object(row.tab_counts, 'tab_counts'), active = count(sums.active, 'tab_counts.active')
      const tab_counts = viewer === 'member' ? { active } :
        { active, pending: count(sums.pending, 'tab_counts.pending'), disabled: count(sums.disabled, 'tab_counts.disabled') }
      const rows = read.list(row.rows, 'rows').map(value => rosterSeat(value, tab, viewer))
      const meta = pagination(row, page, pageSize, rows)
      if (new Set(rows.map(seat => seat.id)).size !== rows.length || meta.total_count > tab_counts[tab]!) throw new TeamResponseError('roster rows')
      return { ...envelope(row), ...meta, tab, tab_counts, rows }
    },
    async departments(signal?: AbortSignal): Promise<DepartmentTree> {
      const row = read.object(await rpc('team_org_tree', {}, signal), 'organization tree')
      const nodes = read.list(row.nodes, 'nodes').map(value => {
        const node = read.object(value, 'department')
        return { id: read.text(node.id, 'department.id'), parent_id: read.nullableText(node.parent_id, 'parent_id'),
          name: read.text(node.name, 'department.name'), has_children: bool(node.has_children, 'has_children') }
      })
      const byId = new Map(nodes.map(node => [node.id, node]))
      if (byId.size !== nodes.length) throw new TeamResponseError('department tree')
      for (const node of nodes) {
        let parent = node.parent_id
        for (let depth = 1; parent !== null; depth++) {
          if (depth >= 8 || !byId.has(parent)) throw new TeamResponseError('department tree')
          parent = byId.get(parent)!.parent_id
        }
      }
      return { ...envelope(row), nodes, memberCount: count(read.object(row.totals, 'totals').member_count, 'member_count') }
    },
    async organizationGroups(query: string, page: number, size: number, signal?: AbortSignal): Promise<OrganizationGroupsPage> {
      const row = read.object(await rpc('team_org_groups_page', { p_query: query, p_page: page, p_page_size: size }, signal), 'organization groups')
      const rows = read.list(row.rows, 'rows').map(item => {
        const group = read.object(item, 'organization group'), agent_count = count(group.agent_count, 'group.agent_count')
        if ('kind' in group || agent_count < 1) throw new TeamResponseError('organization group')
        return { id: read.text(group.id, 'group.id'), name: read.text(group.name, 'group.name'), agent_count }
      })
      if (new Set(rows.map(group => group.id)).size !== rows.length) throw new TeamResponseError('organization groups')
      return { ...envelope(row), ...pagination(row, page, size, rows), rows }
    },
    async assignMembers(payload: Assignment, organizationRevision: number, requestId: string): Promise<AssignmentReceipt> {
      const row = read.object(await rpc('team_org_mutate', { p_request_id: requestId, p_expected_revision: organizationRevision,
        p_action: 'members.assign', p_payload: payload }), 'assignment')
      const result = read.object(row.result, 'result')
      const selected_count = count(result.selected_count, 'selected_count'), changed_count = count(row.changed_count, 'changed_count')
      const expected = 'member_ids' in payload ? payload.member_ids.length : payload.expected_count
      if (row.request_id !== requestId || selected_count !== expected || changed_count > selected_count || result.unit_id !== payload.unit_id) {
        throw new TeamResponseError('assignment result')
      }
      if ('member_ids' in payload) {
        const ids = new Set(payload.member_ids)
        if (read.list(result.member_ids, 'member_ids').some(id => !ids.delete(read.text(id, 'member_id'))) || ids.size) throw new TeamResponseError('assignment result')
      }
      return { ...envelope(row), selected_count, changed_count }
    },
    async memberBirthGroups(memberId: string, page: number, archived: boolean, signal?: AbortSignal): Promise<BirthGroupsPage> {
      const size = archived ? 1 : 6
      const row = read.object(await rpc('team_member_agent_groups_page', { p_member_id: memberId,
        p_lifecycle: archived ? 'archived' : 'active', p_page: page, p_page_size: size }, signal), 'birth groups')
      const rows = read.list(row.rows, 'rows').map((item): VisibleBirthGroup => {
        const value = read.object(item, 'birth group')
        if ('kind' in value) throw new TeamResponseError('birth group')
        return { id: read.text(value.id, 'group.id'), name: read.text(value.name, 'group.name'), counts: agentCounts(value.counts) }
      })
      if (new Set(rows.map(group => group.id)).size !== rows.length) throw new TeamResponseError('birth groups')
      const privateGroup = row.private === null ? null : read.object(row.private, 'private')
      const restricted = row.restricted === null ? null : read.object(row.restricted, 'restricted')
      if ([privateGroup, restricted].some(value => value && ('id' in value || 'name' in value))) throw new TeamResponseError('birth group summary')
      return { ...envelope(row), ...pagination(row, page, size, rows), rows,
        private: privateGroup && { counts: agentCounts(privateGroup.counts) },
        restricted: restricted && { group_count: count(restricted.group_count, 'group_count'), counts: agentCounts(restricted.counts) },
        owner_counts: agentCounts(row.owner_counts) }
    },
    async memberGroupAgents(memberId: string, group: BirthGroupScope, signal?: AbortSignal): Promise<Envelope & { rows: AgentPreview[] }> {
      if (group.kind !== 'group' && group.kind !== 'private') throw new TeamApiError('not_authorized')
      const row = read.object(await rpc('team_agents_page', { p_owner_id: memberId,
        ...(group.kind === 'group' ? { p_birth_group_ids: [group.id] } : { p_include_private: true }), p_page: 1, p_page_size: 5 }, signal), 'group agents')
      const rows = read.list(row.rows, 'rows').map((item): AgentPreview => {
        const value = read.object(item, 'agent'), status = read.object(value.status, 'status')
        if (status.bucket !== 'working' && status.bucket !== 'waiting' && status.bucket !== 'idle') throw new TeamResponseError('status.bucket')
        return { id: read.text(value.id, 'agent.id'), name: read.text(value.name, 'agent.name'),
          avatar: read.nullableText(value.avatar, 'agent.avatar'), bucket: status.bucket }
      })
      if (rows.length > 5) throw new TeamResponseError('group agents')
      return { ...envelope(row), rows }
    },
  }
}
export type TeamOrgApi = ReturnType<typeof createTeamOrgApi>

export function departmentPath(nodes: Department[], id: string | null) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const parts = []
  let node = id ? byId.get(id) : undefined
  for (let depth = 0; node && depth < 8; depth++) {
    parts.unshift(node.name)
    node = node.parent_id ? byId.get(node.parent_id) : undefined
  }
  return parts
}
