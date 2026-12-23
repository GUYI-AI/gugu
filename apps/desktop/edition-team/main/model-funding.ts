import { hostCopy } from '@gugu/edition-api/main'
import type { ClaimInput, EditionFunding, FundingClaim, TaskPayer } from '@gugu/edition-api/contract/main'
import { FundingError } from '@gugu/edition-api/main'
import { teamAccountTokenHint } from '../wire/team-account-claims'
import type { TeamCreditStopReason } from '../wire/team-credit-reasons'
import { teamHostCopy } from './copy'
import {
  assertSameTeamFunding, assertTeamTaskActor, assertTeamTaskSession, parseTeamTaskFunding, readTeamModelContext,
  teamAuthSessionId, teamIssueContext, teamModelStopReason, type TeamTaskIdentity,
} from './funding'
import { createTeamIssueIntentStore, type TeamIssueBody, type TeamIssueSlot } from './issue-intents'

/** Ledger entries and relay routes written before the edition seam called it `teamTask`. */
const stored = (record: object | null | undefined) =>
  ((record as { payer?: TeamTaskIdentity } | null)?.payer ?? (record as { teamTask?: TeamTaskIdentity } | null)?.teamTask)
const identity = (payer: object | undefined) => payer as TeamTaskIdentity | undefined

function stopMessage(reason: TeamCreditStopReason) {
  return teamHostCopy()[reason === 'team_credits_exhausted' ? 'creditsOut' : 'monthlyCap']
}

type TeamContext = NonNullable<Awaited<ReturnType<typeof teamIssueContext>>>

/** The persisted intent this issue replays, and the task it names before anything is sent. */
async function openIntent(input: ClaimInput, prior: TeamTaskIdentity | undefined) {
  const { auth, sessionTaskId } = input
  assertTeamTaskSession(auth, prior)
  const hint = teamAccountTokenHint(auth.accessToken)
  if (input.keepFromAccessSessionId && hint === 'team' && !prior) throw new FundingError('team_identity_required')
  const localTaskId = prior?.funding.task_id ?? sessionTaskId
  const slot: TeamIssueSlot = { actorUserId: auth.userId, localTaskId, agentUserId: input.slot.agentUserId,
    engineId: input.slot.engineId, modelId: input.slot.modelId, protocol: input.slot.protocol,
    providerSessionId: input.slot.providerSessionId, keepFromAccessSessionId: input.keepFromAccessSessionId }
  const intents = createTeamIssueIntentStore(input.home)
  const pending = hint === 'team' ? await intents.read(slot) : null
  const authSessionId = hint === 'team' ? teamAuthSessionId(auth) : null
  if (pending && pending.auth_session_id !== authSessionId) throw new FundingError('team_task_auth_session_changed')
  const taskId = pending?.body.task_id ?? localTaskId ?? crypto.randomUUID()
  if (prior && input.sessionId && sessionTaskId !== taskId) throw new Error('A replacement cannot change the team task')
  return { intents, slot, pending, authSessionId, taskId }
}

async function acceptTeamFunding(input: ClaimInput, team: TeamContext, expected: TeamTaskIdentity | undefined,
  taskId: string, authSessionId: string, payload: Record<string, unknown>): Promise<TeamTaskIdentity> {
  const funding = parseTeamTaskFunding(payload.funding)
  if (funding.team_id !== team.teamId || funding.member_id !== team.memberId || funding.task_id !== taskId) throw new Error('Team funding does not match the authorized task')
  if (expected) assertSameTeamFunding(funding, expected.funding)
  const accepted: TeamTaskIdentity = { actorUserId: input.auth.userId, memberIdentityId: team.memberIdentityId, authSessionId, funding }
  await input.payers.update(taskId, (row: TaskPayer | null) => {
    if (!row || row.kind !== 'team' || row.actorUserId !== accepted.actorUserId
      || row.teamId !== funding.team_id || row.memberIdentityId !== accepted.memberIdentityId
      || funding.task_id !== taskId) throw new FundingError('team_identity_required')
    const bound = stored(row)
    if (bound) assertSameTeamFunding(funding, bound.funding)
    return { ...row, payer: accepted }
  })
  return accepted
}

