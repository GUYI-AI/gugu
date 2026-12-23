import { creditDecimal as cd, creditFromUnits, creditUnits } from '@gugu/core/billing/creditAmount'
import type { AuthUser } from '../../apps/desktop/src/store/auth'
import type { TeamApi, TeamRole, TeamSignInResult, TeamProfile, CurrentTeamContext, TeamMember, TeamInvitation } from '../../apps/desktop/src/session/shared/team/types'
import type { Department, DepartmentSettings, RosterSeat } from '../../apps/desktop/src/session/shared/team/organization'
import { TeamApiError } from '../../apps/desktop/src/session/shared/team/errors'

/** The team runtime in a test (`vi.mock('@/features/team/runtime', …teamRuntimeDouble)`): its `teamApi` is `teamApiDouble.current`. */
export const teamApiDouble: { current: TeamApi | null } = { current: null }
export const teamRuntimeDouble = {
  teamApi: new Proxy({} as TeamApi, { get: (_target, key) => teamApiDouble.current![key as keyof TeamApi] }),
}

export const teamInvitationCapability = 'synthetic-team-invitation-'.repeat(2)
export function teamInvitationFixture(): TeamInvitation {
  const fragment = `?region=cn#invitation_token=${teamInvitationCapability}`
  return { invitation_id: 'invitation-fixture', state: 'invited', expires_at: '2099-11-01T00:05:00Z',
    operation_id: 'identity-operation-fixture', invitation_created: true,
    delivery: { operation_id: 'mail-operation-fixture', state: 'accepted', reason_code: 'smtp_accepted' },
    invitation_url: `https://website.example.test/team/invite${fragment}`,
    app_deep_links: { stable: `gugu://team/invite${fragment}`, beta: `gugu-beta://team/invite${fragment}`, dev: `gugu-dev://team/invite${fragment}` } }
}

