import { beforeEach, expect, it, vi } from 'vitest'
import { claimMyReferral, getMyReferral, getMyReferralActivity } from '../../../../apps/desktop/src/lib/people/referrals'

const { auth, rpc } = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  dataClient: { schema: () => ({ rpc }) }, getCurrentAuthUserId: auth,
}))
beforeEach(() => { vi.resetAllMocks(); auth.mockResolvedValue('person') })

it('uses the expected account at both ends of a referral request', async () => {
  await expect(getMyReferral('different')).rejects.toThrow('Referral account changed')
  expect(rpc).not.toHaveBeenCalled()

  auth.mockResolvedValueOnce('person').mockResolvedValueOnce('different')
  rpc.mockResolvedValueOnce({ data: { status: 'attributed' }, error: null })
  await expect(claimMyReferral('person', 'ABCDEF123456')).rejects.toThrow('Referral account changed')
  expect(rpc).toHaveBeenCalledExactlyOnceWith('referral_claim', { p_code: 'ABCDEF123456' })
})

it('preserves valid reply objects and rejects missing policy or empty activity rows', async () => {
  const summary = { status: 'ok', code: 'ABCDEF123456', code_enabled: true, claim_available: true,
    successful_invitations: 3, rewarded_invitations: 1, earned_cny: '2.75', claim_deadline: '2026-12-30', attribution: null }
  rpc.mockResolvedValueOnce({ data: summary, error: null })
  await expect(getMyReferral('person')).rejects.toThrow('Referral service returned an invalid response')

  const valid = { ...summary, policy: { rewards_enabled: true, credits_each_cny: '2.75', recipients: 'both',
    success_condition: 'first_message', max_rewards_per_inviter: null } }
  rpc.mockResolvedValueOnce({ data: valid, error: null })
  await expect(getMyReferral('person')).resolves.toBe(valid)

  rpc.mockResolvedValueOnce({ data: { status: 'ok', items: [null], next_cursor: null }, error: null })
  await expect(getMyReferralActivity('person', null)).rejects.toThrow('Referral activity returned an invalid response')
  expect(rpc).toHaveBeenLastCalledWith('referral_activity', { p_cursor: null, p_limit: 30 })
})
