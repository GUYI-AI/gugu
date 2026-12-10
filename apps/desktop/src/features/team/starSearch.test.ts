import { describe, expect, it, vi } from 'vitest'
import { TeamApiError, TeamResponseError } from './errors'
import { createTeamOrgApi, type DepartmentTree, type TeamOrgRpc } from './organization'
import { searchTeamStarMap } from './starSearch'

const envelope = { version: 1, team_id: 'team', organization_revision: 2 }
const departmentTree: DepartmentTree = {
  ...envelope,
  memberCount: 10,
  nodes: Array.from({ length: 7 }, (_, i) => ({ id: `department-${i}`, name: `Café ${i}`, parent_id: null, has_children: false })),
}
const query = { query: '  Cafe\u0301  ', teamId: 'team', viewer: 'admin' as const, tree: departmentTree }
const page = (rows: unknown[], total_count = rows.length) => ({
  ...envelope, rows, page: 1, page_size: 5, total_count, total_is_estimate: false, has_next: total_count > 5,
})
const roster = () => ({
  ...page([{ id: 'seat-id', name: 'Café member', email: 'private@example.invalid', role: 'member', revision: 2,
    identity_id: 'identity-id', avatar: null, unit_id: 'department-0', gugu_number: 5,
    agent_counts: { agent_count: 0, working: 0, waiting: 0, idle: 0 } }]),
  tab: 'active', tab_counts: { active: 10, pending: 1, disabled: 0 },
})
const group = { id: 'actual-chat-id', name: 'Café group', agent_count: 2 }
const groupPage = () => page([group])

function withRpc(reply: TeamOrgRpc = async (name) => {
  if (name === 'team_org_members_page') return roster()
  if (name === 'team_org_groups_page') return groupPage()
  throw new Error(`Unexpected RPC: ${name}`)
}) {
  const rpc = vi.fn(reply)
  return { api: createTeamOrgApi(rpc), rpc }
}

describe('team star map search contract', () => {
  it('uses the tree and the existing member and group RPCs; returns exactly three independent sections and real IDs', async () => {
    const { api, rpc } = withRpc()
    const signal = new AbortController().signal
    const result = await searchTeamStarMap(api, query, signal)
    expect(rpc.mock.calls).toEqual([
      ['team_org_members_page', { p_tab: 'active', p_unit_ids: null, p_include_unassigned: false,
        p_roles: null, p_query: 'Café', p_page: 1, p_page_size: 5 }, signal],
      ['team_org_groups_page', { p_query: 'Café', p_page: 1, p_page_size: 5 }, signal],
    ])
    expect(result).toEqual({
      departments: { totalCount: 7, rows: departmentTree.nodes.slice(0, 5).map(({ id, name }) => ({ kind: 'department', id, name })) },
      members: { totalCount: 1, rows: [{ kind: 'member', id: 'seat-id', name: 'Café member', unitId: 'department-0' }] },
      groups: { totalCount: 1, rows: [{ kind: 'group', id: 'actual-chat-id', name: 'Café group' }] },
    })
  })

  it('uses the server’s visible group count, not the page length or any organization-wide hidden count', async () => {
    const visible = Array.from({ length: 5 }, (_, i) => ({ ...group, id: `chat-${i}` }))
    const { api } = withRpc(async name => name === 'team_org_members_page' ? roster() : {
      ...page(visible, 9), restricted: { group_count: 100, name: 'hidden' }, private: { id: 'never-a-result' },
    })
    expect((await searchTeamStarMap(api, query)).groups).toEqual({
      totalCount: 9, rows: visible.map(({ id, name }) => ({ kind: 'group', id, name })),
    })
  })

  it('makes no network calls on blank queries or when the department tree belongs to a previous team', async () => {
    const { api, rpc } = withRpc()
    await expect(searchTeamStarMap(api, { ...query, query: ' \n ' })).resolves.toEqual({
      departments: { rows: [], totalCount: 0 }, members: { rows: [], totalCount: 0 }, groups: { rows: [], totalCount: 0 },
    })
    await expect(searchTeamStarMap(api, { ...query, teamId: 'new-team' })).rejects.toMatchObject({ code: 'context_changed' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each([
    ['a private or hidden bucket', page([{ ...group, kind: 'restricted' }])],
    ['a repeated group', page([group, group])],
    ['a group absent from the birth cohort', page([{ ...group, agent_count: 0 }])],
  ])('rejects a malformed group payload: %s', async (_, malformed) => {
    const { api } = withRpc(async name => name === 'team_org_members_page' ? roster() : malformed)
    await expect(searchTeamStarMap(api, query)).rejects.toBeInstanceOf(TeamResponseError)
  })

  it('does not reinterpret a denied group read as no results, or show a cross-team response', async () => {
    const denied = new TeamApiError('not_authorized')
    const { api } = withRpc(async name => {
      if (name === 'team_org_members_page') return roster()
      throw denied
    })
    await expect(searchTeamStarMap(api, query)).rejects.toBe(denied)
    const { api: changed } = withRpc(async name => name === 'team_org_members_page' ? roster() : { ...groupPage(), team_id: 'previous-team' })
    await expect(searchTeamStarMap(changed, query)).rejects.toMatchObject({ code: 'context_changed' })
  })

  it('discards an outdated result even if the transport completes after cancellation', async () => {
    const controller = new AbortController()
    const { api } = withRpc(async name => {
      if (name === 'team_org_members_page') return roster()
      controller.abort()
      return groupPage()
    })
    await expect(searchTeamStarMap(api, query, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})
