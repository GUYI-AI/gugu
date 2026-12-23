import { describe, expect, it, vi } from 'vitest'
import { createTeamApi, type TeamRequest } from '../../../apps/desktop/src/session/shared/team/api'
import { TeamApiError, TeamResponseError } from '../../../apps/desktop/src/session/shared/team/errors'
import { myUsage, currentContext, members, profile, directorySummary } from '../../../apps/desktop/src/session/shared/team/readers'
import { creditDecimal as cd } from '@gugu/core/billing/creditAmount'
import { mockTeamApi, teamContext, teamSignIn, teamProfile } from '../../fixtures/teamEdition'

describe('team HTTP contract boundary', () => {
  it('reads one permitted member page without inventing absent emails or mixing cap and membership revisions', async () => {
    const data = await mockTeamApi().directorySummary()
    const transport = vi.fn(async (_request: TeamRequest) => ({ ok: true, data }))
    const result = await createTeamApi(transport).directorySummary({ query: '林', cursor: 'opaque-page', limit: 50 })
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'team-billing', method: 'GET', action: 'directory',
      body: { query: '林', cursor: 'opaque-page', limit: 50 } }))
    expect(result.members[0]).toMatchObject({ cap_revision: 17, membership_revision: 93, revision: 93, gugu_number: 635812 })
    expect(result.members[0]).not.toHaveProperty('email')
    expect(result.team_balance_credits).toBe('1236')
    expect(directorySummary({ ...data, team_balance_credits: '-0.02' }).team_balance_credits).toBe('-0.02')
  })
  it('preserves administrator emails but rejects inconsistent counts, duplicate identities and malformed directory values', async () => {
    const data = await mockTeamApi('admin').directorySummary()
    expect(directorySummary(data).members[0].email).toBe('lin@example.test')
    const person = data.members[0]
    for (const changed of [
      { matching_count: data.total_count + 1 }, { matching_count: 0 }, { next_cursor: '' },
      ...[undefined, '635812', -1, 0, 1.5, 2147483648].map(gugu_number => ({ members: [{ ...person, gugu_number }] })),
      { members: [person, person] }, { members: [{ ...person, email: null }] },
      { members: [{ ...person, membership_revision: 1 }] }, { members: [{ ...person, cap_revision: undefined }] },
      { members: [{ ...person, used_credits: '-1' }] }, { members: [{ ...person, cap_credits: '-1' }] },
      { members: [{ ...person, stop_reason: 'unknown-stop' }] }, { unit: { version: 2, currency: 'USD', face_value: 1 } },
    ]) expect(() => directorySummary({ ...data, ...changed })).toThrow()
    expect(directorySummary({ ...data, members: [], matching_count: 0, next_cursor: null }).members).toEqual([])
  })
  it('posts one bounded billing read, matching seats by ID and rejecting missing or extra seats', async () => {
    const fixture = mockTeamApi('admin'), scope = (await fixture.myUsage()).scope
    const a = { member_id: 'a', cap_credits: '200', used_credits: '126', cap_revision: 19, scope }
    const b = { member_id: 'b', cap_credits: null, used_credits: '0', cap_revision: 5, scope }
    const data = { version: 1, team_id: 'team-ming', scope, unit: { version: 2, currency: 'CNY', face_value: 1 }, members: [b, a] }
    const transport = vi.fn(async (_request: TeamRequest) => ({ ok: true, data }))
    const api = createTeamApi(transport)
    expect(await api.memberUsageBatch(['a', 'b'])).toEqual({ team_id: 'team-ming', members: [b, a] })
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ action: 'member_usage_batch', method: 'POST', body: { member_ids: ['a', 'b'] } }))
    await expect(api.memberUsageBatch(['a', 'z'])).rejects.toThrow()
    await expect(api.memberUsageBatch(['a', 'a'])).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(api.memberUsageBatch(Array.from({ length: 101 }, (_, index) => String(index)))).rejects.toMatchObject({ code: 'invalid_request' })
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('posts only filtered-cap intent, no IDs or invented revisions, and rejects partial receipts', async () => {
    const result = { team_id: 'team-ming', selected_count: 125 }
    const transport = vi.fn(async (_request: TeamRequest) => ({ ok: true, data: result }))
    const api = createTeamApi(transport), change = { filter: { unit_ids: ['a'], roles: ['member' as const] }, expected_count: 125, cap_credits: cd('150.25') }
    expect(await api.setCapsFiltered(change, 'once')).toEqual(result)
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'team-billing', method: 'POST', action: 'set_caps_filtered',
      body: { ...change, idempotency_key: 'once' } }))
    result.selected_count = 124
    await expect(api.setCapsFiltered(change, 'once')).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('reads a ranked page with its departments and rejects gaps, duplicates and conflicting visibility', async () => {
    const { scope, unit } = await mockTeamApi('admin').directorySummary()
    const member = { name: 'Person', avatar: null, unit_ids: ['a', 'b'], used_credits: '10', cap_credits: null, cap_revision: 2 }
    const first = { ...member, rank: 11, member_id: 'one', identity_id: 'person-one', active_agent_count: 3 }
    const second = { ...member, rank: 12, member_id: 'two', identity_id: 'person-two', agent_count_bucket: 'dozens' }
    const rows: Record<string, unknown>[] = [first, second]
    const data = { version: 1, team_id: 'team-ming', page: 2, page_size: 10, total_count: 12, scope, unit, rows }
    const transport = vi.fn(async (_request: TeamRequest) => ({ ok: true, data }))
    const api = createTeamApi(transport), filter = { unit_ids: ['a'] }, signal = new AbortController().signal
    const result = await api.usageMemberPage(filter, 2, signal)
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'team-billing', method: 'POST',
      action: 'usage_member_page', body: { filter, page: 2 }, signal }))
    expect(result.rows).toMatchObject([{ rank: 11, identity_id: 'person-one', agents: 3, unit_ids: ['a', 'b'] }, { rank: 12, agents: 'dozens' }])
    for (const changed of [{ identity_id: null }, { rank: 10 }, { member_id: 'one' }, { active_agent_count: 22 }, { unit_ids: ['a', 'a'] },
      { agent_count_bucket: 'unknown' }, { used_credits: '-1' }]) {
      data.rows = [first, { ...second, ...changed }]
      await expect(api.usageMemberPage(filter, 2)).rejects.toBeInstanceOf(TeamResponseError)
    }
    data.rows = [first]
    await expect(api.usageMemberPage(filter, 2)).rejects.toBeInstanceOf(TeamResponseError)
    await expect(api.usageMemberPage(filter, 0)).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('accepts unprovisioned pending rows but never treats their membership ID as an Auth principal', () => {
    const person = { id: 'pending-membership', identity_id: null, name: '待加入成员', email: 'pending@example.test', role: 'member', revision: 0 }
    expect(members({ members: [{ ...person, state: 'provisioning' }], next_cursor: null }).members[0].identity_id).toBeNull()
    expect(() => members({ members: [{ ...person, state: 'active' }], next_cursor: null })).toThrow()
  })
  it('requires a matching membership revision in verified profiles; a profile names no Realtime namespace', () => {
    const value = teamProfile()
    expect(profile(value)).not.toHaveProperty('realtime_namespace')
    expect(() => profile({ ...value, membership_revision: value.membership_revision + 1 })).toThrow()
  })
  it('uses GET for reads, carries only the opaque cursor, and keeps personal cap headroom separate', async () => {
    const fixture = await mockTeamApi().myUsage()
    const transport = vi.fn(async (_request: TeamRequest) => ({ ok: true, data: fixture }))
    const result = await createTeamApi(transport).myUsage({ cursor: 'opaque:do-not-parse' })
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'team-billing', action: 'my_usage', method: 'GET', body: { cursor: 'opaque:do-not-parse' } }))
    expect(result.headroom_credits).toBe('74')
    expect(result).not.toHaveProperty('team_balance_credits')
  })
  it('uses financial cap revisions and sends a batch as one atomic command', async () => {
    const transport = vi.fn(async () => ({ ok: true, data: { members: [
      { member_id: 'a', cap_credits: '200', used_credits: '126', revision: 18, stop_reason: null },
      { member_id: 'b', cap_credits: null, used_credits: '1', revision: 1, stop_reason: null },
    ] } }))
    await createTeamApi(transport).setCaps([{ member_id: 'a', cap_credits: cd('200'), expected_revision: 17 }, { member_id: 'b', cap_credits: null, expected_revision: 0 }], 'command-fixture')
    expect(transport).toHaveBeenCalledOnce()
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST', action: 'set_caps', body: { idempotency_key: 'command-fixture',
      members: [{ member_id: 'a', cap_credits: '200', expected_revision: 17 }, { member_id: 'b', cap_credits: null, expected_revision: 0 }] } }))
  })
  it('rejects duplicate targets before sending and refuses a successful partial batch', async () => {
    const transport = vi.fn(async () => ({ ok: true, data: { members: [] } }))
    const api = createTeamApi(transport), member = { member_id: 'a', cap_credits: null, expected_revision: 0 }
    await expect(api.setCaps([member, member], 'k')).rejects.toMatchObject({ code: 'invalid_request' })
    expect(transport).not.toHaveBeenCalled()
    await expect(api.setCaps([member], 'k')).rejects.toMatchObject({ code: 'invalid_response' })
  })
  it.each(['team_member_monthly_cap_reached', 'team_credits_exhausted'])('preserves stable refusal %s without exposing server diagnostics', async reason => {
    const api = createTeamApi(async () => ({ ok: false, status: 409, error: { code: 'credits_exhausted', reason_code: reason, message: 'private gateway body' } }))
    const error = await api.context().catch(error => error)
    expect(error).toBeInstanceOf(TeamApiError)
    expect(error.reason_code).toBe(reason)
    expect(JSON.stringify(error)).not.toContain('private gateway body')
    expect(error.message).not.toContain('private gateway body')
  })
  it('does not accept a personal OAuth proof as the final team session', async () => {
    const value = teamSignIn(); value.session.user.app_metadata = {}
    await expect(createTeamApi(async () => ({ ok: true, data: value })).googleSignIn({ access_token: 'proof-only' })).rejects.toMatchObject({ code: 'team_identity_required' })
  })
  it('rejects a team-marked session whose Auth principal differs from the canonical member identity', async () => {
    const value = teamSignIn(); value.session.user.id = 'another-principal'
    await expect(createTeamApi(async () => ({ ok: true, data: value })).signIn('verified-receipt')).rejects.toMatchObject({ code: 'team_identity_required' })
  })
  it('never reports a completed disablement without all effective-access checks', async () => {
    const api = createTeamApi(async () => ({ ok: true, data: { state: 'complete', checks: { new_data_calls_denied: true, new_model_calls_denied: true, session_followups_stopped: false } } }))
    await expect(api.revocationResult('operation-fixture')).rejects.toMatchObject({ code: 'revocation_pending' })
  })
  it('preserves a small negative team balance while rejecting malformed money/record time', async () => {
    const usage = await mockTeamApi().myUsage()
    expect(() => myUsage({ ...usage, records: [{ ...usage.records[0], occurred_at: 'later' }] })).toThrow()
    expect(() => myUsage({ ...usage, records: [{ ...usage.records[0], credits: '-1' }] })).toThrow()
    expect(() => currentContext({ ...teamContext(), used_credits: NaN })).toThrow()
    const data = { ...await mockTeamApi().summary(), team_balance_credits: '-0.02' }
    expect((await createTeamApi(async () => ({ ok: true, data })).summary()).team_balance_credits).toBe('-0.02')
  })
  it.each(['2026-11-15T05:00:00Z', '2026-11-15T05:00:00.123456+00:00'])('accepts the UTC usage timestamp %s', async occurred_at => {
    const usage = await mockTeamApi().myUsage()
    expect(myUsage({ ...usage, records: [{ ...usage.records[0], occurred_at }] }).records[0].occurred_at).toBe(occurred_at)
  })
  it.each(['2026-11-15T13:00:00+08:00', '2026-11-15T05:00:00', '2026-11-15T25:00:00+00:00'])('rejects non-UTC or invalid usage timestamp %s', async occurred_at => {
    const usage = await mockTeamApi().myUsage()
    expect(() => myUsage({ ...usage, records: [{ ...usage.records[0], occurred_at }] })).toThrow()
  })
})