export const teamUser: AuthUser = { id: 'team-person-lin', accountKind: 'team_member', nickname: '林晓', email: 'lin@example.test', bio: '', gugu_number: 635812 }
export const teamMonth = { starts_at: '2026-10-31T16:00:00Z', ends_at: '2026-11-30T16:00:00Z', timezone: 'Asia/Shanghai' as const, label: '2026-11' }
export const teamPeople: (TeamMember & { gugu_number: number })[] = [
  { id: 'member-lin', gugu_number: 635812, identity_id: teamUser.id, name: '林晓', email: teamUser.email, role: 'member', state: 'active', revision: 93 },
  { id: 'member-zhou', gugu_number: 635813, identity_id: 'team-person-zhou', name: '周宁', email: 'zhou@example.test', role: 'superadmin', state: 'active', revision: 4 },
  { id: 'member-xu', gugu_number: 635814, identity_id: 'team-person-xu', name: '许澄', email: 'xu@example.test', role: 'member', state: 'active', revision: 5 },
  { id: 'member-wang', gugu_number: 635815, identity_id: 'team-person-wang', name: '王乔', email: 'wang@example.test', role: 'member', state: 'disabled', revision: 8 },
]
export function teamContext(role: TeamRole = 'member'): CurrentTeamContext {
  return { kind: 'team', region: 'cn', team_id: 'team-ming', team_name: '明川研究院', member_id: 'member-lin', member_identity_id: teamUser.id,
    membership_revision: 93, role, member_state: 'active', cap_credits: cd('200'), used_credits: cd('126'), cap_revision: 17, scope: teamMonth, stop_reason: null }
}
export function teamProfile(role: TeamRole = 'member'): TeamProfile {
  return { membership_revision: 93,
    team: { id: 'team-ming', name: '明川研究院' }, membership: { ...teamPeople[0], identity_id: teamUser.id, role },
    profile: { name: teamUser.nickname, email: teamUser.email, avatar: null, bio: '' }, entitlements: { tier: 'plus' }, pending_email_change: null }
}
export function teamSignIn(role: TeamRole = 'member'): TeamSignInResult {
  return { team: teamProfile(role).team, membership: teamProfile(role).membership, context: teamContext(role),
    session: { access_token: 'synthetic-team-access', refresh_token: 'synthetic-team-refresh', token_type: 'bearer', expires_in: 3600,
      user: { id: teamUser.id, app_metadata: { gugu_account_kind: 'team_member' }, user_metadata: {}, aud: 'authenticated', created_at: '2026-11-01T00:00:00Z' } } }
}
/** All fixture IDs/emails/tokens are synthetic. The production provider defaults to the regional HTTP API. */
export function mockTeamApi(role: TeamRole = 'member', overrides: Partial<TeamApi> = {}): TeamApi {
  const people = teamPeople.map(person => ({ ...person, ...(person.id === 'member-lin' ? { role } : {}) }))
  const caps = people.map((person, index) => ({ member_id: person.id, cap_credits: index === 3 ? null : cd(['200', '150', '100'][index]),
    used_credits: cd(['126', '80', '24', '40'][index]), cap_revision: 17 + index, scope: teamMonth }))
  let orgRevision = 1
  let units: Pick<Department, 'id' | 'parent_id' | 'name' | 'leader'>[] = [{ id: 'unit-dev', parent_id: null, name: '研发部', leader: null },
    { id: 'unit-mobile', parent_id: 'unit-dev', name: '移动小队', leader: null }, { id: 'unit-design', parent_id: null, name: '设计组', leader: null }]
  const placement = new Map([['member-lin', ['unit-mobile']], ['member-xu', ['unit-design']]])
  let settings: DepartmentSettings = { admins_create_root_units: false, allow_multiple_units: true }
  const agent_counts = { agent_count: 3, working: 1, waiting: 1, idle: 1 }
  const within = (id: string | undefined, root: string): boolean => id !== undefined && (id === root || within(units.find(unit => unit.id === id)?.parent_id ?? undefined, root))
  const countsOf = (member_count: number) => ({ member_count, agents: { agent_count: member_count * 3, working: member_count, waiting: member_count, idle: member_count } })
  const org = () => ({ team_id: 'team-ming', organization_revision: orgRevision })
  const filterActive = (filter: Parameters<TeamApi['roster']>[0]['filter']) => people.filter(person => {
    if (person.state !== 'active') return false
    const ids = placement.get(person.id) ?? [], q = filter.query?.toLowerCase()
    return (!filter.roles?.length || filter.roles.includes(person.role))
      && (!(filter.unit_ids?.length || filter.include_unassigned) || (ids.length ? ids.some(id => filter.unit_ids?.some(root => within(id, root))) : Boolean(filter.include_unassigned)))
      && (!q || person.name.toLowerCase().includes(q) || String(person.gugu_number) === q || (role !== 'member' && person.email.toLowerCase().includes(q)))
  })
  const own = () => caps[0]
  const stop = () => own().cap_credits !== null && creditUnits(own().cap_credits!) <= creditUnits(own().used_credits) ? 'team_member_monthly_cap_reached' as const : null
  return {
    departments: async () => ({ ...org(), total: countsOf(filterActive({}).length), unassigned: countsOf(filterActive({ include_unassigned: true }).length), settings,
      nodes: units.map(unit => ({ ...unit, has_children: units.some(item => item.parent_id === unit.id),
        direct_member_count: filterActive({}).filter(person => placement.get(person.id)?.includes(unit.id)).length, ...countsOf(filterActive({ unit_ids: [unit.id] }).length) })) }),
    roster: async ({ tab, filter, page, pageSize, multipleDepartments, directOnly }) => {
      if (role === 'member' && tab !== 'active') throw new TeamApiError('not_authorized')
      const allActive = filterActive({}), pending = people.filter(person => person.state === 'invited' || person.state === 'provisioning')
      const disabled = people.filter(person => person.state === 'disabled')
      const all: RosterSeat[] = tab === 'active' ? filterActive(filter).filter(person => !multipleDepartments || (placement.get(person.id) ?? []).length > 1)
        .filter(person => !directOnly || !filter.unit_ids || (placement.get(person.id) ?? []).includes(filter.unit_ids[0])).map(({ email, ...person }) => ({
        ...person, state: 'active', avatar: null, identity_id: person.identity_id!, unit_ids: placement.get(person.id) ?? [],
        agents: agent_counts, ...(role === 'member' ? {} : { email }),
      })) : tab === 'pending' ? pending.map(person => ({ ...person, state: 'invited', invited_at: '2026-11-01T00:00:00Z',
        invitation_expires_at: '2026-11-08T00:00:00Z', invitation_state: 'pending' })) : disabled.map(person => ({
        ...person, state: 'disabled', avatar: null, handoff: { availability: 'unavailable' },
      }))
      return { ...org(), rows: all.slice((page - 1) * pageSize, page * pageSize), page, page_size: pageSize, total_count: all.length,
        has_next: page * pageSize < all.length, tab, ...(directOnly ? { direct_agent_count: all.length * agent_counts.agent_count } : {}), tab_counts: { active: allActive.length, ...(role === 'member' ? {} : { pending: pending.length, disabled: disabled.length }) } }
    },
    assignMembers: async (request, revision) => {
      if (role === 'member') throw new TeamApiError('not_authorized')
      if (revision !== orgRevision) throw new TeamApiError('version_conflict')
      const ids = 'member_ids' in request ? request.member_ids : filterActive(request.filter).map(person => person.id)
      if ('expected_count' in request && ids.length !== request.expected_count) throw new TeamApiError('workspace_selection_changed')
      let changed_count = 0
      for (const id of ids) {
        const before = placement.get(id) ?? [], unit = request.unit_id
        if (request.action === 'join' && !settings.allow_multiple_units && before.length) throw new TeamApiError('workspace_multiple_units_disabled')
        const after = request.from_unit_id ? [...new Set(before.map(item => item === request.from_unit_id ? unit! : item))] : request.action === 'join' ? [...new Set([...before, unit!])] : request.action === 'remove' ? before.filter(item => item !== unit) : unit ? [unit] : []
        if (after.join() === before.join()) continue
        placement.set(id, after)
        changed_count++
      }
      orgRevision++
      return { ...org(), selected_count: ids.length, changed_count }
    },
    changeDepartment: async ({ action, payload }, revision) => {
      if (role === 'member') throw new TeamApiError('not_authorized')
      if (revision !== orgRevision) throw new TeamApiError('version_conflict')
      const unit_id = 'unit_id' in payload ? payload.unit_id : `unit-${revision}`, unit = units.find(item => item.id === unit_id)!
      const siblings = 'name' in payload ? units.filter(item => item.parent_id === ('parent_id' in payload ? payload.parent_id : unit.parent_id) && item.id !== unit_id) : []
      if ('name' in payload && siblings.some(item => item.name === payload.name)) throw new TeamApiError('workspace_duplicate_unit_name')
      if (action === 'department.create') units = [...units, { id: unit_id, parent_id: payload.parent_id, name: payload.name, leader: null }]
      else if (action === 'department.rename') unit.name = payload.name
      else if (action === 'department.move') unit.parent_id = payload.parent_id
      else if (action === 'department.set_leader') {
        const person = people.find(item => item.id === payload.leader_member_id)
        unit.leader = person ? { member_id: person.id, name: person.name } : null
      } else {
        units = units.filter(item => item.id !== unit_id)
        for (const item of units) if (item.parent_id === unit_id) item.parent_id = payload.reassign.child_parent_id
        for (const [id, ids] of placement) placement.set(id, ids.flatMap(item => item === unit_id ? payload.reassign.member_unit_id ?? [] : item))
      }
      orgRevision++
      return { ...org(), unit_id }
    },
    searchAgents: async (query, limit) => {
      const found = filterActive({}).map(person => ({ id: `agent-${person.id}`, name: `${person.name}的助手`, avatar: null, bucket: 'working' as const,
        owner: { member_id: person.id, name: person.name } })).filter(agent => agent.name.includes(query))
      return { ...org(), rows: found.slice(0, limit), total_count: found.length, total_is_estimate: false }
    },
    setDepartmentSettings: async (change, revision) => {
      if (role !== 'superadmin') throw new TeamApiError('not_authorized')
      if (revision !== orgRevision) throw new TeamApiError('version_conflict')
      settings = { ...settings, ...change }
      orgRevision++
      return org()
    },
    memberBirthGroups: async (_memberId, page, archived) => ({ ...org(), page, page_size: archived ? 1 : 6,
      total_count: archived ? 0 : 1, has_next: false, agent_count: archived ? 0 : 3, rows: archived ? [] : [
        { kind: 'group', id: 'group-fixture', name: '测试群', counts: { agent_count: 2, working: 1, waiting: 1, idle: 0 } },
      ], others: archived ? [] : [
        { kind: 'restricted', group_count: 1, counts: { agent_count: 1, working: 0, waiting: 0, idle: 1 } },
      ] }),
    memberAgents: async (_memberId, _group, page, size) => ({ ...org(), page, page_size: size, total_count: 1, counts: { agent_count: 1, working: 1, waiting: 0, idle: 0 }, has_next: false, rows: [{ id: 'agent-fixture', name: '测试智能体', avatar: null, bucket: 'working' }] }),
    memberUsageBatch: async ids => {
      if (role === 'member') throw new TeamApiError('not_authorized')
      return { team_id: 'team-ming', members: ids.map(id => {
        const cap = caps.find(value => value.member_id === id)
        if (!cap) throw new TeamApiError('workspace_member_unavailable')
        return { ...cap }
      }) }
    },
    setCapsFiltered: async input => {
      if (role === 'member') throw new TeamApiError('not_authorized')
      const selected = filterActive(input.filter)
      if (selected.length !== input.expected_count) throw new TeamApiError('workspace_selection_changed')
      for (const person of selected) {
        const cap = caps.find(value => value.member_id === person.id)!
        cap.cap_credits = input.cap_credits; cap.cap_revision++
      }
      return { team_id: 'team-ming', selected_count: selected.length }
    },
    topupQuote: async input => ({ id: 'quote-fixture', teamId: input.teamId, credits: input.credits, discountRate: input.credits >= 1000 ? '0.90' : input.credits >= 500 ? '0.95' : '1.00',
      amountCny: (input.credits * (input.credits >= 1000 ? .9 : input.credits >= 500 ? .95 : 1) - (input.couponCode ? 50 : 0)).toFixed(2),
      couponCode: input.couponCode ?? null, couponDiscountCny: input.couponCode ? '50.00' : '0.00', expiresAt: Date.now() + 600000 }),
    topupOrder: async (teamId, id) => ({ id, teamId, credits: 500, amountCny: '425.00', status: 'pending' }),
    context: async () => ({ ...teamContext(role), cap_credits: own().cap_credits, cap_revision: own().cap_revision, stop_reason: stop() }), profile: async () => teamProfile(role),
    challenge: async () => ({ challenge_id: 'challenge-fixture', expires_at: '2099-11-01T00:05:00Z', resend_after_seconds: 0 }),
    verify: async () => ({ verification_receipt: 'receipt-fixture', expires_at: '2099-11-01T00:05:00Z' }),
    create: async () => teamSignIn('superadmin'), signIn: async () => teamSignIn(role), googleSignIn: async () => teamSignIn(role),
    directory: async input => ({ members: people.filter(person => person.state === 'active' && (!input?.query || person.name.includes(input.query))).map(person => ({ identity_id: person.identity_id!, name: person.name, avatar: null, role: person.role })), next_cursor: null }),
    members: async input => ({ members: people.filter(person => person.state === input.state).map(person => ({ ...person })), next_cursor: null }),
    invite: async () => teamInvitationFixture(),
    resendInvitation: async () => teamInvitationFixture(),
    revokeInvitation: async id => { const person = people.find(person => person.id === id)!; person.state = 'revoked' as never; person.revision++
      return { membership: { state: 'revoked', revision: person.revision } } },
    invitationInfo: async () => ({ invitation_id: 'invitation-fixture', team_id: 'team-ming', team_name: '明川研究院', region: 'cn', email_hint: 'l***@example.test', expires_at: '2099-11-01T00:05:00Z', state: 'invited' }),
    acceptInvitation: async () => teamSignIn(role),
    setRole: async (id, next, revision) => { const person = people.find(person => person.id === id)!; person.role = next; person.revision = revision + 1
      return { membership: { ...person, identity_id: person.identity_id!, role: next, revision: revision + 1 } } },
    disable: async id => { const person = people.find(person => person.id === id)!; person.state = 'disabled'; person.revision++
      return { membership: { state: 'disabled', revision: person.revision }, handoff: { recipient_member_id: 'member-zhou' }, revocation: { state: 'revoking', operation_id: 'revocation-fixture' } } },
    revocationResult: async () => ({ state: 'complete', operation_id: 'revocation-fixture', checks: { new_data_calls_denied: true, new_model_calls_denied: true, session_followups_stopped: true } }),
    restore: async (_id, revision) => ({ membership: { state: 'active', revision: revision + 1 }, requires_sign_in: true }),
    changeEmail: async () => ({ challenge_id: 'change-fixture', expires_at: '2099-11-01T00:05:00Z', state: 'pending' }),
    confirmEmailChange: async () => ({ state: 'changed', requires_sign_in: true }),
    myUsage: async () => ({ used_credits: own().used_credits, cap_credits: own().cap_credits,
      headroom_credits: own().cap_credits === null ? null : creditFromUnits(creditUnits(own().cap_credits!) > creditUnits(own().used_credits) ? creditUnits(own().cap_credits!) - creditUnits(own().used_credits) : 0n), scope: teamMonth, stop_reason: stop(),
      records: [{ id: 'record-fixture', occurred_at: '2026-11-14T06:00:00Z', label: '模型调用', credits: cd('0.4') }], next_cursor: null }),
    summary: async () => ({ team_balance_credits: cd('1236'), unit: { version: 2, currency: 'CNY', face_value: 1 }, revision: 7,
      members: caps.map(cap => ({ ...cap })) }),
    usageMemberPage: async (filter, page) => {
      const members = filterActive(filter).map(person => ({ ...caps.find(cap => cap.member_id === person.id)!, identity_id: person.identity_id!, name: person.name,
        avatar: null, unit_ids: placement.get(person.id) ?? [], agents: agent_counts.agent_count }))
        .sort((a, b) => Number(b.used_credits) - Number(a.used_credits) || a.member_id.localeCompare(b.member_id))
      const start = (page - 1) * 10
      return { team_id: 'team-ming', total_count: members.length, rows: members.slice(start, start + 10).map((member, i) => ({ ...member, rank: start + i + 1 })) }
    },
    directorySummary: async input => {
      const active = people.filter(person => person.state === 'active')
      const query = input?.query?.trim().toLowerCase()
      const matched = active.filter(person => !query || person.name.toLowerCase().includes(query)
        || (/^[0-9]{1,9}$/.test(query) && person.gugu_number === Number(query))
        || (role !== 'member' && person.email.toLowerCase().includes(query)))
      const after = input?.cursor ? matched.findIndex(person => person.id === input.cursor) + 1 : 0
      const selected = matched.slice(after, after + (input?.limit ?? 50))
      return { team_id: 'team-ming', team_name: '明川研究院', total_count: active.length, matching_count: matched.length,
        team_balance_credits: cd('1236'), billing_revision: 7, scope: teamMonth, unit: { version: 2, currency: 'CNY', face_value: 1 },
        members: selected.map(person => { const cap = caps.find(cap => cap.member_id === person.id)!; return {
          id: person.id, identity_id: person.identity_id!, name: person.name, avatar: null, role: person.role, gugu_number: person.gugu_number,
          revision: person.revision, membership_revision: person.revision, ...(role !== 'member' ? { email: person.email } : {}),
          used_credits: cap.used_credits, cap_credits: cap.cap_credits, cap_revision: cap.cap_revision, stop_reason: null,
        } }), next_cursor: after + selected.length < matched.length ? selected.at(-1)!.id : null }
    },
    topupOrders: async input => {
      const orders = (['paid', 'paid', 'refunded', 'paid'] as const).map((status, index) => ({ out_trade_no: `gtt-fixture-${index}`,
        created_at: `2026-11-2${8 - index}T06:02:00Z`, credits: cd(index === 1 ? '500' : '100'), amount_cny: index === 1 ? '475.00' : '100.00', status }))
      const after = input?.cursor ? orders.findIndex(order => order.out_trade_no === input.cursor) + 1 : 0, page = orders.slice(after, after + (input?.limit ?? 20))
      return { orders: page, next_cursor: after + page.length < orders.length ? page.at(-1)!.out_trade_no : null }
    },
    setCaps: async members => {
      if (members.some(member => caps.find(cap => cap.member_id === member.member_id)?.cap_revision !== member.expected_revision)) throw new TeamApiError('version_conflict')
      for (const member of members) { const cap = caps.find(cap => cap.member_id === member.member_id)!; cap.cap_credits = member.cap_credits; cap.cap_revision++ }
      return { members: members.map(member => ({ member_id: member.member_id, cap_credits: member.cap_credits, used_credits: caps.find(cap => cap.member_id === member.member_id)!.used_credits, revision: member.expected_revision + 1, stop_reason: null })) }
    },
    ...overrides,
  }
}
