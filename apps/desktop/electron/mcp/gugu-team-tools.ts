import { z } from 'zod'
import type { RuntimeAuth } from '@gugu/core'
import { egress } from '@gugu/core/shared/egress'
import { anySignal } from '@gugu/core/shared/anySignal'
import { decodeIdentityAddress } from '@gugu/core/shared/typedId.mjs'
import { createTeamApi, type TeamTransport } from '../../src/session/shared/team/api'
import * as read from '../../src/session/shared/team/readers'
import type { CurrentTeamContext } from '../../src/session/shared/team/types'
import { describeWindow, parseRows } from './list-window.mjs'
import type { CatalogTool } from './gugu-catalog-tools'

const roles = z.enum(['superadmin', 'admin', 'member'])
const rows = z.union([z.string(), z.number().int().positive()]).optional()
const member = z.string().trim().min(1).max(48).optional()
const membersInput = z.object({
  department: z.union([z.uuid(), z.literal('unassigned')]).optional(), role: roles.optional(),
  status: z.enum(['active', 'pending', 'disabled']).optional(), rows, name: z.string().trim().max(254).optional(), member,
}).strict()
const usageInput = z.object({ period: z.literal('current_month').optional(), by: z.literal('member').optional(), member, rows }).strict()
const personalPlansNote = 'Personal Claude or Codex subscriptions do not spend team credits and are not included.'
const disclosureSetting = z.enum(['self', 'admins', 'team'])
const agentBucket = z.enum(['up_to_10', 'dozens', 'about100', 'hundreds', 'thousands'])
const status = z.enum(['working', 'waiting', 'idle'])
const availability = z.enum(['online', 'offline', 'archived'])

interface TeamReadOptions {
  supabaseUrl: string
  anonKey: string
  /** Verifies the active owned Agent and its bound login on the host, not a caller-supplied identity. */
  getAuth(signal: AbortSignal): Promise<RuntimeAuth | null>
  signal: AbortSignal
  fetcher?: typeof egress.fetch
}

class TeamReadError extends Error {
  constructor(readonly status: number, readonly hint: unknown) { super(`Team read was refused (HTTP ${status}).`) }
}

