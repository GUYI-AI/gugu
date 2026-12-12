import { dataClient, getCurrentAuthUserId } from '@/lib/supabase'
import { replica } from '@/lib/replica'
import type { CurrentTeamContext, TeamRole } from '../../session/shared/team/types'

export interface OrgDepartment { id: string; name: string; parent_id: string | null; has_children?: boolean }
export interface OrgPerson { id: string; identity_id: string; name: string; role: TeamRole; avatar: string | null; gugu_number: number | null; unit_id: string | null }
export interface OrgAgent { id: string; name: string; avatar: string | null; owner_id: string; owner_name: string; unit_id: string | null }
export interface OrgInactiveAssignment { id: string; name: string | null; state: 'disabled' | 'provisioning' | 'invited' }
export interface OrgRoom { id: string; name: string | null }
export interface OrgPost { id: string; kind: 'posted_as_agent'; occurred_at: string }
export const orgActions = ['create', 'rename', 'move', 'archive', 'assign', 'unassign'] as const
export type OrgAction = typeof orgActions[number]
export interface OrgAudit {
  revision: number; actor_member_id: string; actor_name: string | null; action: OrgAction
  target_id: string; target_name: string | null; old_unit_id: string | null; old_unit_name: string | null
  new_unit_id: string | null; new_unit_name: string | null; occurred_at: string
}
export interface OrgReceipt { team_id: string; revision: number; target_id: string }
export type OrgView = 'units' | 'path' | 'people' | 'unassigned' | 'directory' | 'audit' | 'inactive_assignments'
export interface OrgPage<T> { revision?: number; rows: T[]; next_cursor: string | null }
export const WORKSPACE = 'team-workspace'
type Scope = [teamId: string, memberRevision: number, role: TeamRole]
export const workspaceScope = (context: CurrentTeamContext): Scope => [context.team_id, context.membership_revision, context.role]
export class WorkspaceError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'WorkspaceError' }
}

function invalid(): never { throw new WorkspaceError('invalid_response') }
function row(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()
}
function text(value: unknown): string { return typeof value === 'string' ? value : invalid() }
function id(value: unknown): string { const result = text(value); return result.length > 0 && result.length <= 160 ? result : invalid() }
function optionalId(value: unknown): string | null { return value === null ? null : id(value) }
function optionalText(value: unknown): string | null { return value === null ? null : text(value) }
function auditLabel(value: unknown): string | null { return optionalText(value ?? null) }
function revision(value: unknown): number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : invalid() }
function timestamp(value: unknown): string { const at = text(value); return Number.isFinite(Date.parse(at)) ? at : invalid() }
function role(value: unknown): TeamRole { return value === 'member' || value === 'superadmin' || value === 'admin' ? value : invalid() }
function action(value: unknown): OrgAction {
  const known = orgActions.find(candidate => candidate === value)
  return known ?? invalid()
}
function department(value: unknown): OrgDepartment {
  const raw = row(value)
  if (raw.has_children !== undefined && typeof raw.has_children !== 'boolean') invalid()
  return { id: id(raw.id), name: text(raw.name), parent_id: optionalId(raw.parent_id), has_children: raw.has_children }
}
function person(value: unknown): OrgPerson {
  const raw = row(value)
  return { id: id(raw.id), identity_id: id(raw.identity_id), name: text(raw.name), role: role(raw.role), avatar: optionalText(raw.avatar),
    gugu_number: raw.gugu_number === null ? null : revision(raw.gugu_number), unit_id: optionalId(raw.unit_id) }
}
function agent(value: unknown): OrgAgent {
  const raw = row(value)
  return { id: id(raw.id), name: text(raw.name), avatar: optionalText(raw.avatar), owner_id: id(raw.owner_id),
    owner_name: text(raw.owner_name), unit_id: optionalId(raw.unit_id) }
}
function room(value: unknown): OrgRoom { const raw = row(value); return { id: id(raw.id), name: optionalText(raw.name) } }
function post(value: unknown): OrgPost {
  const raw = row(value)
  if (raw.kind !== 'posted_as_agent') invalid()
  return { id: id(raw.id), occurred_at: timestamp(raw.occurred_at), kind: raw.kind }
}
function audit(value: unknown): OrgAudit {
  const raw = row(value)
  return { revision: revision(raw.revision), actor_member_id: id(raw.actor_member_id), actor_name: optionalText(raw.actor_name),
    action: action(raw.action), target_id: id(raw.target_id), target_name: auditLabel(raw.target_name),
    old_unit_id: optionalId(raw.old_unit_id), old_unit_name: auditLabel(raw.old_unit_name),
    new_unit_id: optionalId(raw.new_unit_id), new_unit_name: auditLabel(raw.new_unit_name), occurred_at: timestamp(raw.occurred_at) }
}
function inactiveAssignment(value: unknown): OrgInactiveAssignment {
  const raw = row(value)
  if (raw.state !== 'disabled' && raw.state !== 'provisioning' && raw.state !== 'invited') invalid()
  return { id: id(raw.id), name: optionalText(raw.name), state: raw.state }
}
function validatePage<T>(raw: Record<string, unknown>, team: string, parse: (value: unknown) => T): OrgPage<T> {
  if (raw.version !== 1 || raw.team_id !== team || !Array.isArray(raw.rows) || raw.rows.length > 50) invalid()
  const cursor = optionalText(raw.next_cursor)
  if (cursor && cursor.length > 1024) invalid()
  return { rows: raw.rows.map(parse), next_cursor: cursor, revision: raw.revision === undefined ? undefined : revision(raw.revision) }
}

