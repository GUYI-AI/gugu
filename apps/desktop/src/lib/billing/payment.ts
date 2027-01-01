// Orders and prices of a personal account's purchases. Every price and amount comes from the server: pay-create prices
// the order and answers with the link to pay at, and what it bought is what the account's own order row says.
import { billingSchema } from '@gugu/core/cloud/billingSchema'
import { creditDecimal, type CreditDecimal } from './v2/decimal'
import { dataClient } from '../supabase'
import { replica } from '../replica'
import { creditV2, creditV2Read } from './v2/runtime'

export type PayType = 'alipay' | 'wxpay' | 'paypal'

export type PurchaseItem =
  | { kind: 'subscription'; planId: string; months: number }
  | { kind: 'topup'; amountCny: number }
  | { kind: 'cloud_computer'; planId: string }

export type PaymentOrder = {
  id: string
  amountCny: number
  /** What PayPal takes; null for an order paid in CNY. */
  amountUsd: string | null
  /** A payment page or the content of a QR code; always https. */
  link: string
  /** `jump`: a page to open, not a code to scan. */
  jump: boolean
}

/** Why the server did not make an order, where the sheet has words of its own for it. */
const REFUSALS = ['gateway_unavailable', 'not_on_sale', 'price_changed', 'being_delivered', 'being_deleted', 'can_reopen',
  'has_other', 'no_usd_price', 'account_unsupported', 'account_banned'] as const
export type PaymentRefusal = (typeof REFUSALS)[number] | 'failed'

export class PaymentRefused extends Error {
  constructor(readonly reason: PaymentRefusal, options?: ErrorOptions) { super(`pay-create refused: ${reason}`, options) }
}

const ORDER_TIMEOUT_MS = 30_000
const PAID_POLL_MS = 3000
const VERSION_HEADER = 'x-gugu-credit-unit-version'

async function refusalOf(error: unknown): Promise<PaymentRefusal> {
  const response = (error as { context?: unknown }).context
  const code = response instanceof Response
    ? (await response.json().catch(() => null) as { code?: unknown } | null)?.code : undefined
  return REFUSALS.find(reason => reason === code) ?? 'failed'
}

export function parsePaymentOrder(data: unknown): PaymentOrder {
  const row = data as { out_trade_no?: unknown; amount_cny?: unknown; amount_usd?: unknown
    checkout?: { pay_type?: unknown; pay_info?: unknown } } | null
  const link = row?.checkout?.pay_info, kind = row?.checkout?.pay_type
  if (!row || typeof row.out_trade_no !== 'string' || !row.out_trade_no || typeof row.amount_cny !== 'number' || !(row.amount_cny > 0)
    || (kind !== 'qrcode' && kind !== 'jump') || typeof link !== 'string' || new URL(link).protocol !== 'https:') {
    throw new PaymentRefused('failed')
  }
  return { id: row.out_trade_no, amountCny: row.amount_cny, amountUsd: typeof row.amount_usd === 'string' ? row.amount_usd : null,
    link, jump: kind === 'jump' }
}

export async function createPaymentOrder(item: PurchaseItem, payType: PayType): Promise<PaymentOrder> {
  const body = item.kind === 'subscription' ? { order_kind: item.kind, plan_id: item.planId, period_months: item.months }
    : item.kind === 'topup' ? { order_kind: item.kind, amount_cny: item.amountCny }
      : { order_kind: item.kind, plan_id: item.planId }
  const { data, error } = await dataClient.functions.invoke('pay-create', {
    body: { ...body, pay_type: payType, checkout: 'qrcode' }, timeout: ORDER_TIMEOUT_MS,
  })
  if (error) throw new PaymentRefused(await refusalOf(error), { cause: error })
  return parsePaymentOrder(data)
}

/** What a paid order bought. Not always what was ordered: an upgrade that no longer holds is settled as a top-up. */
export type PaidOrder = { id: string; kind: string; planId: string | null; credits: CreditDecimal }

/** The first of these orders (ids joined by commas) that has been paid, asked again while a surface waits for one. */
export const paidOrder = replica({
  name: 'paidOrder',
  scope: 'account',
  read: async (_owner: string, ids: string): Promise<PaidOrder | null> => {
    const { data, error } = await (await billingSchema(dataClient)).from('payment_orders')
      .select('out_trade_no,order_kind,plan_id,credited_credits::text').in('out_trade_no', ids.split(',')).eq('status', 'paid')
      .limit(1).setHeader(VERSION_HEADER, '2')
    if (error) throw new Error(error.message)
    const row = data?.[0] as Record<string, unknown> | undefined
    return row ? { id: String(row.out_trade_no), kind: String(row.order_kind),
      planId: row.plan_id === null ? null : String(row.plan_id), credits: creditDecimal(row.credited_credits) } : null
  },
  refreshEvery: paid => (paid ? false : PAID_POLL_MS),
  keep: 0,
})

export const purchasePlans = replica({
  name: 'purchasePlans',
  scope: 'account',
  read: async (_owner: string) => creditV2Read(async () => (await creditV2.plans()).rows),
  keep: 0,
})

export type SubscriptionQuote = { listCny: number; creditCny: number; payableCny: number; isUpgrade: boolean }

/** What buying this plan costs now: an upgrade credits the unused part of the current one, which only the server knows. */
export const subscriptionQuote = replica({
  name: 'subscriptionQuote',
  scope: 'account',
  read: async (_owner: string, planId: string, months: number): Promise<SubscriptionQuote> => {
    const { data, error } = await (await billingSchema(dataClient))
      .rpc('my_subscription_quote', { p_new_plan_id: planId, p_months: months }).setHeader(VERSION_HEADER, '2')
    if (error) throw new Error(error.message)
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
    const quote = { listCny: Number(row?.list_cny), creditCny: Number(row?.credit_cny), payableCny: Number(row?.payable_cny),
      isUpgrade: row?.is_upgrade === true }
    if (!Number.isFinite(quote.listCny + quote.creditCny + quote.payableCny)) throw new Error('my_subscription_quote answered no price')
    return quote
  },
  keep: 0,
})

export type PaypalPrices = {
  plans: Record<string, number>
  computers: Record<string, number>
  topupCnyPerUsd: number | null
  minTopupUsd: number
}

export const paypalPrices = replica({
  name: 'paypalPrices',
  scope: 'account',
  read: async (_owner: string): Promise<PaypalPrices> => {
    const { data, error } = await (await billingSchema(dataClient)).rpc('paypal_prices').setHeader(VERSION_HEADER, '2')
    if (error) throw new Error(error.message)
    const row = data as { plans?: Record<string, number>; computers?: Record<string, number>
      topup_cny_per_usd?: number | null; min_topup_usd?: number | null } | null
    return { plans: row?.plans ?? {}, computers: row?.computers ?? {},
      topupCnyPerUsd: Number(row?.topup_cny_per_usd) > 0 ? Number(row!.topup_cny_per_usd) : null,
      minTopupUsd: Number(row?.min_topup_usd) || 0 }
  },
  keep: 0,
})

/** PayPal is offered only for what has a USD price. */
export function hasUsdPrice(prices: PaypalPrices, item: PurchaseItem): boolean {
  if (item.kind === 'subscription') return prices.plans[item.planId] > 0
  if (item.kind === 'cloud_computer') return prices.computers[item.planId] > 0
  const perUsd = prices.topupCnyPerUsd
  return perUsd !== null && Math.round(item.amountCny / perUsd * 100) >= Math.round(prices.minTopupUsd * 100)
}
