// @vitest-environment jsdom
import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../support/testHarness'

const rpc = vi.fn()
vi.mock('@gugu/core/cloud/billingSchema', () => ({ billingSchema: async () => ({ rpc }) }))
vi.mock('../../../apps/desktop/src/lib/installationCapabilities', () => ({ useCapability: () => true }))

import { useCloudComputersTab } from '../../../apps/desktop/src/lib/billing/myCloudComputer'
import { queryClient } from '../../../apps/desktop/src/lib/replica'
import { publishRendererSession } from '../../../apps/desktop/src/lib/sessionPublication'

const offer = { plan_id: 'standard', price_cny: 69, period_days: 30, included_hours: 60, overage_credits_per_hour: 1, cpu_cores: 2, memory_gb: 4, disk_gb: 12 }
const bought = { plan_id: 'standard', state: 'expired', cpu_cores: 2, memory_gb: 4, disk_gb: 12 }

async function tabFor(answer: unknown): Promise<boolean> {
  rpc.mockResolvedValue(answer)
  let shown = false
  const harness = createReactHarness()
  await harness.render(createElement(() => { shown = useCloudComputersTab(); return null }))
  await vi.waitFor(() => { expect(rpc).toHaveBeenCalled(); expect(queryClient.isFetching()).toBe(0) })
  await harness.render(createElement(() => { shown = useCloudComputersTab(); return null }))
  harness.cleanup()
  return shown
}

describe('the cloud computer tab of the market', () => {
  beforeEach(() => {
    rpc.mockReset()
    queryClient.clear()
    localStorage.clear()
    publishRendererSession('SIGNED_IN', { user: { id: 'owner' } } as never)
  })

  it('is there when something is on sale', async () => {
    expect(await tabFor({ data: { on_sale: [offer], mine: null }, error: null })).toBe(true)
  })

  it('stays for a computer bought before, whatever is on sale', async () => {
    expect(await tabFor({ data: { on_sale: [], mine: bought }, error: null })).toBe(true)
  })

  it('is not there with nothing on sale and nothing bought', async () => {
    expect(await tabFor({ data: { on_sale: [], mine: null }, error: null })).toBe(false)
  })

  it('is not there on a server that does not sell them by the machine', async () => {
    expect(await tabFor({ data: null, error: { code: 'PGRST202', message: 'Could not find the function billing.my_cloud_computer' } })).toBe(false)
  })
})
