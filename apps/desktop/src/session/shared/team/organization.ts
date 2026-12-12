import type { TeamRole } from './types'
import { TeamApiError, TeamResponseError } from './errors'
import * as read from './readers'

export type RosterTab = 'active' | 'pending' | 'disabled'
export type RosterFilter = { unit_ids?: string[]; include_unassigned?: boolean; roles?: TeamRole[]; query?: string }
export type RosterQuery = { tab: RosterTab; filter: RosterFilter; page: number; pageSize: number; viewer: TeamRole
  /** Only people in more than one department. */
  multipleDepartments?: boolean
  /** Only people placed in the one chosen department (or in none), whoever is working there first. */
  directOnly?: boolean }
/** `from_unit_id`: move someone out of that department alone, keeping the others they are in. */
export type Assignment = { action: 'join' | 'remove' | 'move'; unit_id: string | null; from_unit_id?: string } & ({ member_ids: string[] } | { filter: RosterFilter; expected_count: number })
export type AgentCounts = { agent_count: number; working: number; waiting: number; idle: number }
export type AgentBucket = read.AgentBucket
/** Exact counts, or only a rough size when the person keeps their agents private. */
export type DisclosedAgents = AgentCounts | AgentBucket
type Seat = { id: string; name: string; role: TeamRole; revision: number }
export type ActiveSeat = Seat & { state: 'active'; identity_id: string; avatar: string | null; unit_ids: string[]
  gugu_number: number | null; agents: DisclosedAgents; email?: string
  /** In a `directOnly` read: how many of their agents count in that department. */
  department_agents?: AgentCounts }
export type PendingSeat = Seat & { state: 'invited' | 'provisioning'; email: string; invited_at: string | null
  invitation_state: string | null; invitation_expires_at: string | null }
export type DisabledSeat = Seat & { state: 'disabled'; identity_id: string | null; avatar: string | null; gugu_number: number | null; email: string
  handoff: { availability: 'unavailable' } | { availability: 'recorded'; recipient_member_id: string | null; recipient_name: string | null; state: 'pending' | 'complete' } }
export type RosterSeat = ActiveSeat | PendingSeat | DisabledSeat
export type Department = { id: string; parent_id: string | null; name: string; has_children: boolean; member_count: number; agents: AgentCounts
  /** The people in it directly, not in a department under it. */ direct_member_count: number
  leader: { member_id: string; name: string } | null }
export type DepartmentSettings = { admins_create_root_units: boolean; allow_multiple_units: boolean }
export type DepartmentCounts = Pick<Department, 'member_count' | 'agents'>
export type DepartmentCommand =
  | { action: 'department.create'; payload: { name: string; parent_id: string | null } }
  | { action: 'department.rename'; payload: { unit_id: string; name: string } }
  | { action: 'department.move'; payload: { unit_id: string; parent_id: string | null } }
  | { action: 'department.set_leader'; payload: { unit_id: string; leader_member_id: string | null } }
  /** `reassign`: where its people, agents and departments go. */
  | { action: 'department.delete'; payload: { unit_id: string
    reassign: { member_unit_id: string | null; agent_unit_id: string | null; child_parent_id: string | null } } }
type Envelope = { team_id: string; organization_revision: number }
type Pagination = { page: number; page_size: number; total_count: number; has_next: boolean }
export type RosterPage = Envelope & Pagination & { tab: RosterTab; tab_counts: { active: number; pending?: number; disabled?: number }; rows: RosterSeat[]
  /** In a `directOnly` read: the agents the viewer can see of everyone there, not only of this page. */
  direct_agent_count?: number }
