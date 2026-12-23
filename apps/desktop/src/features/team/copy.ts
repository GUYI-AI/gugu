import { TeamCheckoutError, teamCnyCents } from '../../../edition-team/wire/team-topup'
import type { TFunction } from 'i18next'
import { TeamApiError, TeamResponseError } from '../../session/shared/team/errors'
import type { AgentBucket, BirthGroup } from '../../session/shared/team/organization'
import type { TeamRole, TeamStopReason } from '../../session/shared/team/types'
import './catalog'

export function agentSizeLabel(bucket: AgentBucket, t: TFunction<'team'>) {
  const size = t(`agentBucket_${bucket}`)
  return t(bucket === 'up_to_10' || bucket === 'about100' ? 'agentSize' : 'agentSizePlural', { size })
}

export function birthGroupLabel(group: BirthGroup, t: TFunction<'team'>) {
  return group.kind === 'group' ? group.name : group.kind === 'private' ? t('privateAgents') : t('hiddenGroupCount', { count: group.group_count })
}

export function privateGroupList(error: unknown) {
  return error instanceof TeamApiError && error.code === 'workspace_member_unavailable'
}

export function teamRoleLabel(role: TeamRole, t: TFunction<'team'>, compact = false): string {
  if (compact && role !== 'member') return t(role === 'superadmin' ? 'phoneRoleSuper' : 'phoneRoleAdmin')
  return t(role === 'superadmin' ? 'roleSuper' : role === 'admin' ? 'roleAdmin' : 'roleMember')
}

export function teamFailureCopy(reason: TeamStopReason, t: TFunction<'team'>): string {
  return t(reason === 'team_credits_exhausted' ? 'poolStop' : 'capStop')
}

export function teamErrorCopy(error: unknown, t: TFunction<'team'>): string {
  if (error instanceof TeamCheckoutError) error = new TeamApiError(error.code)
  if (error instanceof TeamResponseError) return t('invalidResponse')
  if (!(error instanceof TeamApiError)) return t('updateFailed')
  if (error.reason_code) return teamFailureCopy(error.reason_code, t)
  const keys: Record<string, string> = {
    no_team_membership: 'noTeamMembership',
    membership_disabled: 'memberDisabled', team_identity_required: 'signInRequired', unauthenticated: 'signInRequired',
    region_mismatch: 'regionMismatch', forbidden: 'forbidden', not_authorized: 'forbidden', invalid_code: 'invalidCode',
    verification_expired: 'expiredVerification', verification_required: 'expiredVerification', rate_limited: 'rateLimited',
    version_conflict: 'conflict', idempotency_conflict: 'duplicate', not_found: 'notFound', invalid_response: 'invalidResponse',
    dependency_unavailable: 'unavailable', billing_unavailable: 'unavailable', team_unavailable: 'teamUnavailable', gateway_unavailable: 'unavailable',
    coupon_invalid: 'couponInvalid', coupon_unavailable: 'couponUnavailable', coupon_not_applicable: 'couponNotApplicable',
    invalid_amount: 'topupInvalid', quote_expired: 'quoteExpired', payment_open_failed: 'paymentOpenFailed', payment_unavailable: 'paymentOpenFailed',
    checkout_pending: 'checkoutPending', recovery_invalid: 'checkoutRecoveryInvalid', storage_unavailable: 'checkoutStorageUnavailable', context_changed: 'signInRequired',
    revocation_pending: 'revokeCheckFailed', workspace_selection_changed: 'selectionChanged',
    workspace_unit_unavailable: 'notFound', workspace_member_unavailable: 'notFound', workspace_no_change: 'departmentAlreadySet',
    workspace_multiple_units_disabled: 'departmentMultipleRefused', workspace_root_unit_requires_superadmin: 'departmentTopLevelRefused',
    workspace_duplicate_unit_name: 'departmentNameTaken', workspace_depth_limit: 'departmentTooDeep', workspace_leader_not_active_team_member: 'departmentLeaderGone',
    invitation_storage_unavailable: 'inviteStorageUnavailable', invitation_sending: 'inviteSending',
    invitation_invalid: 'invitationInvalid', invitation_used: 'invitationInvalid', google_failed: 'googleFailed', google_unavailable: 'googleFailed', google_cancelled: 'googleFailed',
  }
  return t(keys[error.code] ?? 'updateFailed')
}

/** A CNY amount from the server's decimal string, in the reader's language. */
export function teamMoney(value: string, language: string): string {
  return new Intl.NumberFormat(language, { style: 'currency', currency: 'CNY', maximumFractionDigits: 2, minimumFractionDigits: 0 })
    .format(teamCnyCents(value) / 100)
}
