import type { Device } from '@gugu/core/shared/types/chat'

export type CloudComputerRow = Pick<Device, 'device_id' | 'cloud_computer' | 'cloud_computer_bought'> & { capabilities?: Pick<Device['capabilities'], 'assistant_home' | 'host_kind'> | null }

/**
 * The account's cloud computer (owner 10-15: a host, not a machine people pick). Device lists, machine pickers and
 * "where it runs" leave it out. Recognised by any of: the cloud service's deviceId, the `cloud_computer` presence on its
 * row, or `capabilities.assistant_home`, which only servers not updated since it hosted the personal assistant report.
 * Waking it and reading what is on it still read the full list. A computer the account bought is none of this: it is a
 * machine like the others.
 */
export function isCloudComputer(device: CloudComputerRow, cloudDeviceId: string | null): boolean {
  if (device.cloud_computer_bought) return false
  return device.capabilities?.assistant_home === true || !!device.cloud_computer || (cloudDeviceId !== null && device.device_id === cloudDeviceId)
}

export function withoutCloudComputer<T extends CloudComputerRow>(devices: readonly T[], cloudDeviceId: string | null): T[] {
  return devices.filter((device) => !isCloudComputer(device, cloudDeviceId))
}

/** The name the cloud controller gives a computer it delivers, whatever language its owner reads. */
const DELIVERED_NAME = '云电脑'

/** A bought computer still under that name is shown under the interface language's word for it; a renamed one keeps its own. */
export function withBoughtComputerName(devices: Device[], name: string): Device[] {
  const unnamed = (device: Device) => !!device.cloud_computer_bought && device.label === DELIVERED_NAME && name !== DELIVERED_NAME
  return devices.some(unnamed) ? devices.map((device) => (unnamed(device) ? { ...device, label: name } : device)) : devices
}

/** Removing a device also removes its agents. Purchased machines belong to the cloud controller. */
export function canRemoveDevice(device: Pick<Device, 'cloud_computer_bought' | 'is_current_device'>): boolean {
  return !device.is_current_device && !device.cloud_computer_bought
}
