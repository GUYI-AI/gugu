import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { page, userEvent } from 'vitest/browser'
import { TeamProvider, TeamAccessGate } from '@/features/team/context'
import { TeamTopupDialog } from '@/features/team/TeamTopupDialog'
import { TeamPage } from '@/features/team/TeamPage'
import { TeamCheckoutError } from '../../../../../edition-team/wire/team-topup'
import type { OpenTeamPayment } from '@/features/team/topup-checkout'
import { mockTeamApi, teamUser, teamApiDouble } from '../../../../../../../tests/fixtures/teamEdition'
vi.mock('@/features/team/runtime', async () => (await import('../../../../../../../tests/fixtures/teamEdition')).teamRuntimeDouble)
import { queryClient } from '@/lib/replica'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/features/team/team.css'
const storageKey = 'gugu:team-topup:v1:team-person-lin:team-ming'
let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  await i18n.changeLanguage('zh-CN'); await page.viewport(1100, 850)
  document.documentElement.dataset.theme = 'light'; localStorage.removeItem(storageKey)
})
afterEach(() => { harness?.cleanup(); queryClient.clear(); vi.unstubAllGlobals() })
async function mount(api: ReturnType<typeof mockTeamApi>, openPayment: OpenTeamPayment, settled = vi.fn(async () => undefined)) {
  harness = createReactHarness(); teamApiDouble.current = api
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate>
    <TeamTopupDialog openPayment={openPayment} onClose={vi.fn()} onSettled={settled} />
  </TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('a real team recharge dialog loads', () => document.querySelector('[role=dialog]') !== null)
}
const click = (name: string) => act(async () => { await userEvent.click(page.getByRole('button', { name, exact: true })) })
it('applies a server coupon, opens one original intent and refreshes only after a paid order read', async () => {
  let status: 'pending' | 'paid' = 'pending'
  const base = mockTeamApi('admin'), topupQuote = vi.fn(base.topupQuote), settled = vi.fn(async () => undefined)
  const open = vi.fn<OpenTeamPayment>(async intent => ({ ok: true, order: { id: 'gtt-owned-ui', teamId: intent.teamId,
    credits: intent.quote.credits, amountCny: intent.quote.amountCny, status: 'pending' } }))
  await mount({ ...base, topupQuote, topupOrder: async (teamId, id) => ({ id, teamId, credits: 500, amountCny: '425.00', status }) }, open, settled)
  await until('the undiscounted coupon-free quote loads', () => /[¥￥]475/.test(document.body.textContent ?? ''))
  const count = topupQuote.mock.calls.length
  await click('有优惠码？')
  await act(async () => { await userEvent.fill(page.getByRole('textbox', { name: '优惠码' }), 'NEWTEAM') })
  expect(topupQuote.mock.calls.length).toBe(count)
  expect(page.getByRole('button', { name: '支付' }).element()).toBeDisabled()
  await click('使用')
  await until('the server returns 425 and a 50 deduction', () => /[¥￥]425/.test(document.body.textContent ?? '') && /优惠码 NEWTEAM/.test(document.body.textContent ?? ''))
  expect(document.body.textContent).toMatch(/已省.*75/)
  expect(topupQuote.mock.calls.at(-1)?.[0]).toMatchObject({ teamId: 'team-ming', credits: 500, couponCode: 'NEWTEAM' })
  const pay = page.getByRole('button', { name: /^支付.*425/ })
  await act(async () => { (pay.element() as HTMLButtonElement).click(); (pay.element() as HTMLButtonElement).click() })
  await until('the original order opens', () => open.mock.calls.length === 1 && document.body.textContent?.includes('订单尚未确认到账') === true)
  expect(settled).not.toHaveBeenCalled()
  expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ orderId: 'gtt-owned-ui', quote: { couponCode: 'NEWTEAM', amountCny: '425.00' } })
  status = 'paid'
  await until('only an authorized paid order confirms the credit', () => document.body.textContent?.includes('充值已到账') === true)
  expect(settled).toHaveBeenCalledTimes(1); expect(localStorage.getItem(storageKey)).toBeNull()
  expect(open.mock.calls[1]?.[1]).toBe('settled')
  if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: '__screenshots__/team-topup-paid.png' })
})
it('checks the same key after response loss, then replaces an expired entry only after reviewing a fresh quote', async () => {
  const base = mockTeamApi('admin'), topupQuote = vi.fn(base.topupQuote)
  const open = vi.fn<OpenTeamPayment>().mockRejectedValueOnce(new TeamCheckoutError('dependency_unavailable'))
    .mockImplementation(async intent => ({ ok: true, order: { id: 'gtt-recovered-ui', teamId: intent.teamId,
      credits: intent.quote.credits, amountCny: intent.quote.amountCny, status: 'pending' } }))
  const api = { ...base, topupQuote, topupOrder: async (teamId: string, id: string) => ({ id, teamId, credits: 500, amountCny: '475.00', status: 'pending' as const }) }
  await mount(api, open)
  await until('the original quote is available', () => /[¥￥]475/.test(document.body.textContent ?? ''))
  await act(async () => { await userEvent.click(page.getByRole('button', { name: /^支付.*475/ })) })
  await until('the failed acknowledgment retains recovery', () => document.body.textContent?.includes('继续原订单支付') === true)
  const original = JSON.parse(localStorage.getItem(storageKey)!)
  original.quote.expiresAt = Date.now() - 1; localStorage.setItem(storageKey, JSON.stringify(original))
  const quoteCalls = topupQuote.mock.calls.length
  harness.cleanup(); await mount(api, open)
  await until('the expired original intent is restored', () => document.body.textContent?.includes('本次付款入口已过期') === true)
  expect(topupQuote.mock.calls.length).toBe(quoteCalls)
  expect(page.getByRole('button', { name: '继续原订单支付' }).query()).toBeNull()
  await click('重新下单')
  await until('a new quote is displayed without automatically paying', () => /[¥￥]475/.test(document.body.textContent ?? '') && localStorage.getItem(storageKey) === null)
  expect(open.mock.calls[1][0]).toEqual(original)
  expect(open.mock.calls[1][1]).toBe('replace')
  expect(open.mock.calls[1][0].key).toBe(open.mock.calls[0][0].key)
  expect(open).toHaveBeenCalledTimes(2)
  expect(topupQuote.mock.calls.length).toBeGreaterThan(quoteCalls)
  expect(document.body.textContent).not.toContain('充值已到账')
})
it.each([['a phone or the web', undefined], ['the desktop app', { invoke: vi.fn() }]])('offers recharge from the balance only where the payment window exists: %s', async (_client, bridge) => {
  vi.stubGlobal('electronAPI', bridge)
  await page.viewport(390, 844)
  harness = createReactHarness(); teamApiDouble.current = mockTeamApi('admin')
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage phone section="credits" /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the team balance loads', () => harness.container.querySelector('.gg-team-balance strong')?.textContent?.includes('1,236') === true)
  expect(page.getByRole('button', { name: '充值记录', exact: true }).query()).not.toBeNull()
  if (import.meta.env.VITE_TEAM_CAPTURE === '1') await page.screenshot({ path: `__screenshots__/team-balance-${bridge ? 'desktop' : 'phone'}.png` })
  if (!bridge) { expect(page.getByRole('button', { name: '充值', exact: true }).query()).toBeNull(); return }
  await click('充值')
  await until('the recharge dialog opens', () => document.querySelector('[role=dialog]') !== null)
})
it('does not offer recharge to an ordinary member', async () => {
  const api = mockTeamApi('member'), topupQuote = vi.fn(api.topupQuote)
  harness = createReactHarness(); teamApiDouble.current = { ...api, topupQuote }
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage section="credits" /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  await until('the ordinary team page loads', () => harness.container.querySelectorAll('.gg-team-member').length > 0)
  expect(harness.container.textContent).not.toContain('充值'); expect(topupQuote).not.toHaveBeenCalled()
})
