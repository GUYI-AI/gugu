import { describe, expect, it, vi } from 'vitest'
import { teamCatalogTools } from '../../../../apps/desktop/electron/mcp/gugu-team-tools'

const own = '10000000-0000-4000-8000-000000000001'
const peer = '10000000-0000-4000-8000-000000000002'
const team = '10000000-0000-4000-8000-000000000003'
const ownSeat = '10000000-0000-4000-8000-000000000004'
const peerSeat = '10000000-0000-4000-8000-000000000005'
const agent = '10000000-0000-4000-8000-000000000006'
const unit = { version: 2, currency: 'CNY', face_value: 1 }
const scope = { label: '2026-12', timezone: 'Asia/Shanghai', starts_at: '2026-11-30T16:00:00Z', ends_at: '2026-12-31T16:00:00Z' }
const usage = { used_credits: '3', cap_credits: '5', headroom_credits: '2', scope, stop_reason: null, records: [], next_cursor: null }
const toolNames = ['team_info','team_members','team_usage']
const catalogExtra = { signal: new AbortController().signal } as never
function sample(role: 'superadmin' | 'admin' | 'member' | 'personal', hidden = false, disclosureReady = true,
  collision?: 'roster' | 'billing') {
  let allowed = true
  const captured: string[] = []
  const rosterRequests: Array<Record<string, unknown>> = []
  const billingRequests: URLSearchParams[] = []
  const person = { id: peerSeat, identity_id: peer, role: 'member', name: 'QA peer', email: 'not-requested@example.test', gugu_number: 45, avatar: null, unit_id: null, revision: 1,
    ...(hidden ? { agent_count_bucket: 'dozens', agent_counts: { agent_count: 47, working: 9, waiting: 0, idle: 38 } } : { agent_counts: { agent_count: 1, working: 1, waiting: 0, idle: 0 } }) }
  const matchingOtherMembers = Array.from({ length: 100 }, (_, index) => ({
    ...person, id: `20000000-0000-4000-8000-${String(index + 10).padStart(12, '0')}`,
    identity_id: `30000000-0000-4000-8000-${String(index + 10).padStart(12, '0')}`,
    name: `Name matching 45 (${index + 1})`, gugu_number: 145_000 + index,
  }))
  const getAuth = vi.fn(async () => allowed ? { userId: own, accessToken: 'fake-scoped-test-token' } : null)
  function rosterPage(sent: Record<string, unknown>) {
    rosterRequests.push(sent)
    const isCollision = collision === 'roster' && sent.p_page === 1
    if (role === 'member' && sent.p_tab !== 'active') return Response.json({ hint: 'not_authorized' }, { status: 403 })
    const selected = sent.p_query === '44'
      ? { ...person, id: ownSeat, identity_id: own, name: 'QA owner', gugu_number: 44 }
      : person
    const rows = isCollision ? matchingOtherMembers
      : sent.p_tab === 'pending' ? [{ ...selected, identity_id: null, gugu_number: null }] : [selected]
    return Response.json({ team_id: team, tab: sent.p_tab, rows, total_count: isCollision ? 101 : 1, has_next: isCollision })
  }
  function billingPage(parameters: URLSearchParams) {
    billingRequests.push(parameters)
    const isCollision = collision === 'billing' && !parameters.has('cursor')
    return Response.json({ ok: true, data: { unit, scope, team_id: team, team_name: 'QA team',
      total_count: isCollision ? 101 : 1, matching_count: isCollision ? 101 : 1, next_cursor: isCollision ? matchingOtherMembers.at(-1)!.id : null,
      billing_revision: 1, team_balance_credits: '123',
      members: (isCollision ? matchingOtherMembers : [person]).map(row => ({
        ...row, membership_revision: 1, used_credits: '9', cap_credits: null, cap_revision: 0, stop_reason: null })) } })
  }
  const fetcher: typeof fetch = async (input, init) => {
    const request = new URL(String(input)); const headers = new Headers(init?.headers)
    expect(request.origin).toBe('http://127.0.0.1:14929')
    expect(headers.get('authorization')).toBe('Bearer fake-scoped-test-token')
    const edge = request.pathname === '/functions/v1/team-billing'
    const action = edge ? request.searchParams.get('action') : request.pathname.split('/').at(-1)
    captured.push(String(action))
    const sent = init?.body ? JSON.parse(String(init.body)) : {}
    if (action === 'context') {
      return Response.json({ ok: true, data: role === 'personal' ? { kind: 'personal' } : {
        kind: 'team', team_id: team, team_name: 'QA team', member_id: ownSeat, member_identity_id: own,
        membership_revision: 1, role, member_state: 'active', region: 'cn', cap_revision: 0, ...usage,
      } })
    }
    if (action === 'team_disclosure_settings') return disclosureReady
      ? Response.json({ groups: 'self', agents: 'team', activity: 'self', extra: 'omit me' })
      : Response.json({ code: 'PGRST202' }, { status: 404 })
    if (action === 'team_org_members_page') return rosterPage(sent)
    if (action === 'team_agents_page') {
      expect(sent.p_owner_id).toBe(peerSeat)
      return Response.json(hidden ? { agent_count_bucket: 'dozens' } : { team_id: team, total_count: 1,
        rows: [{ id: agent, name: 'QA worker', avatar: 'https://example.test/omitted', owner: { member_id: peerSeat },
          status: { bucket: 'working', availability: 'online' } }] })
    }
    if (action === 'team_activity_page') {
      expect(sent).toMatchObject({ p_member_id: peerSeat, p_agent_user_id: agent, p_limit: 1 })
      if (role === 'member') return Response.json({ hint: 'workspace_agent_unavailable' }, { status: 404 })
      return Response.json({ events: [{ occurred_at: '2026-12-10T01:00:00Z', kind: 'agent_status', detail: { opaque: 'must not be returned' } }] })
    }
    if (action === 'my_usage') return Response.json({ ok: true, data: usage })
    if (action === 'directory' && role !== 'member') return billingPage(request.searchParams)
    if (action === 'orders' && role !== 'member') return Response.json({ ok: true, data: { orders: [],
      next_cursor: null } })
    throw new Error('unexpected unsigned or non-read request: ' + action)
  }
  const options = { supabaseUrl: 'http://127.0.0.1:14929', anonKey: 'fake-test-anon', getAuth, fetcher, signal: new AbortController().signal }
  const tools = (name?: string) => teamCatalogTools(options, name)
  const result = async (name: string, args: unknown = {}) => {
    const [row] = await tools(name)
    const content = (await row!.run(args, catalogExtra)).content[0]
    if (content?.type !== 'text') throw new Error('Expected a text reply')
    return JSON.parse(content.text)
  }
  return { tools, result, captured, rosterRequests, billingRequests, revoke: () => { allowed = false }, getAuth }
}
describe('team read catalog with unchanged backend permission contracts', () => {
  it.each(['superadmin','admin','member'] as const)('lists three only in the active team and scopes each URL for %s', async role => {
    const s = sample(role)
    expect((await s.tools()).map(x => x.name)).toEqual(toolNames)
    expect(await s.result('team_info')).toEqual({ team_name: 'QA team', role, disclosure: { groups: 'self', agents: 'team', activity: 'self' } })
    const member = await s.result('team_members', { member: 'gugu:45' })
    expect(member.member).toMatchObject({ user: 'user:' + peer, number: 'gugu:45' })
    expect((await s.result('team_members')).items[0]).toMatchObject({ number: 'gugu:45' })
    expect(s.rosterRequests[0]).toMatchObject({ p_page: 1, p_query: '45' })
    expect(member.agents[0]).toMatchObject({ user: 'user:' + agent, name: 'QA worker', status: 'working' })
    expect(member.agents[0].recent_activity).toEqual(role === 'member' ? null : { kind: 'agent_status', occurred_at: '2026-12-10T01:00:00Z' })
    expect(JSON.stringify(member)).not.toMatch(/not-requested|opaque|avatar/)
    const credits = await s.result('team_usage')
    if (role === 'member') {
      expect(credits.scope).toBe('self')
      expect(credits).not.toHaveProperty('team_balance_credits')
      expect(s.captured).not.toContain('directory')
      expect(s.captured).not.toContain('orders')
      await expect(s.result('team_usage', { member: 'gugu:45' })).rejects.toThrow('own')
      expect(s.captured).not.toContain('directory')
      const self = await s.result('team_usage', { member: 'gugu:44' })
      expect(self).toMatchObject({ scope: 'self', number: 'gugu:44', used_credits: '3' })
      expect(s.captured).not.toContain('directory')
    } else {
      expect(credits.team_balance_credits).toBe('123')
      expect(credits.members[0]).toMatchObject({ member: 'user:' + peer, number: 'gugu:45', used_credits: '9', cap_credits: null })
      expect(s.captured).toContain('orders')
      const one = await s.result('team_usage', { member: 'gugu:45' })
      expect(one.members).toMatchObject([{ member: 'user:' + peer, number: 'gugu:45', used_credits: '9' }])
      expect(one).not.toHaveProperty('topups')
      expect(s.billingRequests.at(-1)?.get('query')).toBe('45')
      expect(s.billingRequests.at(-1)?.has('cursor')).toBe(false)
    }
    expect(JSON.stringify(credits)).not.toMatch(/not-requested|example.test/)
  })
  it('uses only the backend bucket when an active peer has not disclosed their agents', async () => {
    const s = sample('member', true)
    const result = await s.result('team_members', { member: 'gugu:45' })
    expect(result).toMatchObject({ agent_count_bucket: 'dozens' })
    expect(result.member).not.toHaveProperty('agent_counts')
    expect(result).not.toHaveProperty('agents')
    expect(s.captured).not.toContain('team_activity_page')
  })
  it('personal accounts, other names, and revoked bindings cannot discover or replay team calls', async () => {
    const personal = sample('personal')
    expect(await personal.tools()).toEqual([])
    expect(await personal.tools('team_usage')).toEqual([])
    const org = sample('member')
    expect(await org.tools('group_info')).toEqual([])
    expect(org.captured).toEqual([])
    const [listed] = await org.tools('team_info')
    const before = org.captured.filter(name => name === 'team_disclosure_settings').length
    org.revoke()
    await expect(listed!.run({}, catalogExtra)).rejects.toThrow(/owner|member/i)
    expect(org.captured.filter(name => name === 'team_disclosure_settings')).toHaveLength(before)
  })
  it('refuses the older pre-disclosure service before calling any directory', async () => {
    const s = sample('member', false, false)
    await expect(s.tools('team_members')).rejects.toThrow('HTTP 404')
    expect(s.captured).toEqual(['context', 'team_disclosure_settings'])
  })
  it.each(['team_members', 'team_usage'])('refuses a UUID or bare number at the %s boundary', async tool => {
    const s = sample('superadmin')
    for (const member of ['user:' + peer, 'aid:' + peer, '45', 'gugu:045']) {
      await expect(s.result(tool, { member })).rejects.toThrow('gugu:<number>')
    }
    expect(s.rosterRequests).toEqual([])
    expect(s.billingRequests).toEqual([])
  })
  it('does not scan the roster after a fuzzy number collision fills the authorized first page', async () => {
    const s = sample('admin', false, true, 'roster')
    await expect(s.result('team_members', { member: 'gugu:45' })).rejects.toThrow('cannot be confirmed on the first page')
    expect(s.rosterRequests).toMatchObject([{ p_page: 1, p_query: '45' }])
    expect(s.captured).not.toContain('team_agents_page')
  })
  it('does not scan billing after a same-name-number collision fills the authorized first page', async () => {
    const s = sample('admin', false, true, 'billing')
    await expect(s.result('team_usage', { member: 'gugu:45' })).rejects.toThrow('cannot be confirmed on the first page')
    expect(s.billingRequests).toHaveLength(1)
    expect(s.captured).not.toContain('orders')
  })
  it('locates a disabled member on the single authorized page without a forbidden name query', async () => {
    const s = sample('admin')
    const result = await s.result('team_members', { status: 'disabled', member: 'gugu:45' })
    expect(result.member).toMatchObject({ number: 'gugu:45' })
    expect(s.rosterRequests).toMatchObject([{ p_tab: 'disabled', p_page: 1 }])
    expect(s.rosterRequests[0]).not.toHaveProperty('p_query')
    expect(s.captured).not.toContain('team_agents_page')
  })
  it('lists pending invites without inventing a number and respects visibility for a member', async () => {
    const admin = sample('admin')
    const pending = await admin.result('team_members', { status: 'pending' })
    expect(pending.items[0]).not.toHaveProperty('number')
    await expect(admin.result('team_members', { status: 'pending', member: 'gugu:45' })).rejects.toThrow('current team view')
    const ordinary = sample('member')
    await expect(ordinary.result('team_members', { status: 'disabled', member: 'gugu:45' })).rejects.toThrow('HTTP 403')
    expect(admin.captured).not.toContain('team_agents_page')
    expect(ordinary.captured).not.toContain('team_agents_page')
  })
  it('refuses unsupported aggregate periods and caller/team overrides instead of sending them', async () => {
    const s = sample('superadmin')
    const [usage] = await s.tools('team_usage')
    expect(usage!.inputSchema.properties).not.toHaveProperty('period')
    expect(usage!.inputSchema.properties).not.toHaveProperty('by')
    await expect(s.result('team_usage', { by: 'member' })).rejects.toThrow()
    await expect(s.result('team_usage', { period: 'current_month' })).rejects.toThrow()
    await expect(s.result('team_members', { team_id: team })).rejects.toThrow()
    expect(s.captured).not.toContain('directory')
    expect(s.captured).not.toContain('team_org_members_page')
  })
})
