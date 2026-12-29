// @vitest-environment node
// @@@billing-transport-gate - an installation without billing gets no billing request from the app: the credit reader,
// the referral calls and the gate itself refuse before anything is sent, whatever the screens show.
import { createClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { billingSchema, BillingNotOfferedError } from '@gugu/core/cloud/billingSchema'
import { createCreditV2Reader } from '../../../apps/desktop/src/lib/billing/v2/readers'
import { classifyCreditV2Error, CreditV2StateError } from '../../../apps/desktop/src/lib/billing/v2/active'
import enSettings from '../../../apps/desktop/src/i18n/locales/en-US/settings'
import zhSettings from '../../../apps/desktop/src/i18n/locales/zh-CN/settings'

const { auth, rpc, schema } = vi.hoisted(() => {
  const rpc = vi.fn()
  return { auth: vi.fn(), rpc, schema: vi.fn(() => ({ rpc })) }
})
vi.mock('../../../apps/desktop/src/lib/supabase', () => ({ dataClient: { schema }, getCurrentAuthUserId: auth }))
const { claimMyReferral, getMyReferral, getMyReferralActivity } = await import('../../../apps/desktop/src/lib/people/referrals')

const fetcher = vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }))
const client = createClient('https://database.test.invalid', 'fixture-public-key', { global: { fetch: fetcher } })
const reader = createCreditV2Reader(client, async () => 'person')
const window = { from: '2026-11-01T00:00:00+08:00', to: '2026-11-02T00:00:00+08:00' }

describe('billing requests on an installation without billing', () => {
  beforeEach(() => {
    resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set(['team_org', 'platform_models']) })
    fetcher.mockClear(); rpc.mockReset(); schema.mockClear(); auth.mockReset(); auth.mockResolvedValue('person')
  })

  it('refuses every credit read and sends nothing', async () => {
    const reads = [
      () => reader.balance(), () => reader.referralRewards(), () => reader.ledger({ page: 1, pageSize: 10, ...window, model: null }),
      () => reader.membership(), () => reader.quota(), () => reader.dailyUsage({ ...window, timeZone: 'Asia/Shanghai' }), () => reader.orders(),
    ]
    for (const read of reads) await expect(read()).rejects.toBeInstanceOf(BillingNotOfferedError)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses the referral calls before they select the billing profile', async () => {
    await expect(getMyReferral('person')).rejects.toMatchObject({ code: 'billing_unavailable' })
    await expect(claimMyReferral('person', 'ABCDEF123456')).rejects.toBeInstanceOf(BillingNotOfferedError)
    await expect(getMyReferralActivity('person', null)).rejects.toBeInstanceOf(BillingNotOfferedError)
    expect(schema).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('shows a refused billing read in the screen language, not the error text', () => {
    const state = classifyCreditV2Error(new BillingNotOfferedError())
    expect(state).toBeInstanceOf(CreditV2StateError)
    expect((state as CreditV2StateError).state).toBe('not-offered')
    for (const settings of [enSettings, zhSettings]) expect(settings.credits.v2['not-offered']).toEqual(expect.any(String))
  })

  it('selects the billing profile only once the installation offers billing', async () => {
    const select = { schema: vi.fn(() => 'billing profile') }
    await expect(billingSchema(select as never)).rejects.toBeInstanceOf(BillingNotOfferedError)
    expect(select.schema).not.toHaveBeenCalled()
    resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set(['billing']) })
    await expect(billingSchema(select as never)).resolves.toBe('billing profile')
    expect(select.schema).toHaveBeenCalledExactlyOnceWith('billing')
  })
})
