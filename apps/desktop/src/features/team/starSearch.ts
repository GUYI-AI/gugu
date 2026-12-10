import { TeamApiError } from './errors'
import type { DepartmentTree, TeamOrgApi } from './organization'
import type { TeamRole } from './types'

const SEARCH_LIMIT = 5

type Hit<K extends string> = { kind: K; id: string; name: string }
type SearchSection<T> = { rows: T[]; totalCount: number }
type StarSearchResults = {
  departments: SearchSection<Hit<'department'>>
  members: SearchSection<Hit<'member'> & { unitId: string | null }>
  groups: SearchSection<Hit<'group'>>
}

type StarSearchInput = {
  query: string
  teamId: string
  viewer: TeamRole
  tree: DepartmentTree
}

export async function searchTeamStarMap(
  api: Pick<TeamOrgApi, 'roster' | 'organizationGroups'>,
  { query, teamId, viewer, tree }: StarSearchInput,
  signal?: AbortSignal,
): Promise<StarSearchResults> {
  signal?.throwIfAborted()
  if (tree.team_id !== teamId) throw new TeamApiError('context_changed')
  const text = query.trim().normalize()
  if (!text) return { departments: { rows: [], totalCount: 0 }, members: { rows: [], totalCount: 0 }, groups: { rows: [], totalCount: 0 } }
  if ([...text].length > 254) throw new TeamApiError('invalid_request')

  const match = text.toLowerCase()
  const departments = tree.nodes.filter(({ name }) => name.normalize().toLowerCase().includes(match))
  const [members, groups] = await Promise.all([
    api.roster({ tab: 'active', filter: { query: text }, page: 1, pageSize: SEARCH_LIMIT, viewer }, signal),
    api.organizationGroups(text, 1, SEARCH_LIMIT, signal),
  ])
  signal?.throwIfAborted()
  if (members.team_id !== teamId || groups.team_id !== teamId) throw new TeamApiError('context_changed')

  return {
    departments: { totalCount: departments.length, rows: departments.slice(0, SEARCH_LIMIT).map(({ id, name }) => ({ kind: 'department', id, name })) },
    members: { totalCount: members.total_count, rows: members.rows.flatMap(seat => seat.state === 'active'
      ? [{ kind: 'member', id: seat.id, name: seat.name, unitId: seat.unit_id }] : []) },
    // Group results carry the real group ID, never an owner, DM, or hidden bucket.
    groups: { totalCount: groups.total_count, rows: groups.rows.map(({ id, name }) => ({ kind: 'group', id, name })) },
  }
}