export type DepartmentTree = Envelope & { nodes: Department[]; total: DepartmentCounts; unassigned: DepartmentCounts; settings: DepartmentSettings }
export type BirthGroup = { kind: 'group'; id: string; name: string; counts: AgentCounts } | { kind: 'restricted'; group_count: number; counts: AgentCounts } | { kind: 'private'; counts: AgentCounts }
/** `rows` pages over named groups; private chats and (own view only) hidden groups come whole beside every page. */
export type BirthGroupsPage = Envelope & Pagination & { rows: BirthGroup[]; others: BirthGroup[]; agent_count: number }
export type AgentPreview = { id: string; name: string; avatar: string | null; bucket: 'working' | 'waiting' | 'idle' }
export type AgentMatch = AgentPreview & { owner: { member_id: string; name: string } }
export type AgentMatches = Envelope & { rows: AgentMatch[]; total_count: number; total_is_estimate: boolean }
export type AssignmentReceipt = Envelope & { changed_count: number; selected_count: number }
export type TeamAgentsPage = Envelope & Pagination & { rows: AgentPreview[]; total_is_estimate?: boolean; counts?: AgentCounts }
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
function departmentCounts(value: unknown): DepartmentCounts {
  return { member_count: count(read.object(value, 'department.counts').member_count, 'member_count'), agents: agentCounts(value) }
}
function directAgents(value: unknown): AgentCounts {
  const row = read.object(value, 'department_agent_counts')
  const [working, waiting, idle] = (['working', 'waiting', 'idle'] as const).map(key => count(row[key], key))
  return { agent_count: working + waiting + idle, working, waiting, idle }
}
function disclosedAgents(row: Record<string, unknown>): DisclosedAgents {
  if (row.agent_count_bucket === undefined) return agentCounts(row.agent_counts)
  return read.agentBucket(row.agent_count_bucket)
}
function departmentSettings(value: unknown): DepartmentSettings {
  const row = read.object(value, 'department_settings')
  return { admins_create_root_units: bool(row.admins_create_root_units, 'admins_create_root_units'),
    allow_multiple_units: bool(row.allow_multiple_units, 'allow_multiple_units') }
}
function agentPreview(item: unknown): AgentPreview {
  const value = read.object(item, 'agent'), status = read.object(value.status, 'status')
  if (status.bucket !== 'working' && status.bucket !== 'waiting' && status.bucket !== 'idle') throw new TeamResponseError('status.bucket')
  return { id: read.text(value.id, 'agent.id'), name: read.text(value.name, 'agent.name'),
    avatar: read.nullableText(value.avatar, 'agent.avatar'), bucket: status.bucket }
}
function rosterSeat(value: unknown, tab: RosterTab, viewer: TeamRole, direct = false): RosterSeat {
  const row = read.object(value, 'seat'), id = read.text(row.id, 'seat.id'), name = read.text(row.name, 'seat.name')
  const base = { id, name, role: read.role(row.role), revision: count(row.revision, 'seat.revision') }
  if (tab === 'active') {
    return { ...base, state: 'active', identity_id: read.text(row.identity_id, 'identity_id'),
      avatar: read.nullableText(row.avatar, 'avatar'), unit_ids: read.unitIds(row.unit_ids),
      gugu_number: guguNumber(row.gugu_number), agents: disclosedAgents(row),
      ...(direct && row.department_agent_counts !== undefined ? { department_agents: directAgents(row.department_agent_counts) } : {}),
      ...(viewer === 'member' ? {} : { email: read.text(row.email, 'email') }) }
  }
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
      const { tab, filter, page, pageSize, viewer, multipleDepartments, directOnly } = input
      const row = read.object(await rpc('team_org_members_page', { p_tab: tab,
        p_unit_ids: filter.unit_ids ?? null, p_include_unassigned: filter.include_unassigned ?? false,
        p_roles: filter.roles ?? null, p_query: filter.query ?? '', p_page: page, p_page_size: pageSize,
        ...(multipleDepartments ? { p_multiple_units: true } : {}),
        ...(directOnly ? { p_direct_only: true } : {}),
      }, signal), 'roster')
      if (row.tab !== tab || (viewer === 'member' && tab !== 'active')) throw new TeamResponseError('tab')
      const sums = read.object(row.tab_counts, 'tab_counts'), active = count(sums.active, 'tab_counts.active')
      const tab_counts = viewer === 'member' ? { active } :
        { active, pending: count(sums.pending, 'tab_counts.pending'), disabled: count(sums.disabled, 'tab_counts.disabled') }
      const rows = read.list(row.rows, 'rows').map(value => rosterSeat(value, tab, viewer, directOnly))
      const meta = pagination(row, page, pageSize, rows)
      if (new Set(rows.map(seat => seat.id)).size !== rows.length || meta.total_count > tab_counts[tab]!) throw new TeamResponseError('roster rows')
      return { ...envelope(row), ...meta, tab, tab_counts, rows,
        ...(directOnly ? { direct_agent_count: count(row.direct_agent_count, 'direct_agent_count') } : {}) }
    },
    async departments(signal?: AbortSignal): Promise<DepartmentTree> {
      const row = read.object(await rpc('team_org_tree', {}, signal), 'organization tree')
      const nodes = read.list(row.nodes, 'nodes').map(value => {
        const node = read.object(value, 'department')
        return { id: read.text(node.id, 'department.id'), parent_id: read.nullableText(node.parent_id, 'parent_id'),
          name: read.text(node.name, 'department.name'), has_children: bool(node.has_children, 'has_children'),
          ...departmentCounts(node.counts), direct_member_count: count(node.direct_member_count, 'direct_member_count'),
          leader: node.leader_member_id === null ? null
            : { member_id: read.text(node.leader_member_id, 'leader_member_id'), name: read.text(node.leader_name, 'leader_name') } }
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
      return { ...envelope(row), nodes, total: departmentCounts(row.totals), unassigned: departmentCounts(row.unassigned),
        settings: departmentSettings(row.department_settings) }
    },
    async assignMembers(payload: Assignment, organizationRevision: number, requestId: string): Promise<AssignmentReceipt> {
      const row = read.object(await rpc('team_org_mutate', { p_request_id: requestId, p_expected_revision: organizationRevision,
        p_action: 'members.assign', p_payload: payload }), 'assignment')
      const result = read.object(row.result, 'result')
      const selected_count = count(result.selected_count, 'selected_count'), changed_count = count(row.changed_count, 'changed_count')
      const expected = 'member_ids' in payload ? payload.member_ids.length : payload.expected_count
      if (row.request_id !== requestId || selected_count !== expected || changed_count > selected_count
        || result.unit_id !== payload.unit_id || result.action !== payload.action) {
        throw new TeamResponseError('assignment result')
      }
      if ('member_ids' in payload) {
        const ids = new Set(payload.member_ids)
        if (read.list(result.member_ids, 'member_ids').some(id => !ids.delete(read.text(id, 'member_id'))) || ids.size) throw new TeamResponseError('assignment result')
      }
      return { ...envelope(row), selected_count, changed_count }
    },
    async changeDepartment({ action, payload }: DepartmentCommand, organizationRevision: number, requestId: string): Promise<Envelope & { unit_id: string }> {
      const row = read.object(await rpc('team_org_mutate', { p_request_id: requestId, p_expected_revision: organizationRevision,
        p_action: action, p_payload: payload }), 'department')
      const unit_id = read.text(read.object(row.result, 'result').unit_id, 'unit_id')
      if (row.request_id !== requestId || ('unit_id' in payload && unit_id !== payload.unit_id)) throw new TeamResponseError('department')
      return { ...envelope(row), unit_id }
    },
    async setDepartmentSettings(change: Partial<DepartmentSettings>, organizationRevision: number, requestId: string): Promise<Envelope> {
      const row = read.object(await rpc('team_org_mutate', { p_request_id: requestId, p_expected_revision: organizationRevision,
        p_action: 'department.settings', p_payload: change }), 'department settings')
      if (row.request_id !== requestId) throw new TeamResponseError('department settings')
      return envelope(row)
    },
    async memberBirthGroups(memberId: string, page: number, archived: boolean, signal?: AbortSignal, list?: { query: string; size: number }): Promise<BirthGroupsPage> {
      const size = archived ? 1 : list?.size ?? 6
      const row = read.object(await rpc('team_member_agent_groups_page', { p_member_id: memberId,
        p_lifecycle: archived ? 'archived' : 'active', ...(list?.query ? { p_query: list.query } : {}), p_page: page, p_page_size: size }, signal), 'birth groups')
      const rows = read.list(row.rows, 'rows').map((item): BirthGroup => {
        const value = read.object(item, 'birth group')
        return { kind: 'group', id: read.text(value.id, 'group.id'), name: read.text(value.name, 'group.name'), counts: agentCounts(value.counts) }
      })
      const others: BirthGroup[] = []
      if (row.private !== null) others.push({ kind: 'private', counts: agentCounts(read.object(row.private, 'private').counts) })
      if (row.restricted !== undefined && row.restricted !== null) {
        const hidden = read.object(row.restricted, 'restricted')
        others.push({ kind: 'restricted', group_count: count(hidden.group_count, 'group_count'), counts: agentCounts(hidden.counts) })
      }
      return { ...envelope(row), ...pagination(row, page, size, rows), rows, others, agent_count: agentCounts(row.owner_counts).agent_count }
    },
    /** Active agents whose name matches, with whoever each belongs to. */
    async searchAgents(query: string, limit: number, signal?: AbortSignal): Promise<AgentMatches> {
      const row = read.object(await rpc('team_agents_search_page', { p_query: query, p_limit: limit }, signal), 'agent search')
      const rows = read.list(row.rows, 'rows').map(item => {
        const owner = read.object(read.object(item, 'agent').owner, 'agent.owner')
        return { ...agentPreview(item), owner: { member_id: read.text(owner.member_id, 'owner.member_id'), name: read.text(owner.name, 'owner.name') } }
      })
      return { ...envelope(row), rows, total_count: count(row.total_count, 'total_count'), total_is_estimate: bool(row.total_is_estimate, 'total_is_estimate') }
    },
    /** A person's agents: all of them, or those born in one group or in private chats. */
    async memberAgents(memberId: string, group: BirthGroup | null, page: number, size: number, signal?: AbortSignal, query = ''): Promise<TeamAgentsPage> {
      if (group?.kind === 'restricted') throw new TeamApiError('not_authorized')
      if (query) {
        const row = read.object(await rpc('team_agents_search_page', { p_owner_id: memberId, p_page: page,
          ...(group?.kind === 'group' ? { p_birth_group_ids: [group.id] } : {}),
          ...(group?.kind === 'private' ? { p_include_private: true } : {}), p_query: query, p_limit: size }, signal), 'member agent search')
        const rows = read.list(row.rows, 'rows').map(agentPreview)
        if (row.page !== page || row.page_size !== size || rows.length > size || (row.has_more && rows.length !== size)) {
          throw new TeamResponseError('member agent search')
        }
        return { ...envelope(row), rows, page, page_size: size, total_count: count(row.total_count, 'total_count'),
          total_is_estimate: bool(row.total_is_estimate, 'total_is_estimate'), has_next: bool(row.has_more, 'has_more') }
      }
      const row = read.object(await rpc('team_agents_page', { p_owner_id: memberId, p_page: page,
        ...(group?.kind === 'group' ? { p_birth_group_ids: [group.id] } : {}),
        ...(group?.kind === 'private' ? { p_include_private: true } : {}), p_page_size: size }, signal), 'member agents')
      const rows = read.list(row.rows, 'rows').map(agentPreview)
      const counts = agentCounts({ ...read.object(row.status_counts, 'status_counts'), agent_count: row.total_count })
      return { ...envelope(row), ...pagination(row, page, size, rows), rows, counts }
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
