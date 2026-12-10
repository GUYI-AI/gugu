import { describe, expect, it } from 'vitest'
import { connectionStateOf } from '@/components/connection/connectionState'
import { machineUnavailableReason } from '@renderer/features/remote-hosts/connection-status'

describe('machine availability facts', () => {
  const translate = (key: string) => key

  it('does not call an online device offline after a failed wake', () => {
    expect(connectionStateOf({ deviceOnline: true, cloudWakeFailed: true })).not.toBe('device_offline')
  })

  it('does not call a device offline without a directory reading', () => {
    expect(connectionStateOf({})).not.toBe('device_offline')
    expect(machineUnavailableReason(null, 'd22', translate)).toBe('remoteHost.status.unreachable')
  })

  it('keeps an online host with a failed request distinct from an offline host', () => {
    expect(machineUnavailableReason('reconnecting', 'd22', translate)).toBe('remoteHost.status.unreachable')
  })

  it('keeps verified offline and specific cloud failure distinct', () => {
    expect(connectionStateOf({ deviceOnline: false })).toBe('device_offline')
    expect(machineUnavailableReason('offline', 'd22', translate)).toBe('session.remoteDeviceOffline')
    expect(machineUnavailableReason('wake-failed', 'd22', translate, 'Could not wake the cloud computer')).toBe('Could not wake the cloud computer')
  })
})
