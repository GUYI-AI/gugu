// @vitest-environment jsdom
// 云电脑试用:领的时候带本机的哈希;拿不出哈希的端不给领,不能购买的端不给买;选文件夹处的入口随账号的状态说话。
import { act, createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../support/testHarness'

const rpc = vi.fn()
const links = vi.hoisted(() => ({ available: true }))
const host = vi.hoisted(() => ({ readDeviceClaimHash: undefined as undefined | (() => Promise<string>), kind: 'electron', capabilities: {} }))
const toast = vi.hoisted(() => vi.fn())
vi.mock('@gugu/core/cloud/billingSchema', () => ({ billingSchema: async () => ({ rpc }) }))
vi.mock('@/lib/installationCapabilities', () => ({ useCapability: () => true }))
vi.mock('@/platform', () => ({ platform: host }))
vi.mock('@/lib/session/appLinks', () => ({ billingLinksAvailable: () => links.available }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => false }))
vi.mock('@/components/toastContext', () => ({ useToast: () => ({ toast }) }))
vi.mock('@/lib/devices/cloudComputer', () => ({ cloudComputer: { refresh: vi.fn() } }))
vi.mock('@/lib/cloudComputerClient', () => ({ rendererCloudComputerClient: () => ({ usage: async () => null }) }))

import '@/i18n/registerCloudComputersCatalog'
import { BuyPage } from '@/components/cloudComputer/BuyPage'
import { useCloudComputerEntry } from '@/components/cloudComputer/entry'
import { parseMyCloudComputer } from '@/lib/billing/myCloudComputer'
import { queryClient } from '@/lib/replica'
import { publishRendererSession } from '@/lib/sessionPublication'

const offer = { plan_id: 'standard', price_cny: 69, price_credits: 69, period_days: 30, included_hours: 60, overage_credits_per_hour: 1, cpu_cores: 2, memory_gb: 4, disk_gb: 12 }
const period = (state: string) => ({ plan_id: 'standard', state, cpu_cores: 2, memory_gb: 4, disk_gb: 12,
  machine_id: null, ends_at: null, files_until: null, can_reopen: false, trial: true })
const account = { owner_kind: 'personal', payer_id: null, purchase_blocked: null, members: [], on_sale: [offer] }
const offered = { ...account, mine: null, trial: { plan_id: 'standard', hours: 24 } }
const hash = 'a'.repeat(64)
const find = (testId: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)

beforeEach(() => {
  rpc.mockReset(); toast.mockReset(); queryClient.clear(); localStorage.clear()
  links.available = true
  host.readDeviceClaimHash = async () => hash
  publishRendererSession('SIGNED_IN', { user: { id: 'owner' } } as never)
})

describe('buying page with a trial to claim', () => {
  async function page(onPurchased = vi.fn(), answer: unknown = offered) {
    const harness = createReactHarness()
    await harness.render(createElement(BuyPage, { billing: parseMyCloudComputer(answer), renewOwn: false, onBack: () => {}, onPurchased }))
    return { harness, onPurchased }
  }

  it('claims with this device’s hash, then shows the delivery', async () => {
    rpc.mockImplementation(async (name: string) => name === 'claim_cloud_computer_trial'
      ? { error: null } : { data: { ...account, mine: period('being_delivered'), trial: null }, error: null })
    const { harness, onPurchased } = await page()
    try {
      await act(async () => { find('cloud-computer-trial')!.click() })
      await vi.waitFor(() => expect(onPurchased).toHaveBeenCalledOnce())
      expect(rpc).toHaveBeenCalledWith('claim_cloud_computer_trial', { p_device_hash: hash })
    } finally { harness.cleanup() }
  })

  it('says why the database refused', async () => {
    rpc.mockImplementation(async (name: string) => name === 'claim_cloud_computer_trial'
      ? { error: { message: 'trial_device_used' } } : { data: offered, error: null })
    const { harness, onPurchased } = await page()
    try {
      await act(async () => { find('cloud-computer-trial')!.click() })
      await vi.waitFor(() => expect(toast).toHaveBeenCalled())
      expect(toast.mock.calls[0]![2]).toMatch(/已经领过|already claimed/)
      expect(onPurchased).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })

  it('offers no purchase where this build cannot sell, and no trial without a device hash', async () => {
    links.available = false
    let shown = await page(vi.fn(), { ...offered, on_sale: [offer, { ...offer, plan_id: 'power', price_cny: 199, price_credits: 199 }] })
    expect(find('cloud-computer-trial')).not.toBeNull()
    expect(find('cloud-computer-pay')).toBeNull()
    // No price, no words about buying, and no other configuration to switch to.
    expect(document.body.textContent).not.toMatch(/¥|购买|续费|充值|退款|积分|加强|Buy|Renew|Top up|Refund|credits|Power/)
    expect(document.querySelector('[role="radio"]')).toBeNull()
    shown.harness.cleanup()
    links.available = true
    host.readDeviceClaimHash = undefined
    shown = await page()
    expect(find('cloud-computer-trial')).toBeNull()
    expect(find('cloud-computer-pay')).not.toBeNull()
    shown.harness.cleanup()
  })
})

describe('the entry beside the folder pickers', () => {
  async function hint(answer: unknown): Promise<string | undefined | null> {
    queryClient.clear()
    rpc.mockResolvedValue({ data: answer, error: null })
    let entry: ReturnType<typeof useCloudComputerEntry> = null
    const harness = createReactHarness()
    const Probe = () => { entry = useCloudComputerEntry(); return null }
    await harness.render(createElement(Probe))
    await vi.waitFor(() => { expect(rpc).toHaveBeenCalled(); expect(queryClient.isFetching()).toBe(0) })
    await harness.render(createElement(Probe))
    harness.cleanup()
    return entry ? (entry as { hint?: string }).hint : null
  }

  it('says what this account can do now, and goes away once it has one', async () => {
    expect(await hint(offered)).toBeUndefined()
    expect(await hint({ ...account, mine: null, trial: null })).toMatch(/69/)
    expect(await hint({ ...account, mine: period('being_delivered'), trial: null })).toMatch(/开通|Setting up/)
    expect(await hint({ ...account, mine: period('expired'), trial: null })).toMatch(/到期|Expired/)
    expect(await hint({ ...account, mine: period('active'), trial: null })).toBeNull()
    expect(await hint({ ...account, on_sale: [], mine: null, trial: null })).toBeNull()
    links.available = false
    expect(await hint({ ...account, mine: null, trial: null })).toBeNull()
  })
})
