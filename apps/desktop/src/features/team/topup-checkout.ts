import { readTeamCheckoutIntent, TeamCheckoutError, type TeamCheckoutIntent, type TeamPayType, type TeamTopupQuote, type TeamTopupOrder } from '../../../edition-team/wire/team-topup'
import { serverNow } from '@gugu/core/shared/serverClock'

export type OpenTeamPayment = (intent: TeamCheckoutIntent, action?: 'replace' | 'settled') => Promise<{ ok: true; order?: TeamTopupOrder } | { ok: false; error: { code: string } }>
const definitive = new Set(['invalid_amount', 'invalid_request', 'quote_expired', 'coupon_invalid', 'coupon_unavailable', 'coupon_not_applicable'])
export function createTeamTopupCheckout(actorId: string, teamId: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, open: OpenTeamPayment) {
  const key = `gugu:team-topup:v1:${actorId}:${teamId}`
  let flight: Promise<TeamCheckoutIntent> | null = null
  let replacement: Promise<TeamTopupOrder> | null = null
  const read = (): TeamCheckoutIntent | null => {
    let raw: string | null
    try { raw = storage.getItem(key) } catch { throw new TeamCheckoutError('storage_unavailable') }
    if (raw === null) return null
    try { return readTeamCheckoutIntent(JSON.parse(raw), actorId, teamId) }
    catch { throw new TeamCheckoutError('recovery_invalid') }
  }
  const write = (intent: TeamCheckoutIntent) => {
    const raw = JSON.stringify(intent)
    try { storage.setItem(key, raw); if (storage.getItem(key) !== raw) throw new Error('Team checkout storage readback differs') }
    catch { throw new TeamCheckoutError('storage_unavailable') }
  }
  const clear = () => { try { storage.removeItem(key) } catch { throw new TeamCheckoutError('storage_unavailable') } }
  // Resolve the original idempotency key, even after response loss; never a second order for it.
  const resolve = (intent: TeamCheckoutIntent, action?: 'replace') => open(intent, action).then(answer => {
    if (!answer.ok) throw new TeamCheckoutError(answer.error.code)
    const order = answer.order
    if (!order || order.teamId !== teamId || order.credits !== intent.quote.credits || order.amountCny !== intent.quote.amountCny
      || !order.id.startsWith('gtt-') || intent.orderId && order.id !== intent.orderId) throw new TeamCheckoutError('invalid_response')
    return order
  }).catch((cause: unknown) => {
    if (!intent.orderId && cause instanceof TeamCheckoutError && definitive.has(cause.code)) clear()
    throw cause
  })
  async function perform(intent: TeamCheckoutIntent): Promise<TeamCheckoutIntent> {
    if (replacement) throw new TeamCheckoutError('checkout_pending')
    if (flight) return flight
    flight = resolve(intent).then(order => {
      const accepted = { ...intent, orderId: order.id }; write(accepted); return accepted
    }).finally(() => { flight = null })
    return flight
  }
  return {
    read, clear,
    restart(): Promise<TeamTopupOrder> {
      const intent = read()
      if (flight || !intent) throw new TeamCheckoutError(intent ? 'checkout_pending' : 'not_found')
      replacement ??= resolve(intent, 'replace').then(order => { clear(); return order }).finally(() => { replacement = null })
      return replacement
    },
    start(quote: TeamTopupQuote, payType: TeamPayType) {
      const existing = read()
      if (existing) {
        if (existing.quote.id !== quote.id || existing.payType !== payType) throw new TeamCheckoutError('checkout_pending')
        return perform(existing)
      }
      if (quote.teamId !== teamId || quote.expiresAt <= serverNow()) throw new TeamCheckoutError('quote_expired')
      const intent = readTeamCheckoutIntent({ version: 1, actorId, teamId, quote, payType, key: crypto.randomUUID() }, actorId, teamId)
      write(intent)
      return perform(intent)
    },
    retry() { const intent = read(); if (!intent) throw new TeamCheckoutError('not_found'); return perform(intent) },
  }
}
/** The payment page opens in a window the desktop app owns (edition-team/main/payment-host.ts): phones and web have none. */
export const canOpenTeamPayment = () => Boolean(window.electronAPI?.invoke)

export const openTeamPayment: OpenTeamPayment = async (intent, action) => {
  const invoke = window.electronAPI?.invoke
  if (!invoke) throw new TeamCheckoutError('payment_unavailable')
  const answer = await invoke('team-payment:open', action ? { ...intent, action } : intent)
  if (!answer || typeof answer !== 'object' || !('ok' in answer)) throw new TeamCheckoutError('invalid_response')
  const value = answer as Awaited<ReturnType<OpenTeamPayment>>
  if (value.ok !== true && value.ok !== false) throw new TeamCheckoutError('invalid_response')
  if (value.ok === false && (!value.error || typeof value.error.code !== 'string')) throw new TeamCheckoutError('invalid_response')
  if (value.ok === true && value.order && typeof value.order.id !== 'string') throw new TeamCheckoutError('invalid_response')
  return value
}
