import { describe, expect, it } from 'vitest'
import { createCloudComputerClient } from '../../../packages/core/src/cloud/cloudComputer'
import { cloudWakeStep } from '../../../apps/desktop/src/components/cloudComputer/view'

const snapshotOf = (body: object) => createCloudComputerClient({
  baseUrl: 'https://example.invalid/control', accessToken: async () => 'fixture',
  fetch: async () => Response.json({ deviceId: 'device', ...body }),
}).state()

describe('cloud computer wake step', () => {
  it('follows what the manager says', async () => {
    expect(cloudWakeStep(await snapshotOf({ state: 'asleep' }))).toBe('machine')
    expect(cloudWakeStep(await snapshotOf({ state: 'waking' }))).toBe('machine')
    expect(cloudWakeStep(await snapshotOf({ state: 'waking', wakeStep: 'service' }))).toBe('service')
    expect(cloudWakeStep(await snapshotOf({ state: 'awake' }))).toBe('connect')
  })
})
