import type { Device } from '@gugu/core/shared/types/chat'
import { isAgentHostDevice, isPhoneDevice } from '@gugu/core/cloud/devices'
import { orderMachineList } from '@gugu/core/shared/deviceMachines'

// 设备列表排序（面板 + create-agent selector 共用单一事实源）：本机 → 其余按名字；状态只标在行上，不挪位置。
export function sortDevices(devices: readonly Device[], locale: string): Device[] {
  return orderMachineList(devices, d => ({ local: d.is_current_device === true, label: d.label, id: d.device_id }), locale)
}

/**
 * Action-only phones live in `phones`; a phone with a ready native host is also a run target
 * and lives in `machines`. The two collections never duplicate a device.
 */
export function partitionPhones(devices: readonly Device[], thisPhoneId: string | null, ios: boolean, phoneAgents: boolean): { machines: Device[]; phones: Device[] } {
  const machines: Device[] = []
  const phones: Device[] = []
  for (const device of devices) {
    // On iOS a withdrawn host binding also clears any cached local phone flag.
    const local = device.device_id === thisPhoneId
    const ownsFlag = local || (ios && isPhoneDevice(device))
    const here = ownsFlag && device.is_current_device !== local ? { ...device, is_current_device: local } : device
    if (isAgentHostDevice(here) && (phoneAgents || !isPhoneDevice(here))) machines.push(here)
    else phones.push(here)
  }
  return { machines, phones }
}
