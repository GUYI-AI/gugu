import { expect, it, vi } from 'vitest'
import { createTeamTopupCheckout, type OpenTeamPayment } from '../../../../apps/desktop/src/features/team/topup-checkout'
import type { TeamCheckoutIntent } from '../../../../apps/desktop/edition-team/wire/team-topup'

function fixture() {
  const intent: TeamCheckoutIntent = { version: 1, actorId: 'actor', teamId: 'team', key: 'original-key', orderId: 'gtt-original', payType: 'alipay',
    quote: { id: 'quote', teamId: 'team', credits: 100, discountRate: '1.00', amountCny: '100.00', couponCode: null, couponDiscountCny: '0.00', expiresAt: Date.now() - 1000 } }
  let value: string | null = JSON.stringify(intent)
  const storage = { getItem: () => value, setItem: (_key: string, next: string) => { value = next }, removeItem: () => { value = null } }
  const open = vi.fn<OpenTeamPayment>(async () => ({ ok: true, order: { id: 'gtt-original', teamId: 'team', credits: 100, amountCny: '100.00', status: 'pending' } }))
  return { intent, open, checkout: createTeamTopupCheckout('actor', 'team', storage, open) }
}
it('restarts an expired entry once at a time through the original key', async () => {
  const f = fixture(), first = f.checkout.restart()
  expect(f.checkout.restart()).toBe(first)
  await expect(f.checkout.retry()).rejects.toMatchObject({ code: 'checkout_pending' })
  expect(await first).toMatchObject({ id: 'gtt-original', status: 'pending' })
  expect(f.open).toHaveBeenCalledExactlyOnceWith(f.intent, 'replace'); expect(f.checkout.read()).toBeNull()
})
it('returns a late paid result rather than creating another order', async () => {
  const f = fixture(); f.open.mockResolvedValueOnce({ ok: true, order: { id: 'gtt-original', teamId: 'team', credits: 100, amountCny: '100.00', status: 'paid' } })
  expect(await f.checkout.restart()).toMatchObject({ status: 'paid' }); expect(f.checkout.read()).toBeNull()
  expect(f.open).toHaveBeenCalledTimes(1)
})
