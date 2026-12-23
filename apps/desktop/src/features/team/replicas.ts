import { replica } from '@/lib/replica'
import { TeamCheckoutError, type TeamTopupOrder } from '../../../edition-team/wire/team-topup'
import { TeamApiError } from '../../session/shared/team/errors'
import { teamApi } from './runtime'
import type { CurrentTeamContext, TeamMemberState, TeamDirectoryMember, TeamProfile, TeamRole } from '../../session/shared/team/types'
import type { BirthGroup, RosterFilter, RosterQuery } from '../../session/shared/team/organization'

/** Every team read: a change the team makes (a member, a cap, a top-up) reads them all again (`refreshTag(TEAM)`). */
export const TEAM = 'team'

/** The signed-in team member's context and profile, checked against each other; read again on its change signal. */
export const teamSession = replica({
  name: 'teamSession',
  scope: 'account',
  tags: [TEAM],
  read: async (owner): Promise<{ context: CurrentTeamContext; profile: TeamProfile }> => {
    const context = await teamApi.context()
    if (context.kind !== 'team') throw new TeamApiError('team_identity_required')
    if (context.member_state !== 'active') throw new TeamApiError('membership_disabled')
    const profile = await teamApi.profile()
    if (context.member_identity_id !== owner || profile.team.id !== context.team_id || profile.membership.id !== context.member_id
      || profile.membership.identity_id !== context.member_identity_id
      || profile.membership.state !== 'active' || profile.membership.role !== context.role
      || profile.membership.revision !== context.membership_revision) throw new TeamApiError('version_conflict')
    return { context, profile }
  },
  refreshEvery: 30_000,
})

function sameTeam<T extends { team_id: string }>(value: T, teamId: string): T {
  if (value.team_id !== teamId) throw new TeamApiError('team_identity_required')
  return value
}

/** Everyone in the team, read page by page when a member picker opens: colleagues need no friendship. */
export const teamColleagues = replica({
  name: 'teamColleagues', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }) => {
    const members: TeamDirectoryMember[] = []
    let cursor: string | undefined
    do {
      const page = await teamApi.directory({ cursor, limit: 100 }, signal)
      members.push(...page.members)
      cursor = page.next_cursor ?? undefined
    } while (cursor)
    return members
  },
})

/** The account menu's read of the team's pool. */
export const teamDirectoryPage = replica({
  name: 'teamDirectoryPage', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }, _owner, teamId: string, _revision: number, _role: TeamRole) =>
    sameTeam(await teamApi.directorySummary({ limit: 1 }, signal), teamId),
  refreshEvery: 30_000,
})

/** Seat directory for the existing disable/handoff workflow. */
export const teamMembersPage = replica({
  name: 'teamMembersPage', scope: 'account', tags: [TEAM],
  read: (_owner, _teamId: string, state: Exclude<TeamMemberState, 'provisioning'>, cursor: string | null) =>
    teamApi.members({ state, cursor: cursor ?? undefined, limit: 50 }),
})

export const teamUsageRanking = replica({
  name: 'teamUsageRanking', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }, _owner, teamId: string, _revision: number, _role: TeamRole, filter: RosterFilter, page: number) =>
    sameTeam(await teamApi.usageMemberPage(filter, page, signal), teamId),
  keep: 60_000, refreshEvery: 30_000,
})

export const teamRosterPage = replica({
  name: 'teamRosterPage', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }, _owner, teamId: string, _revision: number, input: RosterQuery) =>
    sameTeam(await teamApi.roster(input, signal), teamId),
  keep: 60_000, refreshEvery: 30_000,
})
export const teamDepartments = replica({
  name: 'teamDepartments', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }, _owner, teamId: string, _revision: number) => sameTeam(await teamApi.departments(signal), teamId),
})
export const teamSeatUsage = replica({
  name: 'teamSeatUsage', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }, _owner, teamId: string, _revision: number, _role: TeamRole, seatIds: string[]) =>
    sameTeam(await teamApi.memberUsageBatch(seatIds, signal), teamId),
  keep: 60_000, refreshEvery: 30_000,
})
/** Each explicit cap edit reads fresh permissions and cap revisions for just that selection. */
export const teamCapSelectionUsage = replica({
  name: 'teamCapSelectionUsage', scope: 'account', keep: 0, networkMode: 'always',
  networkRead: async ({ signal }, _owner, teamId: string, _membershipRevision: number, _opening: string, seatIds: string[]) => {
    try {
      return sameTeam(await teamApi.memberUsageBatch(seatIds, signal), teamId)
    } catch (cause) {
      throw cause instanceof Error ? cause : new TeamApiError('dependency_unavailable')
    }
  },
})
export const teamAgentSearch = replica({
  name: 'teamAgentSearch', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }, _owner, teamId: string, _revision: number, query: string, limit: number) =>
    sameTeam(await teamApi.searchAgents(query, limit, signal), teamId),
  keep: 60_000,
})
export const teamBirthGroups = replica({
  name: 'teamBirthGroups', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }, _owner, teamId: string, _revision: number, memberId: string, page: number, archived: boolean, list?: { query: string; size: number }) =>
    sameTeam(await teamApi.memberBirthGroups(memberId, page, archived, signal, list), teamId),
  keep: 60_000,
})
export const teamMemberAgents = replica({
  name: 'teamMemberAgents', scope: 'account', tags: [TEAM],
  networkRead: async ({ signal }, _owner, teamId: string, _revision: number, memberId: string, group: BirthGroup | null, page: number, size: number, query?: string) =>
    sameTeam(await teamApi.memberAgents(memberId, group, page, size, signal, query), teamId),
  keep: 60_000,
})

/** One page of the member's own usage this period; page by cursor (null = the first). */
export const teamUsagePage = replica({
  name: 'teamUsagePage',
  scope: 'account',
  tags: [TEAM],
  read: (_owner, _teamId: string, _scope: string, cursor: string | null) =>
    teamApi.myUsage({ cursor: cursor ?? undefined, limit: 50 }),
})

/** One page of the team's top-up history (administrators), newest first; page by cursor (null = the first). */
export const teamTopupOrdersPage = replica({
  name: 'teamTopupOrdersPage',
  scope: 'account',
  tags: [TEAM],
  read: (_owner, _teamId: string, limit: number, cursor: string | null) => teamApi.topupOrders({ cursor: cursor ?? undefined, limit }),
})

/** The price of a top-up of this many credits (with a coupon). */
export const teamTopupQuote = replica({
  name: 'teamTopupQuote',
  scope: 'account',
  tags: [TEAM],
  read: (_owner, teamId: string, _revision: number, credits: number, couponCode: string) =>
    teamApi.topupQuote({ teamId, credits, couponCode: couponCode || undefined }),
})

/** A top-up order this window started, checked against what it was started for; read every 3 s until it is settled. */
export const teamTopupOrder = replica({
  name: 'teamTopupOrder',
  scope: 'account',
  tags: [TEAM],
  read: async (_owner, teamId: string, orderId: string, amountCny: string, credits: number): Promise<TeamTopupOrder> => {
    const value = await teamApi.topupOrder(teamId, orderId)
    if (value.id !== orderId || value.amountCny !== amountCny || value.credits !== credits) throw new TeamCheckoutError('invalid_response')
    return value
  },
  refreshEvery: (value) => (value?.status && value.status !== 'pending' ? false : 3000),
})
