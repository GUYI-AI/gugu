import type { Device } from '@gugu/core/shared/types/chat'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'

/**
 * 手机「+」新建页机器列表里的一行。`localProjectId` = 已有会话那台上它所在的工作区(技能按它读);新建 = null。`path` = 这次从哪个文件夹开工(在群里选了我挂在群上的一个文件夹;没选 = null,
 * 那台的任务工作区)。`available` = 此刻接活(在线,或可叫醒的云电脑;与桌面 machineAcceptsWork 同一条)。
 */
export type CreateMachine = { device: Device; localProjectId: string | null; path: string | null; available: boolean }

/** 全部机器,电脑在前;手机任务宿主排在最后(它只跑自己的任务工作区)。 */
export function createMachines(machines: readonly Device[]): CreateMachine[] {
  return [...machines.filter((device) => !isPhoneDevice(device)), ...machines.filter(isPhoneDevice)]
    .map((device) => ({ device, localProjectId: null, path: null, available: deviceAcceptsWork(device) }))
}

/**
 * 默认在哪台跑:第一台此刻接活的;都不接活时第一台(离线的在列表里点不动,但选着的那台掉线了照样选着、发送挡住、
 * 草稿留着,❌ 整个新建框消失)。
 */
export function defaultCreateMachine(rows: readonly CreateMachine[]): string | null {
  return (rows.find((row) => row.available) ?? rows[0])?.device.device_id ?? null
}
