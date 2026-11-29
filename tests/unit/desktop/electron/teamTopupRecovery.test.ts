import { afterEach, expect, it, vi } from 'vitest'
import { closeSettledTeamPayment, createTeamTopupCheckout, openTeamPayment, type OpenTeamPayment } from '../../../../apps/desktop/src/features/team/topup-checkout'
import type { TeamCheckoutIntent } from '../../../../apps/desktop/shared/team-topup'
import { serverNow } from '@gugu/core/shared/serverClock'
vi.mock('@gugu/core/shared/serverClock', () => ({ serverNow: vi.fn(() => Date.now()) }))
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals()
  vi.mocked(serverNow).mockReset().mockImplementation(() => Date.now())
})

function fixture() {
  const intent: TeamCheckoutIntent = { version: 1, actorId: 'actor', teamId: 'team', key: 'original-key', orderId: 'gtt-original', payType: 'alipay',
    quote: { id: 'quote', teamId: 'team', credits: 100, discountRate: '1.00', amountCny: '100.00', couponCode: null, couponDiscountCny: '0.00', expiresAt: Date.now() - 1000 } }
  let value: string | null = JSON.stringify(intent)
  const storage = { getItem: () => value, setItem: (_key: string, next: string) => { value = next }, removeItem: () => { value = null } }
  const open = vi.fn<OpenTeamPayment>(async () => ({ ok: true, order: { id: 'gtt-original', teamId: 'team', credits: 100, amountCny: '100.00', status: 'pending' } }))
  const checkout = createTeamTopupCheckout('actor', 'team', storage, open)
  return { intent, storage, open, checkout }
}
it('only clears the original recovery record after checking the same order; a fresh quote does not pay automatically', async () => {
  const f = fixture()
  expect(await f.checkout.restart()).toMatchObject({ id: 'gtt-original', status: 'pending' })
  expect(f.open).toHaveBeenCalledExactlyOnceWith(f.intent, 'replace'); expect(f.checkout.read()).toBeNull()
  expect(f.intent.orderId).toBe('gtt-original')
})
it('recovers a missing order acknowledgment with the original key before allowing a replacement', async () => {
  const f = fixture(); delete f.intent.orderId; f.storage.setItem('', JSON.stringify(f.intent))
  await f.checkout.restart()
  expect(f.open.mock.calls[0]).toEqual([f.intent, 'replace']); expect(f.checkout.read()).toBeNull()
})
it('keeps recovery on network refusal or a mismatched receipt', async () => {
  const f = fixture(); f.open.mockResolvedValueOnce({ ok: false, error: { code: 'dependency_unavailable' } })
  await expect(f.checkout.restart()).rejects.toMatchObject({ code: 'dependency_unavailable' })
  expect(f.checkout.read()).toEqual(f.intent)
  f.open.mockResolvedValueOnce({ ok: true, order: { id: 'gtt-another', teamId: 'team', credits: 100, amountCny: '100.00', status: 'pending' } })
  await expect(f.checkout.restart()).rejects.toMatchObject({ code: 'invalid_response' }); expect(f.checkout.read()).toEqual(f.intent)
})
it('returns a late paid result rather than creating another order', async () => {
  const f = fixture(); f.open.mockResolvedValueOnce({ ok: true, order: { id: 'gtt-original', teamId: 'team', credits: 100, amountCny: '100.00', status: 'paid' } })
  expect(await f.checkout.restart()).toMatchObject({ status: 'paid' }); expect(f.checkout.read()).toBeNull()
  expect(f.open).toHaveBeenCalledTimes(1)
})

it('forwards an existing validated paid receipt over the local close path and surfaces an IPC refusal for explicit retry', async () => {
  const f = fixture(), receipt = { id: 'gtt-original', teamId: 'team', credits: 100, amountCny: '100.00', status: 'paid' as const }
  f.open.mockResolvedValueOnce({ ok: false, error: { code: 'dependency_unavailable' } })
  await expect(closeSettledTeamPayment(f.intent, receipt, f.open)).rejects.toMatchObject({ code: 'dependency_unavailable' })
  expect(f.checkout.read()).toEqual(f.intent)
  f.open.mockResolvedValueOnce({ ok: true, order: receipt })
  await closeSettledTeamPayment(f.intent, receipt, f.open)
  expect(f.open.mock.calls[1]).toEqual([f.intent, 'settled', receipt])
  expect(f.checkout.read()).toEqual(f.intent)
})
it.each([-20, 20])('uses server time to start checkout when the device clock is offset by %i minutes', async minutes => {
  vi.useFakeTimers(); const serverTime = Date.UTC(2026, 10, 29, 4)
  vi.setSystemTime(serverTime + minutes * 60000); vi.mocked(serverNow).mockReturnValue(serverTime)
  const f = fixture(); f.checkout.clear()
  await f.checkout.start({ ...f.intent.quote, expiresAt: serverTime + 1000 }, 'alipay')
  expect(f.open).toHaveBeenCalledTimes(1)
  f.checkout.clear()
  expect(() => f.checkout.start({ ...f.intent.quote, expiresAt: serverTime - 1 }, 'alipay')).toThrow('Team checkout failed')
  expect(f.open).toHaveBeenCalledTimes(1)
})
it('passes the same server clock to main on IPC without persisting it as financial intent', async () => {
  const f = fixture(), serverTime = Date.UTC(2026, 10, 29, 4)
  vi.mocked(serverNow).mockReturnValue(serverTime)
  const invoke = vi.fn(async () => ({ ok: true, order: { id: 'gtt-original', teamId: 'team', credits: 100, amountCny: '100.00', status: 'pending' } }))
  vi.stubGlobal('window', { electronAPI: { invoke } })
  await openTeamPayment(f.intent)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('team-payment:open', { ...f.intent, serverTime })
  expect(f.checkout.read()).toEqual(f.intent)
})