async function claim(input: ClaimInput): Promise<FundingClaim | null> {
  const { auth, payers } = input
  const prior = identity(input.prior)
  const opened = await openIntent(input, prior)
  const { intents, slot, pending, authSessionId } = opened
  let { taskId } = opened
  const existing = await payers.read(taskId)
  if (existing && existing.actorUserId !== auth.userId) throw new Error('The task belongs to another account')
  let expected = prior ?? stored(existing)
  const team = await teamIssueContext(auth, taskId, input.fetch, expected, pending ? {
    teamId: pending.body.team_id, memberIdentityId: pending.body.member_identity_id,
  } : undefined)
  if (!team) return null
  const body = { ...input.request, team_id: team.teamId, member_identity_id: team.memberIdentityId, task_id: taskId,
    expected_membership_revision: team.membershipRevision }
  const intent = await intents.prepare(slot, body as unknown as TeamIssueBody, authSessionId!)
  if (intent.body.task_id !== taskId) {
    // Concurrent utility callers adopt the first persisted intent, including its generated task ID.
    taskId = intent.body.task_id
    const bound = await payers.read(taskId)
    if (bound && bound.actorUserId !== auth.userId) throw new FundingError('team_identity_required')
    expected = prior ?? stored(bound)
  }
  return {
    taskId,
    payer: { version: 1, taskId, actorUserId: auth.userId, kind: 'team', teamId: team.teamId, memberIdentityId: team.memberIdentityId },
    request: { ...intent.body, idempotency_key: intent.idempotency_key },
    async refused(code) {
      if (code === 'issue_intent_ended' || code === 'issue_revision_conflict') await intents.finish(slot, intent)
    },
    accept: (payload) => acceptTeamFunding(input, team, expected, taskId, authSessionId!, payload),
    settled: () => intents.finish(slot, intent),
  }
}

export const funding: EditionFunding = {
  stored,
  claim,
  assertActor: (auth, payer) => assertTeamTaskActor(auth, identity(payer)),
  assertSession: (auth, payer) => assertTeamTaskSession(auth, identity(payer)),
  renewal(auth, payer) {
    const bound = identity(payer)
    assertTeamTaskSession(auth, bound)
    const hint = teamAccountTokenHint(auth.accessToken)
    if (hint === 'unknown' || (hint === 'team' && !bound)) throw new FundingError('team_identity_required')
    return (payload) => { if (bound) assertSameTeamFunding(parseTeamTaskFunding(payload.funding), bound.funding) }
  },
  async verify(auth, payer, fetch, within) {
    const bound = identity(payer)!
    assertTeamTaskSession(auth, bound)
    const context = await within(readTeamModelContext(auth, fetch))
    if (context.teamId !== bound.funding.team_id || context.memberId !== bound.funding.member_id
      || context.memberIdentityId !== bound.memberIdentityId) throw new FundingError('team_identity_required')
    if (context.stopReason) throw new FundingError('credits_exhausted', context.stopReason)
  },
  stop(error) {
    const code = teamModelStopReason(error)
    if (!code) return null
    return { reason: code === 'team_credits_exhausted' ? 'team-credits-exhausted' : 'team-monthly-cap-reached', reasonCode: code, message: () => stopMessage(code) }
  },
  refusal(error) {
    const reason = teamModelStopReason(error)
    return { code: reason ? 'credits_exhausted' : 'team_access_denied', ...(reason ? { reason_code: reason } : {}),
      message: reason ? stopMessage(reason) : hostCopy().sessionPlatform.credentialUnavailable.serviceUnavailable }
  },
}
