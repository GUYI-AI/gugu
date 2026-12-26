// 云电脑两页画什么,由账单那一行和管家的 /state 一起定。
import { describe, expect, it } from 'vitest'
import type { CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import type { CloudComputerPeriod } from '@/lib/billing/myCloudComputer'
import { cloudComputerView } from '@/components/cloudComputer/view'

const period = (state: CloudComputerPeriod['state'], extra: Partial<CloudComputerPeriod> = {}): CloudComputerPeriod => ({
  planId: 'standard', cpuCores: 2, memoryGb: 4, diskGb: 12, state, endsAt: null, filesUntil: null, canReopen: false, ...extra,
})
const at = (state: CloudComputerSnapshot['state'], extra: Partial<CloudComputerSnapshot> = {}): CloudComputerSnapshot =>
  ({ state, deviceId: null, error: null, since: null, ...extra })

describe('cloudComputerView', () => {
  it('waits for the payment only while nothing is owned', () => {
    expect(cloudComputerView(null, at('none'), 'power')).toEqual({ kind: 'paying', planId: 'power' })
    expect(cloudComputerView(period('not_delivered'), at('none'), 'power').kind).toBe('paying')
    expect(cloudComputerView(period('active'), at('asleep'), 'power').kind).toBe('computer')
    // Expired with nothing left behind counts as none, so buying again waits like the first time.
    expect(cloudComputerView(period('expired'), at('none'), 'power').kind).toBe('paying')
    expect(cloudComputerView(period('expired'), at('none'), null).kind).toBe('none')
  })

  it('follows a delivery, its failure and its refund', () => {
    expect(cloudComputerView(period('being_delivered'), at('provisioning'), null)).toMatchObject({ kind: 'delivering', failed: false })
    expect(cloudComputerView(period('being_delivered'), at('error'), null)).toMatchObject({ kind: 'delivering', failed: true })
    expect(cloudComputerView(period('being_delivered'), at('error', { reason: 'refund_due' }), null).kind).toBe('refunding')
  })

  it('says the most urgent trouble first', () => {
    const lost = at('error', { reason: 'computer_lost' })
    expect(cloudComputerView(period('expired'), lost, null)).toMatchObject({ trouble: 'lost' })
    expect(cloudComputerView(period('expired', { filesUntil: '2027-01-01T00:00:00Z' }), at('asleep'), null)).toMatchObject({ trouble: 'gone' })
    expect(cloudComputerView(period('active'), at('asleep', { reason: 'credits_exhausted' }), null)).toMatchObject({ trouble: 'out' })
    expect(cloudComputerView(period('active'), at('error'), null)).toMatchObject({ trouble: 'wakefail' })
    expect(cloudComputerView(period('active'), at('awake'), null)).toMatchObject({ trouble: null, power: 'awake' })
  })

  it('offers reopening a deleted one while paid time is left', () => {
    expect(cloudComputerView(period('active', { canReopen: true }), at('none'), null).kind).toBe('spare')
  })
})
