// @vitest-environment jsdom
// A plan can be agreed to only at a price the server has just quoted.
import type { Session } from '@supabase/supabase-js'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { quote } = vi.hoisted(() => ({ quote: { answer: null as null | { data: unknown; error: { message: string } | null } } }))
vi.mock('@gugu/core/cloud/billingSchema', () => ({
  billingSchema: async () => ({ rpc: () => ({ setHeader: async () => quote.answer }) }),
}))
vi.mock('@/lib/billing', () => ({ formatCredits: String, useSpendingPower: () => ({ membership: null }) }))
vi.mock('@/lib/billing/v2/runtime', () => ({
  creditV2Read: (read: () => unknown) => read(),
  creditV2: { plans: async () => ({ rows: [{ tierKey: 'plus', purchasable: true, monthlyPriceCny: '29.9', periodCredits: '30', periodHours: 720 }] }) },
}))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: { id: 'buyer' } }) }))

import { PlanPicker } from '@/components/billing/PlanPicker'
import '@/i18n/registerPurchaseCatalog'
import { publishRendererSession } from '@/lib/sessionPublication'

describe('the plan picker', () => {
  const host = document.createElement('div')
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  let root: ReturnType<typeof createRoot>
  afterEach(async () => {
    await act(async () => root.unmount())
    publishRendererSession('SIGNED_OUT', null)
    vi.unstubAllGlobals()
  })

  it('offers no payment while the quote cannot be read, and does once a retry reads it', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    quote.answer = { data: null, error: { message: 'unavailable' } }
    publishRendererSession('SIGNED_IN', { user: { id: 'buyer' }, access_token: 'fixture' } as Session)
    root = createRoot(host)
    await act(async () => root.render(createElement(PlanPicker, { onOrder: () => {} })))
    await settle()
    const pay = () => host.querySelector<HTMLButtonElement>('[data-testid="purchase-pay"]')!
    expect(host.textContent).toContain('读不到这次要付的金额')
    expect(pay().disabled).toBe(true)
    expect(pay().textContent).not.toContain('29.9')

    quote.answer = { data: [{ list_cny: 29.9, credit_cny: 0, payable_cny: 29.9, is_upgrade: false }], error: null }
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes('重试'))!.click())
    await settle()
    expect(pay().disabled).toBe(false)
    expect(pay().textContent).toContain('29.9')
  })
})
