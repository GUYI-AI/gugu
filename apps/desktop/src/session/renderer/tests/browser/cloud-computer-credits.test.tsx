import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import { i18n, setLocalePreference } from '@/i18n'
import { CloudComputerPane } from '@/components/cloudComputer/CloudComputerPane'
import { parseMyCloudComputer, type MyCloudComputer } from '@/lib/billing/cloudComputerOrder'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/index.css'
import '@/styles/tokens.css'

const fixture = vi.hoisted(() => ({
  billing: null as MyCloudComputer | null, snapshot: null as CloudComputerSnapshot | null,
  rpc: vi.fn(), wake: vi.fn(), reload: vi.fn(), toast: vi.fn(), open: vi.fn(),
}))
vi.mock('@/lib/devices/cloudComputer', async original => ({
  ...await original<object>(),
  cloudComputer: { refresh: async () => {} },
  useCloudComputer: () => ({ state: 'value', value: { available: true, snapshot: fixture.snapshot }, error: null }),
  wakeCloudComputer: fixture.wake,
}))
vi.mock('@/lib/billing/myCloudComputer', async original => ({
  ...await original<object>(),
  myCloudComputer: { peek: () => ({ state: 'value', value: fixture.billing, error: null }), refresh: fixture.reload },
  useMyCloudComputer: () => ({ state: 'value', value: fixture.billing, error: null }),
  cloudComputerUsage: { refresh: async () => {} }, useCloudComputerUsage: () => ({ state: 'unknown' }),
  provisionCloudComputer: vi.fn(), sleepCloudComputer: vi.fn(),
}))
vi.mock('@/lib/billing/useSpendingPower', async original => ({
  ...await original<object>(), useSpendingPower: () => ({ balance: null }), refreshSpendingPower: vi.fn(),
}))
vi.mock('@/components/cloudComputer/agents', () => ({ useAgentsOn: () => ({ agents: [], partial: false }) }))
vi.mock('@/lib/session/openDashboard', () => ({ openDashboard: fixture.open }))
vi.mock('@/lib/sessionPublication', async original => ({ ...await original<object>(), getRendererSession: () => ({ user: { id: 'fixture-buyer' } }) }))
vi.mock('@gugu/core/cloud/billingSchema', async original => ({ ...await original<object>(), billingSchema: async () => ({ rpc: fixture.rpc }) }))

const spec = { plan_id: 'standard', cpu_cores: 3, memory_gb: 7, disk_gb: 19 }
const offer = { ...spec, price_credits: 17.25, period_days: 11, included_hours: 13, overage_credits_per_hour: 0.39 }
const personal = { owner_kind: 'personal', payer_id: null, purchase_blocked: null, members: [], on_sale: [offer], mine: null }
const live = { ...spec, machine_id: 'b'.repeat(32), state: 'active', ends_at: '2030-09-12T00:00:00Z', files_until: null, can_reopen: false }
let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  vi.clearAllMocks()
  setLocalePreference('zh-CN')
  await i18n.changeLanguage('zh-CN')
  await page.viewport(1050, 860)
  document.documentElement.dataset.theme = 'light'
  fixture.snapshot = { state: 'none', deviceId: null, error: null, since: null }
  fixture.rpc.mockImplementation((_name: string, body: Record<string, unknown>) => ({
    abortSignal: async () => ({ error: null, data: {
      request_id: body.p_request_id, period_id: 'fixture-period', price_credits: offer.price_credits, plan_id: offer.plan_id,
      member_id: body.p_member_id, machine_id: body.p_machine_id, payer_id: fixture.billing!.payerId, owner_kind: fixture.billing!.ownerKind,
      state: body.p_machine_id ? 'active' : 'being_delivered', starts_at: body.p_machine_id ? live.ends_at : null,
      ends_at: body.p_machine_id ? '2030-09-23T00:00:00Z' : null,
    } }),
  }))
})
afterEach(() => { harness?.cleanup() })
const mount = async (data: unknown) => {
  fixture.billing = parseMyCloudComputer(data)
  harness = createReactHarness()
  await renderWithAppProviders(harness, <CloudComputerPane />, { auth: { id: 'fixture-buyer' }, toast: fixture.toast })
}
const click = (id: string) => userEvent.click(page.getByTestId(id))
async function capture(name: string) {
  if (import.meta.env.VITE_COMPUTER_CAPTURE === '1') {
    await page.screenshot({ path: '__screenshots__/credit-computer/' + name + '.png', animations: 'disabled' })
  }
}

