// @vitest-environment jsdom
// 云电脑管理页的删除:点一下只问,确认了才删;收回的和不是按台买的不给删。
import { act, createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../support/testHarness'
import type { CloudComputerData } from '../../../apps/desktop/src/components/cloudComputer/data'

const remove = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/billing/myCloudComputer', () => ({ removeCloudComputer: remove, provisionCloudComputer: vi.fn(), sleepCloudComputer: vi.fn() }))
vi.mock('@/lib/billing/useSpendingPower', () => ({ useSpendingPower: () => ({ balance: null }) }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('@/components/cloudComputer/agents', () => ({ useAgentsOn: () => ({ agents: [], partial: false }) }))

import '@/i18n/registerCloudComputersCatalog'
import { ManagePage } from '@/components/cloudComputer/ManagePage'

const target = { machineId: 'm1', generation: 'g1' }
function data(extra: { plan?: string; trouble?: 'lost' }): CloudComputerData {
  return {
    billing: { ownerKind: 'personal', payerId: null, purchaseBlocked: null, members: [], onSale: [], mine: { planId: 'standard', cpuCores: 2, memoryGb: 4, diskGb: 12, machineId: 'm1', state: 'active', endsAt: null, filesUntil: null, canReopen: false, trial: false }, trial: null },
    snapshot: { state: 'asleep', deviceId: 'd1', error: null, since: null, deleteTarget: target, ...(extra.plan ? { plan: extra.plan } : {}) },
    view: { kind: 'computer', planId: 'standard', trouble: extra.trouble ?? null, power: 'asleep' },
    usage: null,
  }
}

const find = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const click = (node: Element) => act(async () => { (node as HTMLElement).click() })
const inConfirm = (label: RegExp) => [...find('cloud-computer-delete-confirm')!.querySelectorAll('button')].find((button) => label.test(button.textContent!.trim()))!

async function page(input: CloudComputerData) {
  const harness = createReactHarness()
  await harness.render(createElement(ManagePage, { data: input, onBack: () => {}, onRenew: () => {} }))
  return harness
}

describe('deleting the cloud computer from its page', () => {
  beforeEach(() => remove.mockClear())

  it('asks first, and deletes the confirmed machine only on confirmation', async () => {
    const harness = await page(data({ plan: 'standard' }))
    try {
      await click(find('cloud-computer-delete')!)
      expect(remove).not.toHaveBeenCalled()
      await click(inConfirm(/^(Cancel|取消)$/))
      expect(find('cloud-computer-delete-confirm')).toBeNull()
      expect(remove).not.toHaveBeenCalled()
      await click(find('cloud-computer-delete')!)
      await click(inConfirm(/^(Delete|删除)$/))
      expect(remove).toHaveBeenCalledExactlyOnceWith(target)
    } finally { harness.cleanup() }
  })

  it.each([['a lost one', data({ plan: 'standard', trouble: 'lost' })], ['one not bought by the machine', data({})]])('offers no deletion for %s', async (_name, input) => {
    const harness = await page(input)
    try {
      expect(find('cloud-computer-delete')).toBeNull()
    } finally { harness.cleanup() }
  })
})
