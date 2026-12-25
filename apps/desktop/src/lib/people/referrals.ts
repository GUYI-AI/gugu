import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { billingSchema } from '@gugu/core/cloud/billingSchema'
import { dataClient, getCurrentAuthUserId } from '../supabase'

export interface ReferralSummary {
  status: 'ok'
  code: string
  code_enabled: boolean
  successful_invitations: number
  rewarded_invitations: number
  earned_cny: string
  claim_available: boolean
  claim_deadline: string
  attribution: { code: string; qualified: boolean; reward_state: string } | null
  policy: {
    rewards_enabled: boolean
    credits_each_cny: string
    recipients: 'both' | 'inviter' | 'invitee'
    success_condition: 'verified_login' | 'first_message'
    max_rewards_per_inviter: number | null
  }
}

type ReferralSummaryCandidate = Omit<ReferralSummary, 'status' | 'policy'> & { status?: unknown; policy?: ReferralSummary['policy'] }
const decimal = /^\d+(?:\.\d+)?$/
function isReferralSummary(row: ReferralSummaryCandidate | null): row is ReferralSummary {
  return Boolean(row && row.status === 'ok' && /^[A-F0-9]{12}$/.test(row.code)
    && typeof row.code_enabled === 'boolean' && typeof row.claim_available === 'boolean'
    && Number.isSafeInteger(row.successful_invitations) && row.successful_invitations >= 0
    && Number.isSafeInteger(row.rewarded_invitations) && row.rewarded_invitations >= 0
    && typeof row.earned_cny === 'string' && decimal.test(row.earned_cny)
    && row.policy && typeof row.policy.rewards_enabled === 'boolean'
    && typeof row.policy.credits_each_cny === 'string' && decimal.test(row.policy.credits_each_cny)
    && ['both','inviter','invitee'].includes(row.policy.recipients)
    && ['verified_login','first_message'].includes(row.policy.success_condition)
    && (row.policy.max_rewards_per_inviter === null || Number.isSafeInteger(row.policy.max_rewards_per_inviter)))
}

async function referralRequest(expectedUserId: string, request: () => PromiseLike<PostgrestSingleResponse<unknown>>): Promise<unknown> {
  if (await getCurrentAuthUserId() !== expectedUserId) throw new Error('Referral account changed')
  const { data, error } = await request()
  if (error) throw error
  if (await getCurrentAuthUserId() !== expectedUserId) throw new Error('Referral account changed')
  return data
}

export async function getMyReferral(expectedUserId: string): Promise<ReferralSummary> {
  const row = await referralRequest(expectedUserId, async () => (await billingSchema(dataClient)).rpc('referral_me')) as ReferralSummaryCandidate | null
  // Reject a missing field so a failed read cannot look like zero invitations.
  if (!isReferralSummary(row)) throw new Error('Referral service returned an invalid response')
  return row
}

export async function claimMyReferral(expectedUserId: string, code: string): Promise<string> {
  const data = await referralRequest(expectedUserId, async () => (await billingSchema(dataClient)).rpc('referral_claim', { p_code: code }))
  const status = (data as { status?: unknown } | null)?.status
  if (typeof status === 'string' && ['attributed','already_attributed','source_locked','claim_expired','invalid_code','self_invite','not_eligible'].includes(status)) return status
  throw new Error('Referral claim returned an invalid response')
}

export interface ReferralActivityItem {
  key: string
  display_name: string | null
  avatar: string | null
  invited_at: string
  state: 'awaiting_message' | 'credited' | 'no_inviter_reward' | 'pending' | 'inactive' | 'cap_reached' | 'budget_exhausted' | 'legacy_rewarded' | 'failed' | 'unpromised' | 'paused' | 'queued'
  credited: boolean
  credited_cny: string
}
interface ReferralActivityPage { status: 'ok'; items: ReferralActivityItem[]; next_cursor: string | null }
type ReferralActivityCandidate = { status?: unknown; items?: Array<ReferralActivityItem | null>; next_cursor?: unknown }
const activityStates = ['awaiting_message','credited','no_inviter_reward','pending','inactive','cap_reached','budget_exhausted','legacy_rewarded','failed','unpromised','paused','queued']
function isReferralActivity(page: ReferralActivityCandidate | null): page is ReferralActivityPage {
  return Boolean(page && page.status === 'ok' && Array.isArray(page.items) && (page.next_cursor === null || typeof page.next_cursor === 'string')
    && page.items.every(row => row && typeof row.key === 'string' && row.key
      && (row.display_name === null || typeof row.display_name === 'string') && (row.avatar === null || typeof row.avatar === 'string')
      && typeof row.invited_at === 'string' && Number.isFinite(Date.parse(row.invited_at)) && activityStates.includes(row.state)
      && typeof row.credited === 'boolean' && typeof row.credited_cny === 'string' && decimal.test(row.credited_cny)))
}

export async function getMyReferralActivity(expectedUserId: string, cursor: string | null): Promise<ReferralActivityPage> {
  const page = await referralRequest(expectedUserId, async () => (await billingSchema(dataClient)).rpc('referral_activity', { p_cursor: cursor, p_limit: 30 })) as ReferralActivityCandidate | null
  if (!isReferralActivity(page)) throw new Error('Referral activity returned an invalid response')
  return page
}