async function assertAccount(owner: string) {
  if (await getCurrentAuthUserId() !== owner) throw new WorkspaceError('context_changed')
}
async function call(owner: string, build: () => ReturnType<typeof dataClient.rpc>, signal?: AbortSignal) {
  await assertAccount(owner)
  const request = build()
  const { data, error } = await (signal ? request.abortSignal(signal) : request)
  await assertAccount(owner)
  if (error) throw new WorkspaceError(error.code === 'PGRST202' ? 'workspace_unsupported' : error.hint || error.code || 'unavailable')
  return row(data)
}

function orgReplica<T>(name: string, parse: (value: unknown) => T, verify?: (page: OrgPage<T>, unit: string | null) => void) {
  return replica({
    name, scope: 'account', tags: [WORKSPACE], keep: 0, refreshOnFocus: true,
    networkRead: async ({ signal }, owner, team: string, _memberRevision: number, _role: string, view: OrgView, unit: string | null,
      query: string, expected: number | null, cursor: string | null) => {
      const page = validatePage(await call(owner, () => dataClient.rpc('team_org_page', { p_view: view, p_container_id: unit,
        p_query: query, p_expected_revision: expected, p_after: cursor }), signal), team, parse)
      if (expected !== null && page.revision !== expected) throw new WorkspaceError('version_conflict')
      verify?.(page, unit)
      return page
    },
  })
}
function verifyDepartmentPath(page: OrgPage<OrgDepartment>, requested: string | null) {
  const { rows, revision: observedRevision, next_cursor: next } = page
  if (!requested || observedRevision === undefined || next !== null || rows.length === 0 || rows.length > 8 || rows.at(-1)?.id !== requested) invalid()
  const seen = new Set<string>()
  let parent: string | null = null
  for (const unit of rows) {
    if (unit.parent_id !== parent || seen.has(unit.id)) invalid()
    seen.add(unit.id)
    parent = unit.id
  }
}
export async function readActivityDepartmentPath(context: CurrentTeamContext, unitId: string, expected: number, signal: AbortSignal) {
  const raw = await call(context.member_identity_id, () => dataClient.rpc('team_org_page', {
    p_view: 'path', p_container_id: unitId, p_query: '', p_after: null, p_expected_revision: expected,
  }), signal)
  const page = validatePage(raw, context.team_id, department)
  verifyDepartmentPath(page, unitId)
  if (page.revision !== expected) throw new WorkspaceError('version_conflict')
  return page.rows
}
export const orgDepartments = orgReplica('teamOrgDepartments', department)
export const orgDepartmentPath = orgReplica('teamOrgDepartmentPath', department, verifyDepartmentPath)
export const orgPeople = orgReplica('teamOrgPeople', person)
export const orgInactiveAssignments = orgReplica('teamOrgInactiveAssignments', inactiveAssignment)
export const orgGovernanceAudit = orgReplica('teamOrgGovernanceAudit', audit)

export function orgPathArgs(context: CurrentTeamContext, unitId: string): Parameters<typeof orgDepartmentPath.key> {
  return [...workspaceScope(context), 'path', unitId, '', null, null]
}
export function refreshOrgPath(context: CurrentTeamContext, unitId: string) {
  return orgDepartmentPath.refresh(...orgPathArgs(context, unitId))
}
export function refreshOrgRoot(context: CurrentTeamContext, section: 'directory' | 'unassigned', placementChanged = false) {
  const scope = workspaceScope(context)
  const root = orgDepartments.refresh(...scope, 'units', null, '', null, null)
  if (!placementChanged) return root
  // A previously shown first people page can stay mounted; later pages reset after the write.
  // No need to refetch currently visible obsolete cursor keys before that reset.
  const visibleFirst = orgPeople.entries(...scope, section)
    .find(({ args }) => args[7] === null && orgPeople.isShown(...args))
  return visibleFirst ? Promise.all([root, orgPeople.refresh(...visibleFirst.args)]).then(() => undefined) : root
}