it('reviews and confirms a personal credit order inside the app', async () => {
  await mount(personal)
  await click('cloud-computer-buy')
  await capture('personal-quote')
  await click('cloud-computer-pay')
  expect(document.body.textContent).toContain('从个人账户扣除 17.25 积分')
  expect(fixture.rpc).not.toHaveBeenCalled()
  await capture('personal-confirm')
  await click('cloud-computer-confirm')
  await until('receipt confirmed and bill reloaded', () => fixture.toast.mock.calls.length === 1)
  expect(fixture.rpc).toHaveBeenCalledWith('buy_cloud_computer', {
    p_request_id: expect.any(String), p_member_id: null, p_machine_id: null, p_offer: offer,
  })
  expect(fixture.reload).toHaveBeenCalledTimes(1)
  expect(fixture.open).not.toHaveBeenCalled()
})

it('requires an explicit team member and renews only that member’s live machine', async () => {
  await mount({ ...personal, owner_kind: 'shared', payer_id: 'shared', members: [
    { member_id: 'one', display_name: '陈杉', mine: null }, { member_id: 'two', display_name: '林晓', mine: live },
  ] })
  await click('cloud-computer-buy')
  expect(page.getByTestId('cloud-computer-pay').elements()).toHaveLength(0)
  await userEvent.click(page.getByRole('radio', { name: /林晓/ }))
  await capture('team-member')
  await click('cloud-computer-pay')
  const charge = i18n.t('cloudComputers:checkout.sharedCharge', { amount: 17.25 })
  expect(charge).toContain('17.25')
  expect(document.body.textContent).toContain(charge)
  expect(document.body.textContent).not.toContain('从个人账户扣除')
  expect(document.body.textContent).toContain('林晓')
  expect(fixture.rpc).not.toHaveBeenCalled()
  await capture('team-renew')
  await click('cloud-computer-confirm')
  await until('team order confirmed', () => fixture.toast.mock.calls.length === 1)
  expect(fixture.rpc).toHaveBeenCalledWith('buy_cloud_computer', {
    p_request_id: expect.any(String), p_member_id: 'two', p_machine_id: live.machine_id, p_offer: offer,
  })
  expect(fixture.open).not.toHaveBeenCalled()
  expect(page.getByTestId('cloud-computer-row').elements()).toHaveLength(0)
})

it.each(['expired', 'credits_exhausted'])('offers free retrieval for a sleeping machine stopped by %s', async reason => {
  await page.viewport(390, 844)
  fixture.snapshot = { state: 'asleep', deviceId: 'fixture-device', plan: live.plan_id, reason, since: null, error: null }
  await mount({ ...personal, mine: { ...live, state: reason === 'expired' ? 'expired' : 'active', files_until: '2030-09-29T00:00:00Z' } })
  await click('cloud-computer-row')
  await capture(reason + '-stopped')
  await click('cloud-computer-move-out')
  await until('manual retrieval instructions shown', () => !!document.body.textContent?.includes('下载到本机'))
  await capture(reason + '-retrieve')
  expect(fixture.wake).toHaveBeenCalledExactlyOnceWith({ purpose: 'move_out' })
  expect(fixture.rpc).not.toHaveBeenCalled()
  expect(document.body.textContent).not.toContain('搬回成功')
})

it('keeps a non-paying member’s existing computer while hiding purchase and replacement orders', async () => {
  fixture.snapshot = { state: 'asleep', deviceId: 'fixture-device', plan: live.plan_id, since: null, error: null }
  await mount({ ...personal, owner_kind: 'shared', payer_id: 'shared', mine: live, on_sale: [], purchase_blocked: 'forbidden' })
  expect(page.getByTestId('cloud-computer-buy').elements()).toHaveLength(0)
  await click('cloud-computer-row')
  expect(page.getByRole('button', { name: '续费' }).elements()).toHaveLength(0)
  expect(page.getByTestId('cloud-computer-move-out').elements()).toHaveLength(0)
  expect(fixture.rpc).not.toHaveBeenCalled()
})
