// 云电脑两页画什么,由账单那一行和管家的 /state 一起定。
import { describe, expect, it } from 'vitest'
import type { CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import type { CloudComputerPeriod } from '@/lib/billing/myCloudComputer'
import { canRemoveDevice, withoutCloudComputer } from '@/lib/cloudComputerDevice'
import { cloudComputerView, wakeTrouble } from '@/components/cloudComputer/view'

const period = (state: CloudComputerPeriod['state'], extra: Partial<CloudComputerPeriod> = {}): CloudComputerPeriod => ({
  machineId: 'fixture', planId: 'standard', cpuCores: 2, memoryGb: 4, diskGb: 12, state, endsAt: null, filesUntil: null, canReopen: false, trial: false, ...extra,
})
const at = (state: CloudComputerSnapshot['state'], extra: Partial<CloudComputerSnapshot> = {}): CloudComputerSnapshot =>
  ({ state, deviceId: null, error: null, since: null, ...extra })

describe('cloudComputerView', () => {
  it('uses only the period returned by the server and never waits for a cash checkout', () => {
    expect(cloudComputerView(null, at('none')).kind).toBe('none')
    expect(cloudComputerView(period('not_delivered'), at('none')).kind).toBe('refunding')
    expect(cloudComputerView(period('active'), at('asleep')).kind).toBe('computer')
    expect(cloudComputerView(period('expired'), at('none')).kind).toBe('none')
    // 个人账号续一台到期而文件还在的:付款后、账到之前是在等,不是还停在到期页。
    expect(cloudComputerView(period('expired', { filesUntil: '2027-01-01T00:00:00Z' }), at('asleep'), 'standard').kind).toBe('paying')
    expect(cloudComputerView(period('active'), at('asleep'), 'standard').kind).toBe('computer')
  })

  it('follows a delivery, its failure and its refund', () => {
    expect(cloudComputerView(period('being_delivered'), at('provisioning'))).toMatchObject({ kind: 'delivering', failed: false })
    expect(cloudComputerView(period('being_delivered'), at('error'))).toMatchObject({ kind: 'delivering', failed: true })
    expect(cloudComputerView(period('being_delivered'), at('error', { reason: 'refund_due' })).kind).toBe('refunding')
  })

  it('says the most urgent trouble first', () => {
    const lost = at('error', { reason: 'computer_lost' })
    expect(cloudComputerView(period('expired'), lost)).toMatchObject({ trouble: 'lost' })
    expect(cloudComputerView(period('expired', { filesUntil: '2027-01-01T00:00:00Z' }), at('asleep'))).toMatchObject({ trouble: 'gone' })
    expect(cloudComputerView(period('active'), at('asleep', { reason: 'credits_exhausted' }))).toMatchObject({ trouble: 'out' })
    expect(cloudComputerView(period('active'), at('error'))).toMatchObject({ trouble: 'wakefail' })
    expect(cloudComputerView(period('active'), at('awake'))).toMatchObject({ trouble: null, power: 'awake' })
  })

  it('offers reopening a deleted one while paid time is left', () => {
    expect(cloudComputerView(period('active', { canReopen: true }), at('none')).kind).toBe('spare')
  })
})

describe('a purchased machine stays under cloud management', () => {
  it('lists it as a selectable machine but never as an ordinary removal target', () => {
    const bought = { device_id: 'paid', cloud_computer_bought: true as const }
    const other = { device_id: 'other', is_current_device: false }
    expect(withoutCloudComputer([bought, other], 'paid')).toEqual([bought, other])
    expect(withoutCloudComputer([{ device_id: 'assistant' }, other], 'assistant')).toEqual([other])
    expect(canRemoveDevice(bought)).toBe(false)
    expect(canRemoveDevice(other)).toBe(true)
    expect(canRemoveDevice({ is_current_device: true })).toBe(false)
  })

  it.each(['expired', 'computer_lost', 'refund_due', 'refund_pending', 'account_banned', 'account_unsupported'])(
    'does not turn a terminal %s response into a retry on a stale active bill', reason => {
      const trouble = wakeTrouble(reason)
      expect(trouble).toBeTruthy()
      expect(trouble).not.toBe('wakefail')
      expect(cloudComputerView(period('active'), at('error', { reason }))).toMatchObject({ kind: 'computer', trouble })
    },
  )
})
