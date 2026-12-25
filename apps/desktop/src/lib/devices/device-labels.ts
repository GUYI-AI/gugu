// #6264 设备名字与机器上限的读数(从 chat.ts 拆出,chat.ts 有体量门禁)。
import { isIpLikeLabel } from '@gugu/core/shared/ipLikeLabel'
import {
  recentMachineLimitRefusal as recentCoreMachineLimitRefusal,
  type MachineLimitRefusalRpcClient,
} from '@gugu/core/cloud/devices'
import type { Device } from '@gugu/core/shared/types/chat'
import { getCurrentAuthUserId, identityDb } from '../supabase'
import { checkMachineLimitRefusal, type MachineLimitCheckRpcClient, type MachineLimitRequest } from '@gugu/core/cloud/machineLimit'
import { LocalDeviceUnidentifiedError } from '../localDeviceIdentity'

/**
 * The account's device rows with this computer's own row marked (online state from the local process, name per
 * resolveSelfDeviceLabel). @@@local-device-truth (#777) on the list: where a local device runs here, "I don't know which
 * row is mine" is not "none of these is mine" — unmarked, this computer's own row reads as another, offline computer
 * (Beta 1040 filed its local projects under that "computer" and dropped them all once it was recognized).
 */
export function markLocalDevice(self: Device | null, cloud: Device[], hasLocalDevice: boolean): Device[] {
  if (!self) {
    if (hasLocalDevice) throw new LocalDeviceUnidentifiedError()
    return cloud
  }
  const others = cloud.filter((device) => device.device_id !== self.device_id)
  // 名字以云端行为准(见 resolveSelfDeviceLabel);在线性仍信本机 self。
  const cloudSelf = cloud.find((device) => device.device_id === self.device_id)
  // Before this computer's dependency manager has looked, its snapshot lists no agents: the ones its cloud row lists stand (gugu-dev#2902).
  const runtimes = (self.capabilities as Partial<Device['capabilities']>).runtimes ?? cloudSelf?.capabilities.runtimes ?? []
  const selfMerged = {
    ...self, capabilities: { ...self.capabilities, runtimes }, label: resolveSelfDeviceLabel(self, cloudSelf?.label),
    machine_id: cloudSelf?.machine_id ?? null, is_current_device: true,
  }
  return [selfMerged, ...others.map((device) => ({ ...device, is_current_device: false }))]
}

/**
 * 本机那一行显示什么名字。@@@1749 self 快照的 label 是本机 hostname 硬编码(electron main),会盖掉用户改的名字,
 * 所以以云端行的 label 为准(rename_device 落库 + 触发器防心跳覆写)。例外:云端那一行的名字是从前拿主机名截的 IP(`192`),
 * 而本机现在叫得出名字 —— 显示本机的;改云端那一行归写设备行的进程(electron/device-label-correction.ts)。
 */
function resolveSelfDeviceLabel(self: { device_id: string; label: string }, cloudLabel: string | undefined): string {
  const ipLikeName = cloudLabel !== undefined && isIpLikeLabel(cloudLabel) && !isIpLikeLabel(self.label) && self.label.trim() !== ''
  return ipLikeName ? self.label : cloudLabel ?? self.label
}

/** 远程隧道那一段:since 之后有没有哪台 server 因为机器上限没登上。 */
export async function recentMachineLimitRefusal(sinceIso: string) {
  return await recentCoreMachineLimitRefusal(identityDb as unknown as MachineLimitRefusalRpcClient, sinceIso)
}

/** Fresh quota facts for the same attempted machine, after another endpoint changes. */
export async function currentMachineLimitRefusal(request: MachineLimitRequest) {
  return checkMachineLimitRefusal(identityDb as unknown as MachineLimitCheckRpcClient, await getCurrentAuthUserId(), request)
}
