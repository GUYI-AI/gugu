import type { Device } from '@gugu/core/shared/types/chat'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'

/**
 * 机器列表里的一行。`localProjectId` = 这条会话在那台上的本地项目(已有会话时;新建 = null)。
 * `available` = 点得动:此刻接活(在线,或可叫醒的云电脑;与桌面 machineAcceptsWork 同一条)。`path` = 那台上的文件夹(行上写出来)。
 */
export type CreateMachine = { device: Device; localProjectId: string | null; path: string | null; available: boolean }

/** 全部机器,电脑在前;手机任务宿主排在最后(它只跑自己的任务工作区)。 */
export function createMachines(machines: readonly Device[]): CreateMachine[] {
  const computers = machines.filter((device) => !isPhoneDevice(device))
  return [...computers, ...machines.filter(isPhoneDevice)].map((device) => ({ device, localProjectId: null, path: null, available: deviceAcceptsWork(device) }))
}
