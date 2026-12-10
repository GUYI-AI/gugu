import { describe, expect, it, vi } from 'vitest'
import { createTeamApi, type TeamRequest } from '../../../apps/desktop/src/features/team/api'
import { TeamApiError, TeamResponseError } from '../../../apps/desktop/src/features/team/errors'
import { myUsage, currentContext, members, profile, directorySummary } from '../../../apps/desktop/src/features/team/readers'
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
  it('accepts ordinary peer redaction without fabricated money, and keeps S/A strict', async () => {
    const raw = await mockTeamApi().directorySummary()
    const own = raw.members[0], peer = raw.members[1]
    if (!('used_credits' in peer)) throw new Error('legacy fixture must contain financial keys')
    const { used_credits, cap_credits, cap_revision, stop_reason, ...peerIdentity } = peer
    const fixture = { ...raw, members: [{ ...own, usage_access: 'self' }, { ...peerIdentity, usage_access: 'redacted' }] }
    const viewer = { role: 'member' as const, memberId: own.id }
    expect(directorySummary(fixture, viewer).members[1]).toEqual({ ...peerIdentity, usage_access: 'redacted' })
    expect(directorySummary(raw, viewer).members[1]).toEqual({ ...peerIdentity, usage_access: 'redacted' })
    expect(directorySummary(fixture, viewer).members[0]).toHaveProperty('cap_revision', 17)
    expect(() => directorySummary(fixture, { role: 'admin', memberId: own.id })).toThrow()
    expect(() => directorySummary({ ...fixture, members: [{ ...peerIdentity, used_credits, cap_credits, cap_revision, stop_reason, usage_access: 'redacted' }] }, viewer)).toThrow()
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
    avatar: null, gugu_number: 1234, unit_id: 'unit-a', agent_counts: { agent_count: 1, working: 0, waiting: 1, idle: 0 } }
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

  const groupCounts = { agent_count: 1, working: 1, waiting: 0, idle: 0 }
  const privateCounts = { agent_count: 2, working: 0, waiting: 0, idle: 2 }
  const restrictedCounts = { agent_count: 3, working: 0, waiting: 3, idle: 0 }
  const ownerCounts = { agent_count: 6, working: 1, waiting: 3, idle: 2 }
  const groupPage = { version: 1, team_id: 'team-ming', organization_revision: 2,
    page: 1, page_size: 6, total_count: 1, total_is_estimate: false, has_next: false,
    rows: [{ id: 'visible-group', name: '同事群', counts: groupCounts }],
    private: { counts: privateCounts }, restricted: { group_count: 2, counts: restrictedCounts }, owner_counts: ownerCounts }

  it('reads the visible page and separate birth buckets without counting summaries as groups', async () => {
    const rpc = vi.fn(async () => groupPage)
    const api = createTeamApi(async () => undefined, rpc)
    const result = await api.memberBirthGroups('seat', 1, false)
    expect(result).toEqual({ team_id: 'team-ming', organization_revision: 2, page: 1, page_size: 6,
      total_count: 1, has_next: false, rows: groupPage.rows, private: groupPage.private,
      restricted: groupPage.restricted, owner_counts: ownerCounts })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('team_member_agent_groups_page', { p_member_id: 'seat',
      p_lifecycle: 'active', p_page: 1, p_page_size: 6 }, undefined)
  })

  it('reads archived owner totals even when none of the archived agents belong to a visible group', async () => {
    const archived = { ...groupPage, page_size: 1, total_count: 0, rows: [], private: { counts: privateCounts },
      restricted: { group_count: 2, counts: { agent_count: 3, working: 0, waiting: 0, idle: 3 } },
      owner_counts: { agent_count: 5, working: 0, waiting: 0, idle: 5 } }
    const rpc = vi.fn(async () => archived)
    const api = createTeamApi(async () => undefined, rpc)
    expect(await api.memberBirthGroups('seat', 1, true)).toMatchObject({ rows: [], total_count: 0, owner_counts: { agent_count: 5 } })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('team_member_agent_groups_page', { p_member_id: 'seat',
      p_lifecycle: 'archived', p_page: 1, p_page_size: 1 }, undefined)
  })

  it.each([
    { rows: [{ counts: privateCounts }] },
    { rows: [{ kind: 'restricted', id: 'foreign-group', name: '不可见群', counts: restrictedCounts }] },
    { private: { id: 'foreign-direct-chat', counts: privateCounts } },
    { restricted: { name: 'foreign-group', group_count: 2, counts: restrictedCounts } },
    { owner_counts: undefined },
  ])('rejects invalid or overexposed group projections', async patch => {
    const api = createTeamApi(async () => undefined, async () => ({ ...groupPage, ...patch }))
    await expect(api.memberBirthGroups('seat', 1, false)).rejects.toBeInstanceOf(TeamResponseError)
  })

  it('uses only approved birth filters for group and private previews and refuses a hidden-group scope', async () => {
    const rpc = vi.fn(async () => ({ ...groupPage, rows: [{ id: 'agent', name: '写代码', avatar: null, status: { bucket: 'working' } }] }))
    const api = createTeamApi(async () => undefined, rpc)
    const controller = new AbortController()
    expect(await api.memberGroupAgents('seat', { kind: 'group', id: 'visible-group' }, controller.signal))
      .toEqual({ team_id: 'team-ming', organization_revision: 2, rows: [{ id: 'agent', name: '写代码', avatar: null, bucket: 'working' }] })
    await api.memberGroupAgents('seat', { kind: 'private' })
    const unsupported = { kind: 'restricted', group_count: 2, counts: restrictedCounts } as unknown as Parameters<typeof api.memberGroupAgents>[1]
    await expect(api.memberGroupAgents('seat', unsupported)).rejects.toMatchObject({ code: 'not_authorized' })
    expect(rpc.mock.calls).toEqual([
      ['team_agents_page', { p_owner_id: 'seat', p_birth_group_ids: ['visible-group'], p_page: 1, p_page_size: 5 }, controller.signal],
      ['team_agents_page', { p_owner_id: 'seat', p_include_private: true, p_page: 1, p_page_size: 5 }, undefined],
    ])
  })

  it('passes the complete exact filter and the separate outer organization revision to one assignment', async () => {
    const rpc = vi.fn(async () => ({ version: 1, team_id: 'team-ming', organization_revision: 3, request_id: 'once',
      changed_count: 26, result: { unit_id: 'unit-a', selected_count: 120 } }))
    const api = createTeamApi(async () => undefined, rpc)
    const request = { unit_id: 'unit-a', filter: { unit_ids: ['unit-b'], query: '林' }, expected_count: 120 }
    expect(await api.assignMembers(request, 2, 'once')).toMatchObject({ selected_count: 120, changed_count: 26 })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('team_org_mutate', { p_action: 'members.assign', p_request_id: 'once',
      p_expected_revision: 2, p_payload: request })
  })
})
