import type { Device } from '@gugu/core/shared/types/chat'
import { isAgentHostDevice } from '@gugu/core/cloud/devices'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'

// #1749 设备列表排序（面板 + create-agent selector 共用单一事实源）：本机 → 其他在线 → 离线。
// 组内按 label 稳定排序，便于用户扫读。#7199 休眠中的云电脑排在在线那一组(休眠中 ≠ 离线)。
export function sortDevices(devices: readonly Device[]): Device[] {
  const rank = (d: Device): number => {
    if (d.is_current_device) return 0
    if (deviceAcceptsWork(d)) return 1
    return 2
  }
  return [...devices].sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    if (ra !== rb) return ra - rb
    return a.label.localeCompare(b.label)
  })
}

/**
 * #7199 助理 App「能力 · 设备」的顺序:本机 → 接活的 → 离线,组内按名字。它住的那台云端宿主不在这一页
 * (owner 10-15「云电脑对用户完全不可见」,调用方先滤掉)。只给这一页用 —— 「在哪跑」等机器选择照旧 sortDevices(本机在前)。
 */
export function sortAssistantDevices(devices: readonly Device[]): Device[] {
  const rank = (d: Device): number => {
    if (d.is_current_device) return 1
    if (deviceAcceptsWork(d)) return 2
    return 3
  }
  return [...devices].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label))
}

/**
 * Action-only phones live in `phones`; a phone with a ready native host is also a run target
 * and lives in `machines`. The two collections never duplicate a device.
 */
export function partitionPhones(devices: readonly Device[], thisPhoneId: string | null): { machines: Device[]; phones: Device[] } {
  const machines: Device[] = []
  const phones: Device[] = []
  for (const device of devices) {
    const here = thisPhoneId !== null && device.device_id === thisPhoneId ? { ...device, is_current_device: true } : device
    if (isAgentHostDevice(here)) machines.push(here)
    else phones.push(here)
  }
  return { machines, phones }
}