function teamTransport({ supabaseUrl, anonKey, fetcher = egress.fetch }: TeamReadOptions, auth: RuntimeAuth, signal: AbortSignal, teamId?: string) {
  const base = supabaseUrl.replace(/\/$/, '')
  const headers = { apikey: anonKey, Authorization: `Bearer ${auth.accessToken}` }
  const json = (response: Response) => response.json().catch(() => { throw new Error('Invalid team read response.') })
  const teamBilling: TeamTransport = async ({ endpoint, action, method, body }) => {
    if (endpoint !== 'team-billing' || method !== 'GET') throw new Error('Team Agent tools only read team billing.')
    const parameters = new URLSearchParams({ action, ...(teamId ? { team_id: teamId } : {}) })
    for (const [key, value] of Object.entries(body ?? {})) if (value !== undefined) parameters.set(key, String(value))
    const response = await fetcher(`${base}/functions/v1/team-billing?${parameters}`, { method, headers, signal })
    return { ...read.object(await json(response), 'team billing'), status: response.status }
  }
  return {
    billing: createTeamApi(teamBilling),
    async rpc(name: 'team_disclosure_settings' | 'team_org_members_page' | 'team_agents_page' | 'team_activity_page', args: object = {}) {
      const response = await fetcher(`${base}/rest/v1/rpc/${name}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal })
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { hint?: unknown } | null
        throw new TeamReadError(response.status, payload?.hint)
      }
      return read.object(await json(response), name)
    },
  }
}

type TeamScope = ReturnType<typeof teamTransport> & { team: CurrentTeamContext; disclosure: ReturnType<typeof teamDisclosure> }
type MembersArgs = z.infer<typeof membersInput>
type UsageArgs = z.infer<typeof usageInput>

async function openTeam(options: TeamReadOptions, signal: AbortSignal): Promise<TeamScope | null> {
  const auth = await options.getAuth(signal)
  if (!auth) return null
  const reads = teamTransport(options, auth, signal)
  const team = await reads.billing.context(signal)
  if (team.kind !== 'team' || team.member_state !== 'active') return null
  if (team.member_identity_id !== auth.userId) throw new Error('The team identity does not match the signed-in owner.')
  // The same rollout must include #625; a pre-disclosure team directory is not safe to expose here.
  const disclosure = teamDisclosure(await reads.rpc('team_disclosure_settings'))
  return { ...teamTransport(options, auth, signal, team.team_id), team, disclosure }
}

function readWindow(value: string | number | undefined) {
  const win = parseRows(value, 20)
  if (!Number.isSafeInteger(win.from) || !Number.isSafeInteger(win.to) || win.to - win.from >= 50 || win.to > 2_000) {
    throw new Error('Choose up to 50 rows in the first 2,000; use a name or Gugu number to narrow the result.')
  }
  return win
}
function teamRows(reply: Record<string, unknown>, team: CurrentTeamContext) {
  if (reply.team_id !== team.team_id) throw new Error('The current team changed during the read.')
  return read.list(reply.rows, 'team rows').map(value => read.object(value, 'team row'))
}
function typedMember(value: string) {
  const address = decodeIdentityAddress(value, 'member')
  if (address.kind === 'user') z.uuid().parse(address.id)
  return address
}
function guguNumber(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? `gugu:${value}` : undefined
}
function memberPresentation(row: Record<string, unknown>) {
  const identity = row.identity_id
  const bucket = row.agent_count_bucket
  const count = bucket === undefined && row.agent_counts !== undefined ? read.object(row.agent_counts, 'agent counts') : null
  return {
    name: read.text(row.name, 'member name'), role: roles.parse(row.role),
    ...(typeof identity === 'string' ? { user: `user:${identity}` } : {}),
    ...(guguNumber(row.gugu_number) ? { number: guguNumber(row.gugu_number) } : {}),
    department: typeof row.unit_id === 'string' ? row.unit_id : null,
    ...(bucket !== undefined ? { agent_count_bucket: agentBucket.parse(bucket) } : {}),
    ...(count ? { agent_counts: { agent_count: read.revision(count.agent_count, 'agent count'), working: read.revision(count.working, 'working'),
      waiting: read.revision(count.waiting, 'waiting'), idle: read.revision(count.idle, 'idle') } } : {}),
  }
}

function memberFilters(args: MembersArgs) {
  return { p_tab: args.status ?? 'active', p_roles: args.role ? [args.role] : undefined,
    p_unit_ids: args.department && args.department !== 'unassigned' ? [args.department] : undefined, p_include_unassigned: args.department === 'unassigned',
    p_query: args.name ?? '' }
}

async function exactMember(scope: TeamScope, address: ReturnType<typeof typedMember>, filters: ReturnType<typeof memberFilters>) {
  const pageSize = 100
  // Existing server contract searches number/name, not exact identity UUID. Walk only the authorized team roster and
  // stop explicitly rather than mistaking a bounded scan or a substring match for a missing person.
  for (let page = 1; page <= 20; page += 1) {
    const reply = await scope.rpc('team_org_members_page', { ...filters, p_page: page, p_page_size: pageSize,
      p_query: address.kind === 'gugu' ? String(address.number) : filters.p_query })
    const row = teamRows(reply, scope.team).find(row => address.kind === 'user' ? row.identity_id === address.id : Number(row.gugu_number) === address.number)
    if (row) return row
    if (reply.has_next !== true) return null
  }
  throw new Error('Narrow this team member lookup by name or use its exact Gugu number.')
}

async function orgPage(scope: TeamScope, rpc: 'team_org_members_page' | 'team_agents_page', filters: object, win: ReturnType<typeof readWindow>) {
  const size = win.to - win.from + 1
  const page = Math.floor((win.from - 1) / size) + 1
  const reply = await scope.rpc(rpc, { ...filters, p_page: page, p_page_size: size })
  if (reply.agent_count_bucket !== undefined) return { bucket: agentBucket.parse(reply.agent_count_bucket) }
  const offset = (win.from - 1) % size
  const total = read.revision(reply.total_count, 'team rows total')
  const first = teamRows(reply, scope.team).slice(offset)
  const second = offset && first.length < size && win.from + first.length <= total
    ? teamRows(await scope.rpc(rpc, { ...filters, p_page: page + 1, p_page_size: size }), scope.team) : []
  const items = [...first, ...second].slice(0, size)
  return { window: describeWindow(win, total, items.length), items }
}

async function recentAgentActivity(scope: TeamScope, seat: string, agentId: string) {
  try {
    const reply = await scope.rpc('team_activity_page', { p_member_id: seat, p_agent_user_id: agentId, p_limit: 1 })
    const latest = read.list(reply.events, 'events')[0]
    if (latest === undefined) return null
    const event = read.object(latest, 'activity')
    // The legacy activity detail can contain arbitrary text, device/session IDs and private context. Do not emit it.
    return { kind: read.text(event.kind, 'event kind'), occurred_at: read.text(event.occurred_at, 'event time') }
  } catch (error) {
    if (error instanceof TeamReadError && error.status === 404 && error.hint === 'workspace_agent_unavailable') return null
    throw error
  }
}

async function teamMembers(scope: TeamScope, args: MembersArgs) {
  const win = readWindow(args.rows)
  const filters = memberFilters(args)
  if (!args.member) {
    const page = await orgPage(scope, 'team_org_members_page', filters, win)
    if (!page.items) throw new Error('Invalid team member list.')
    return { ...page.window, items: page.items.map(memberPresentation) }
  }
  const row = await exactMember(scope, typedMember(args.member), filters)
  if (!row) throw new Error('That member is not in your current team view.')
  const selected = memberPresentation(row)
  if (filters.p_tab !== 'active') return { member: selected }
  const seat = read.text(row.id, 'member seat')
  const page = await orgPage(scope, 'team_agents_page', { p_owner_id: seat, p_lifecycle: 'active' }, win)
  if (!page.items) {
    const { agent_counts: _counts, agent_count_bucket: _bucket, ...person } = selected
    return { member: person, agent_count_bucket: page.bucket }
  }
  // One read for each displayed agent only; cap burst concurrency without leaking private identities through probes.
  const agents = []
  for (let i = 0; i < page.items.length; i += 5) {
    agents.push(...await Promise.all(page.items.slice(i, i + 5).map(async row => {
      const owner = read.object(row.owner, 'agent owner')
      if (owner.member_id !== seat) throw new Error('Agent does not belong to the requested team member.')
      const id = read.text(row.id, 'agent id'), state = read.object(row.status, 'agent status')
      return { user: `user:${id}`, name: read.text(row.name, 'agent name'), status: status.parse(state.bucket),
        availability: availability.parse(state.availability), recent_activity: await recentAgentActivity(scope, seat, id) }
    })))
  }
  return { member: selected, ...page.window, agents }
}

async function readBillingMembers({ billing, team }: TeamScope, win: ReturnType<typeof readWindow>, target: unknown, query?: string) {
  const select: Awaited<ReturnType<typeof billing.directorySummary>>['members'] = []
  let cursor: string | undefined
  let offset = 0
  let total = 0
  let balance: string | undefined
  let period: CurrentTeamContext['scope'] = team.scope
  do {
    const page = await billing.directorySummary({ query, cursor, limit: 100 })
    if (page.team_id !== team.team_id) throw new Error('The current team changed during the read.')
    const start = Math.max(0, win.from - 1 - offset), stop = win.to - offset
    select.push(...(target ? page.members.filter(row => row.identity_id === target) : page.members.slice(start, stop)))
    offset += page.members.length
    total = page.matching_count
    balance = page.team_balance_credits
    period = page.scope
    cursor = page.next_cursor ?? undefined
  } while (cursor && (target ? !select.length && offset < 2_000 : offset < win.to))
  if (target && !select.length) throw new Error('That member was not found in this authorized billing window; narrow by exact Gugu number.')
  return { select, total, balance, period }
}

async function teamUsage(scope: TeamScope, args: UsageArgs) {
  const win = readWindow(args.rows)
  const { billing, team } = scope
  const address = args.member ? typedMember(args.member) : null
  const row = address?.kind === 'gugu' ? await exactMember(scope, address, memberFilters({})) : null
  const target = address?.kind === 'user' ? address.id : row?.identity_id
  if (address && !target) throw new Error('That member is not in your current team view.')
  if (team.role === 'member' && target && target !== team.member_identity_id) throw new Error('You can read only your own team usage as a member.')
  if (target === team.member_identity_id || team.role === 'member') {
    if (win.to > 100) throw new Error('Own usage details support the first 100 records.')
    const own = await billing.myUsage({ limit: win.to })
    return { scope: 'self', member: `user:${team.member_identity_id}`, period: own.scope, used_credits: own.used_credits,
      cap_credits: own.cap_credits, records: own.records.slice(win.from - 1, win.to), note: personalPlansNote }
  }
  const query = address?.kind === 'gugu' ? String(address.number) : undefined
  const { select, total, balance, period } = await readBillingMembers(scope, win, target, query)
  const topups = target ? undefined : await billing.topupOrders({ limit: win.to - win.from + 1 })
  return { team_balance_credits: balance, period, ...(!target ? describeWindow(win, total, select.length) : {}),
    members: select.map(row => ({ member: `user:${row.identity_id}`, name: row.name, used_credits: row.used_credits, cap_credits: row.cap_credits })),
    ...(topups ? { topups: topups.orders.map(({ created_at, credits, status }) => ({ created_at, credits, status })), has_more_topups: topups.next_cursor !== null } : {}), note: personalPlansNote }
}

function teamDisclosure(d: Record<string, unknown>) {
  return { groups: disclosureSetting.parse(d.groups), agents: disclosureSetting.parse(d.agents), activity: disclosureSetting.parse(d.activity) }
}

async function teamInfo({ team, disclosure }: TeamScope) {
  return { team_name: team.team_name, role: team.role, disclosure }
}

function readTool<S extends z.ZodType>(name: string, description: string, schema: S, call: (scope: TeamScope, args: z.infer<S>) => Promise<object>) {
  const bind = (options: TeamReadOptions): CatalogTool => ({
    name, description, inputSchema: z.toJSONSchema(schema, { target: 'draft-7' }) as CatalogTool['inputSchema'],
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, extra) {
      const valid = schema.parse(args)
      const signal = anySignal([options.signal, extra.signal, AbortSignal.timeout(30_000)])
      // An exact catalog lookup or cached name is not permission to call after a login or membership change.
      const scope = await openTeam(options, signal)
      if (!scope) throw new Error('An active team membership and its signed-in owner are required.')
      const result = await call(scope, valid)
      if (!await options.getAuth(signal)) throw new Error('The tool owner changed while reading the team.')
      return { content: [{ type: 'text', text: JSON.stringify(result) }] }
    },
  })
  return { name, bind }
}

const definitions = [
  readTool('team_info', 'Read your owner’s team name, role and personal disclosure settings.', z.object({}).strict(), teamInfo),
  readTool('team_members', 'Read team members as your owner. Filter by department ID, role, membership status or name. One member (user:<uuid> or gugu:<number>) shows disclosed Agents, status and recent activity.', membersInput, teamMembers),
  readTool('team_usage', 'Read current team credits. Members see their own usage. Admins also see member amounts, caps, team balance and latest top-ups. Use member as user:<uuid> or gugu:<number>.', usageInput, teamUsage),
] as const

export function isTeamReadTool(name: string): boolean {
  return definitions.some(tool => tool.name === name)
}
export async function teamCatalogTools(options: TeamReadOptions, name?: string): Promise<CatalogTool[]> {
  if (name && !isTeamReadTool(name)) return []
  const signal = anySignal([options.signal, AbortSignal.timeout(15_000)])
  if (!await openTeam(options, signal)) return []
  return definitions.filter(tool => !name || tool.name === name).map(tool => tool.bind(options))
}