export const orgAgents = replica({
  name: 'teamOrgAgents', scope: 'account', tags: [WORKSPACE], keep: 0, refreshOnFocus: true,
  networkRead: async ({ signal }, owner, team: string, _memberRevision: number, _role: string, seat: string | null, unit: string | null,
    unassigned: boolean, query: string, cursor: string | null) =>
    validatePage(await call(owner, () => dataClient.rpc('team_agents_page', { p_owner_id: seat, p_unit_id: unit, p_unassigned: unassigned, p_query: query,
      p_after: cursor }), signal), team, agent),
})

export const orgAgentRooms = replica({
  name: 'teamOrgAgentRooms', scope: 'account', tags: [WORKSPACE], keep: 0, refreshOnFocus: true,
  networkRead: async ({ signal }, owner, team: string, _memberRevision: number, _role: string, agentId: string, cursor: string | null) => {
    const raw = await call(owner, () => dataClient.rpc('team_agent_rooms_page', { p_agent_id: agentId, p_after: cursor }), signal)
    if (raw.agent_id !== agentId) invalid()
    return validatePage(raw, team, room)
  },
})

async function readRoomActivity(owner: string, team: string, agentId: string, roomId: string, cursor: string | null,
  signal?: AbortSignal, limit?: number) {
  const raw = await call(owner, () => dataClient.rpc('team_agent_room_activity', {
    p_room_id: roomId, p_agent_id: agentId, p_before: cursor, p_limit: limit,
  }), signal)
  if (raw.room_id !== roomId || raw.agent_id !== agentId || raw.source !== 'shared_posts') invalid()
  return validatePage(raw, team, post)
}

export const orgRoomActivity = replica({
  name: 'teamOrgRoomActivity', scope: 'account', keep: 0, refreshOnFocus: true,
  networkRead: ({ signal }, owner, team: string, _memberRevision: number, _role: string, agentId: string, roomId: string, cursor: string | null) =>
    readRoomActivity(owner, team, agentId, roomId, cursor, signal),
})

export async function confirmTeamRoomOpen(context: CurrentTeamContext, agentId: string, roomId: string, signal: AbortSignal) {
  // A successful empty page confirms room access just as a nonempty one does.
  await readRoomActivity(context.member_identity_id, context.team_id, agentId, roomId, null, signal, 1)
}

export type OrgEdit = { requestId: string; expectedRevision: number; action: OrgAction; target?: string; parentOrUnit?: string; name?: string }
export async function mutateOrg(context: CurrentTeamContext, edit: OrgEdit): Promise<OrgReceipt> {
  const raw = await call(context.member_identity_id, () => dataClient.rpc('team_org_mutate', { p_request_id: edit.requestId, p_expected_revision: edit.expectedRevision,
    p_action: edit.action, p_target_id: edit.target ?? null, p_parent_or_unit_id: edit.parentOrUnit ?? null, p_name: edit.name ?? null }))
  if (raw.team_id !== context.team_id) invalid()
  return { team_id: context.team_id, revision: revision(raw.revision), target_id: id(raw.target_id) }
}

export interface OrgRecentPost extends OrgPost {
  agent_id: string; agent_name: string; owner_id: string; room_id: string; room_name: string | null
}
export type OrgRecentDays = 1 | 7 | 30
function recentPost(value: unknown): OrgRecentPost {
  const raw = row(value)
  return { ...post(value), agent_id: id(raw.agent_id), agent_name: text(raw.agent_name), owner_id: id(raw.owner_id),
    room_id: id(raw.room_id), room_name: optionalText(raw.room_name) }
}
export const orgRecentActivity = replica({
  name: 'teamOrgRecentActivity', scope: 'account', tags: [WORKSPACE], keep: 0, refreshOnFocus: true,
  networkRead: async ({ signal }, owner, team: string, _memberRevision: number, _role: string, unitId: string | null,
    agentId: string | null, days: OrgRecentDays, cursor: string | null) => {
    const raw = await call(owner, () => dataClient.rpc('team_agent_activity_overview', { p_unit_id: unitId, p_agent_id: agentId, p_days: days, p_after: cursor }), signal)
    if (raw.days !== days || raw.source !== 'recent_shared_posts') invalid()
    return validatePage(raw, team, recentPost)
  },
})