describe('team organization RPC adapters', () => {
  const base = { version: 1, team_id: 'team-ming', organization_revision: 2, tab: 'active',
    tab_counts: { active: 10_236, pending: 15, disabled: 10 }, page: 1024, page_size: 10, total_count: 10_236, total_is_estimate: false, has_next: false }
  const seat = { id: 'seat', identity_id: 'person', role: 'member', revision: 19, email: 'person@example.test', name: '林晓',
    avatar: null, gugu_number: 1234, unit_ids: ['unit-a', 'unit-b'], agent_counts: { agent_count: 1, working: 0, waiting: 1, idle: 0 } }
  it('requests the exact read shape and strips peer email for ordinary members', async () => {
    const rows = Array.from({ length: 6 }, (_, n) => ({ ...seat, id: String(n) }))
    const rpc = vi.fn(async () => ({ ...base, rows }))
    const api = createTeamApi(async () => undefined, rpc)
    const result = await api.roster({ tab: 'active', viewer: 'member', page: 1024, pageSize: 10,
      filter: { unit_ids: ['unit-a', 'unit-b'], include_unassigned: true, roles: ['member'], query: '林' } })
    expect(rpc).toHaveBeenCalledWith('team_org_members_page', { p_tab: 'active', p_unit_ids: ['unit-a', 'unit-b'],
      p_include_unassigned: true, p_roles: ['member'], p_query: '林', p_page: 1024, p_page_size: 10 }, undefined)
    expect(result.tab_counts).toEqual({ active: 10_236 })
    expect(result.rows[0]).not.toHaveProperty('email')
    expect(result.rows[0]).toMatchObject({ gugu_number: 1234, revision: 19, state: 'active' })
  })

  it('keeps the whole roster when a member discloses only a rough agent count', async () => {
    const { agent_counts: _counts, ...person } = seat
    const rows = [...Array.from({ length: 5 }, (_, n) => ({ ...seat, id: String(n) })), { ...person, id: 'private', agent_count_bucket: 'dozens' }]
    const page = await createTeamApi(async () => undefined, async () => ({ ...base, rows }))
      .roster({ tab: 'active', viewer: 'admin', page: 1024, pageSize: 10, filter: {} })
    expect(page.rows).toHaveLength(6)
    expect(page.rows[5]).toMatchObject({ id: 'private', agents: 'dozens' })
    expect(page.rows[0]).toMatchObject({ agents: { agent_count: 1, waiting: 1 } })
  })

  it('passes the complete exact filter and the separate outer organization revision to one assignment', async () => {
    const rpc = vi.fn(async () => ({ version: 1, team_id: 'team-ming', organization_revision: 3, request_id: 'once',
      changed_count: 26, result: { action: 'move', unit_id: 'unit-a', selected_count: 120 } }))
    const api = createTeamApi(async () => undefined, rpc)
    const request = { action: 'move' as const, unit_id: 'unit-a', filter: { unit_ids: ['unit-b'], query: '林' }, expected_count: 120 }
    expect(await api.assignMembers(request, 2, 'once')).toMatchObject({ selected_count: 120, changed_count: 26 })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('team_org_mutate', { p_action: 'members.assign', p_request_id: 'once',
      p_expected_revision: 2, p_payload: request })
  })

  it('rejects repeated departments on one person and an unknown rough agent count', async () => {
    const read = (row: object) => createTeamApi(async () => undefined, async () => ({ ...base, rows: Array.from({ length: 6 }, (_, n) => ({ ...seat, ...row, id: String(n) })) }))
      .roster({ tab: 'active', viewer: 'admin', page: 1024, pageSize: 10, filter: {} })
    await expect(read({ unit_ids: ['unit-a', 'unit-a'] })).rejects.toMatchObject({ field: 'unit_ids' })
    await expect(read({ unit_ids: ['unit-a', 2] })).rejects.toMatchObject({ field: 'unit_ids' })
    await expect(read({ agent_count_bucket: 'many' })).rejects.toMatchObject({ field: 'agent_count_bucket' })
  })

  it('reads department leaders and the two team rules, and writes each through the organization revision', async () => {
    const envelope = { version: 1, team_id: 'team-ming', organization_revision: 4 }
    const node = { id: 'unit-a', parent_id: null, name: '设计组', has_children: false, leader_member_id: 'seat', leader_name: '林晓', direct_member_count: 2, counts: { member_count: 3, agent_count: 2, working: 1, waiting: 0, idle: 1 } }
    const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => name === 'team_org_tree' ? { ...envelope, nodes: [node], totals: { ...node.counts, member_count: 9 }, unassigned: { ...node.counts, member_count: 1 },
      department_settings: { admins_create_root_units: false, allow_multiple_units: true } } : { ...envelope, organization_revision: 5, request_id: 'once', changed_count: 1, result: { unit_id: 'unit-a' } })
    const api = createTeamApi(async () => undefined, rpc)
    expect(await api.departments()).toMatchObject({ total: { member_count: 9 }, unassigned: { member_count: 1 }, settings: { admins_create_root_units: false, allow_multiple_units: true },
      nodes: [{ member_count: 3, agents: { agent_count: 2, working: 1 }, leader: { member_id: 'seat', name: '林晓' } }] })
    expect(await api.changeDepartment({ action: 'department.set_leader', payload: { unit_id: 'unit-a', leader_member_id: null } }, 4, 'once')).toMatchObject({ organization_revision: 5, unit_id: 'unit-a' })
    expect(await api.setDepartmentSettings({ allow_multiple_units: false }, 4, 'once')).toMatchObject({ organization_revision: 5 })
    expect(rpc.mock.calls.slice(1).map(([, args]) => args)).toEqual([
      { p_action: 'department.set_leader', p_request_id: 'once', p_expected_revision: 4, p_payload: { unit_id: 'unit-a', leader_member_id: null } },
      { p_action: 'department.settings', p_request_id: 'once', p_expected_revision: 4, p_payload: { allow_multiple_units: false } },
    ])
  })

  it('keeps the owner and birth group in a paged agent search, including private chats', async () => {
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ version: 1, team_id: 'team-ming',
      organization_revision: 4, page: 2, page_size: 7, total_count: 7, total_is_estimate: true, rows: [], has_more: false }))
    const api = createTeamApi(async () => undefined, rpc)
    const counts = { agent_count: 1, working: 1, waiting: 0, idle: 0 }
    const group = { kind: 'group' as const, id: 'room', name: 'Design', counts }
    await api.memberAgents('seat', group, 2, 7, undefined, 'test')
    await api.memberAgents('seat', { kind: 'private', counts }, 2, 7, undefined, 'test')
    await expect(api.memberAgents('seat', { kind: 'restricted', counts, group_count: 1 }, 2, 7, undefined, 'test')).rejects.toMatchObject({ code: 'not_authorized' })
    const scope = { p_page: 2, p_limit: 7, p_owner_id: 'seat', p_query: 'test' }
    expect(rpc.mock.calls.map(([name, args]) => [name, args])).toEqual([
      ['team_agents_search_page', { ...scope, p_birth_group_ids: ['room'] }],
      ['team_agents_search_page', { ...scope, p_include_private: true }],
    ])
  })

  it('validates group status counts against the unfiltered member page total', async () => {
    const page = { version: 1, team_id: 'team-ming', organization_revision: 4, page: 1, page_size: 1,
      total_count: 281, total_is_estimate: false, has_next: true, status_counts: { working: 35, waiting: 15, idle: 231 },
      rows: [{ id: 'agent', name: 'Assistant', avatar: null, status: { bucket: 'working' } }] }
    const api = createTeamApi(async () => undefined, async () => page)
    const group = { kind: 'group' as const, id: 'room', name: 'Design', counts: { agent_count: 1, working: 1, waiting: 0, idle: 0 } }
    expect((await api.memberAgents('seat', group, 1, 1)).counts).toEqual({ agent_count: 281, ...page.status_counts })
    page.status_counts.waiting++
    await expect(api.memberAgents('seat', group, 1, 1)).rejects.toBeInstanceOf(TeamResponseError)
  })

  it('reads agents by group: named groups page, private and hidden ones come beside them', async () => {
    const counts = { agent_count: 2, working: 1, waiting: 0, idle: 1 }, envelope = { version: 1, team_id: 'team-ming', organization_revision: 4 }
    const page = { page: 1, page_size: 6, total_count: 1, total_is_estimate: false, has_next: false }
    const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => name === 'team_member_agent_groups_page'
      ? { ...envelope, ...page, rows: [{ id: 'room', name: '测试群', counts }], private: { counts }, restricted: { group_count: 3, counts }, owner_counts: { agent_count: 6, working: 3, waiting: 0, idle: 3 } }
      : { ...envelope, ...page, page_size: 5, status_counts: { working: 0, waiting: 0, idle: 1 }, rows: [{ id: 'agent', name: '助手', avatar: null, status: { bucket: 'idle' } }] })
    const api = createTeamApi(async () => undefined, rpc), groups = await api.memberBirthGroups('seat', 1, false)
    expect(groups).toMatchObject({ agent_count: 6, total_count: 1, rows: [{ kind: 'group', id: 'room' }], others: [{ kind: 'private' }, { kind: 'restricted', group_count: 3 }] })
    await api.memberAgents('seat', groups.rows[0], 1, 5); await api.memberAgents('seat', groups.others[0], 1, 5); await api.memberAgents('seat', null, 1, 5)
    expect(rpc.mock.calls.slice(1).map(([, args]) => args)).toEqual([
      { p_owner_id: 'seat', p_birth_group_ids: ['room'], p_page: 1, p_page_size: 5 },
      { p_owner_id: 'seat', p_include_private: true, p_page: 1, p_page_size: 5 },
      { p_owner_id: 'seat', p_page: 1, p_page_size: 5 },
    ])
  })
})
