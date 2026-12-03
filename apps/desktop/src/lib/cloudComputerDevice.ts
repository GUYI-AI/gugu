import type { Device } from '@gugu/core/shared/types/chat'

export type CloudComputerRow = Pick<Device, 'device_id' | 'cloud_computer'> & { capabilities?: Pick<Device['capabilities'], 'assistant_home' | 'host_kind'> | null }

/**
 * The account's cloud computer (owner 10-15: a host, not a machine people pick). Device lists, machine pickers and
 * "where it runs" leave it out. Recognised by any of: the capability the host reports with its heartbeat
 * (`capabilities.assistant_home`, a wire name kept from when it hosted the personal assistant), the cloud service's
 * deviceId, or the `cloud_computer` presence on its row. Waking it and reading what is on it still read the full list.
 */
export function isCloudComputer(device: CloudComputerRow, cloudDeviceId: string | null): boolean {
  return device.capabilities?.assistant_home === true || !!device.cloud_computer || (cloudDeviceId !== null && device.device_id === cloudDeviceId)
}

export function withoutCloudComputer<T extends CloudComputerRow>(devices: readonly T[], cloudDeviceId: string | null): T[] {
  return devices.filter((device) => !isCloudComputer(device, cloudDeviceId))
}
