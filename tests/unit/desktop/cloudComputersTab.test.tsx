// @vitest-environment jsdom
import { act, createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../support/testHarness'

const rpc = vi.fn()
vi.mock('@gugu/core/cloud/billingSchema', () => ({ billingSchema: async () => ({ rpc }) }))
vi.mock('../../../apps/desktop/src/lib/installationCapabilities', () => ({ useCapability: () => true }))

import { myCloudComputer, parseMyCloudComputer, useCloudComputersTab } from '../../../apps/desktop/src/lib/billing/myCloudComputer'
import { followRendererSession, queryClient } from '../../../apps/desktop/src/lib/replica'
import { publishRendererSession } from '../../../apps/desktop/src/lib/sessionPublication'

const personal = { owner_kind: 'personal', payer_id: null, members: [], purchase_blocked: null }
const offer = { plan_id: 'standard', price_cny: 17, price_credits: 17, period_days: 11, included_hours: 13, overage_credits_per_hour: 1, cpu_cores: 2, memory_gb: 4, disk_gb: 12 }
const bought = { plan_id: 'standard', state: 'expired', machine_id: 'old', ends_at: '2026-09-30T00:00:00Z', can_reopen: false, files_until: null, cpu_cores: 2, memory_gb: 4, disk_gb: 12 }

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
    expect(await tabFor({ data: { ...personal, on_sale: [offer], mine: null }, error: null })).toBe(true)
  })

  it('stays for a computer bought before, whatever is on sale', async () => {
    expect(await tabFor({ data: { ...personal, on_sale: [], mine: bought }, error: null })).toBe(true)
  })

  it('is not there with nothing on sale and nothing bought', async () => {
    expect(await tabFor({ data: { ...personal, on_sale: [], mine: null }, error: null })).toBe(false)
  })

  it('does not persist team members or current quotes with a period', () => {
    const value = parseMyCloudComputer({ owner_kind: 'shared', payer_id: 'group', purchase_blocked: null, mine: bought,
      on_sale: [offer], members: [{ member_id: 'other', display_name: 'sample-colleague', mine: bought }] })
    myCloudComputer.at().set(value)
    const saved = localStorage.getItem('gugu.readModel.v1:owner')!
    expect(saved).not.toContain('sample-colleague')
    expect(saved).not.toContain('price_credits')
    expect(saved).not.toContain('price_cny')
    expect(saved).toContain('expired')
  })

  it('never paints a previously saved price while a delayed empty answer is pending', async () => {
    const key = ['myCloudComputer', 'owner']
    const value = parseMyCloudComputer({ ...personal, on_sale: [offer], mine: null })
    followRendererSession('SIGNED_OUT', null)
    localStorage.setItem('gugu.readModel.v1:owner', JSON.stringify({ [JSON.stringify(key)]: { key, value, at: Date.now() } }))
    followRendererSession('SIGNED_IN', 'owner')
    const answer = Promise.withResolvers<unknown>()
    rpc.mockReturnValue(answer.promise)
    const frames: boolean[] = []
    const harness = createReactHarness()
    try {
      await harness.render(createElement(() => { frames.push(useCloudComputersTab()); return null }))
      await vi.waitFor(() => expect(rpc).toHaveBeenCalled())
      expect(frames[0]).toBe(false)
      await act(async () => answer.resolve({ data: { ...personal, on_sale: [], mine: null }, error: null }))
      await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(frames).not.toContain(true)
    } finally { harness.cleanup() }
  })

  it('drops the last offer after leaving Market in the same session', async () => {
    rpc.mockResolvedValue({ data: { ...personal, on_sale: [offer], mine: null }, error: null })
    const harness = createReactHarness()
    let shown = false
    try {
      await harness.render(createElement(() => { shown = useCloudComputersTab(); return null }))
      await vi.waitFor(() => expect(shown).toBe(true))
    } finally { harness.cleanup({ keepReads: true }) }
    await vi.waitFor(() => expect(myCloudComputer.peekValue()).toBeUndefined())
  })

  it('restores the previous purchase without its offers and retains it if the next read fails', async () => {
    myCloudComputer.at().set(parseMyCloudComputer({ ...personal, on_sale: [offer], mine: bought }))
    const saved = localStorage.getItem('gugu.readModel.v1:owner')!
    followRendererSession('SIGNED_OUT', null)
    localStorage.setItem('gugu.readModel.v1:owner', saved)
    followRendererSession('SIGNED_IN', 'owner')
    expect(myCloudComputer.peekValue()).toMatchObject({ mine: { state: 'expired' }, onSale: [] })
    expect(await tabFor({ data: null, error: { message: 'offline' } })).toBe(true)
  })

  it('withdraws an unowned offer on a failed refresh and shows it again only after a good answer', async () => {
    const available = { data: { ...personal, on_sale: [offer], mine: null }, error: null }
    rpc.mockResolvedValue(available)
    const harness = createReactHarness()
    let shown = false
    try {
      await harness.render(createElement(() => { shown = useCloudComputersTab(); return null }))
      await vi.waitFor(() => expect(shown).toBe(true))
      rpc.mockResolvedValue({ data: null, error: { message: 'unavailable' } })
      await act(async () => { await myCloudComputer.refresh() })
      expect(shown).toBe(false)
      rpc.mockResolvedValue(available)
      await act(async () => { await myCloudComputer.refresh() })
      expect(shown).toBe(true)
    } finally { harness.cleanup() }
  })

  it('is not there on a server that does not sell them by the machine', async () => {
    expect(await tabFor({ data: null, error: { code: 'PGRST202', message: 'Could not find the function billing.my_cloud_computer' } })).toBe(false)
  })
})
