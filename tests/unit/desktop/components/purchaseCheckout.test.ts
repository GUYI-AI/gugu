// @vitest-environment jsdom
// Paying in the app: what is asked of pay-create, which links are taken, and when the sheet calls an order paid.
import type { Session } from '@supabase/supabase-js'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'

const { invoke, paidRows, usdPrices } = vi.hoisted(() => ({
  invoke: vi.fn(), paidRows: { value: [] as { out_trade_no: string }[] }, usdPrices: { value: {} as object },
}))
vi.mock('@/lib/supabase', async original => ({ ...await original<object>(), dataClient: { functions: { invoke } } }))
vi.mock('@gugu/core/cloud/billingSchema', () => ({
  billingSchema: async () => {
    const answer = (data: unknown) => {
      const query = { select: () => query, in: () => query, eq: () => query, limit: () => query, setHeader: async () => ({ data, error: null }) }
      return query
    }
    return { from: () => answer(paidRows.value), rpc: () => answer(usdPrices.value) }
  },
}))
vi.mock('@/lib/billing', () => ({ refreshSpendingPower: vi.fn() }))

import { Checkout, type Order } from '@/components/billing/Checkout'
import '@/i18n/registerPurchaseCatalog'
import { createPaymentOrder, hasUsdPrice, parsePaymentOrder } from '@/lib/billing/payment'
import { publishRendererSession } from '@/lib/sessionPublication'

const answered = (id: string, extra: object = {}) =>
  ({ data: { out_trade_no: id, amount_cny: 29.9, checkout: { pay_type: 'qrcode', pay_info: `https://pay.example.com/${id}` }, ...extra }, error: null })
const order: Order = { item: { kind: 'topup', amountCny: 29.9 }, rows: [], paid: 'credits added', accountLabel: 'Account' }

describe('a payment order', () => {
  beforeEach(() => invoke.mockReset())

  it('asks for a link to pay at and sends no price', async () => {
    invoke.mockResolvedValue(answered('one'))
    await createPaymentOrder({ kind: 'subscription', planId: 'plan', months: 3 }, 'wxpay')
    expect(invoke).toHaveBeenCalledWith('pay-create', {
      body: { order_kind: 'subscription', plan_id: 'plan', period_months: 3, pay_type: 'wxpay', checkout: 'qrcode' }, timeout: 30_000,
    })
  })

  it('takes only https links', () => {
    for (const link of ['http://pay.example.com/a', 'weixin://wxpay/a', 'javascript:alert(1)']) {
      expect(() => parsePaymentOrder({ out_trade_no: 'a', amount_cny: 1, checkout: { pay_type: 'qrcode', pay_info: link } })).toThrow()
    }
  })

  it('keeps the server’s reason for a refusal', async () => {
    invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({ code: 'price_changed' }), { status: 409 }) } })
    await expect(createPaymentOrder({ kind: 'topup', amountCny: 5 }, 'alipay')).rejects.toMatchObject({ reason: 'price_changed' })
  })

  it('offers PayPal only for what has a USD price', () => {
    const prices = { plans: { plan: 9 }, computers: {}, topupCnyPerUsd: 7, minTopupUsd: 5 }
    expect(hasUsdPrice(prices, { kind: 'subscription', planId: 'plan', months: 1 })).toBe(true)
    expect(hasUsdPrice(prices, { kind: 'cloud_computer', planId: 'standard' })).toBe(false)
    expect(hasUsdPrice(prices, { kind: 'topup', amountCny: 35 })).toBe(true)
    expect(hasUsdPrice(prices, { kind: 'topup', amountCny: 34 })).toBe(false)
  })
})

describe('the checkout', () => {
  const host = document.createElement('div')
  let root: ReturnType<typeof createRoot>
  const onPaid = vi.fn()
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const method = (name: string) => act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button => button.textContent === name)!.click()
  })

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()
    invoke.mockReset()
    invoke.mockResolvedValueOnce(answered('first')).mockResolvedValueOnce(answered('second'))
    paidRows.value = []
    onPaid.mockReset()
    resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['billing']) })
    publishRendererSession('SIGNED_IN', { user: { id: `buyer-${Math.random()}` }, access_token: 'fixture' } as Session)
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root.render(createElement(Checkout, { order, onPaid, onDone: () => {} })))
    await pass(0)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    publishRendererSession('SIGNED_OUT', null)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('makes one order per method and is paid by whichever code was paid', async () => {
    await method('微信支付')
    await pass(0)
    await method('支付宝')
    await method('微信支付')
    await pass(0)
    expect(invoke).toHaveBeenCalledTimes(2)
    paidRows.value = [{ out_trade_no: 'first' }]
    await pass(3100)
    await pass(0)
    expect(host.textContent).toContain('credits added')
    expect(onPaid).toHaveBeenCalledOnce()
  })

  it('puts the code away after ten minutes and makes a new one only when asked', async () => {
    await pass(10 * 60_000)
    expect(host.querySelector('[data-testid="purchase-qr"]')).toBeNull()
    expect(invoke).toHaveBeenCalledTimes(1)
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '重新出码')!.click())
    await pass(0)
    expect(invoke).toHaveBeenCalledTimes(2)
  })
})
