import { hostname, platform } from 'os'
import { app } from 'electron'
import { detectDeviceCapabilities, type DeviceCapabilities } from '@gugu/core'
import { machineDisplayName } from '@gugu/core/device/machineDisplayName'

interface LocalDeviceSelfSnapshot {
  device_id: string
  label: string
  hostname: string
  platform: string
  status: 'online'
  last_seen_at: string
  capabilities: DeviceCapabilities
}

export function createDeviceSelfHost(options: {
  runtimeReady: () => boolean
  localDeviceId: () => Promise<string | null>
}) {
  // @@@cached-capabilities - Probing terminal/runtime availability forks several subprocesses
  let cachedLocalCapabilities: Promise<DeviceCapabilities> | null = null
  function localCapabilitiesOnce(): Promise<DeviceCapabilities> {
    // 只记成功的那次:探测超时 / 失败时下一次重探,❌ 把一次失败钉成这个进程的永久结论(心跳会从此写不进去)。
    return (cachedLocalCapabilities ??= detectDeviceCapabilities().catch((error: unknown) => {
      cachedLocalCapabilities = null
      throw error
    }))
  }

  async function getLocalDeviceSelfSnapshot(): Promise<LocalDeviceSelfSnapshot | null> {
    if (!options.runtimeReady()) return null
    const deviceId = await options.localDeviceId()
    if (!deviceId) return null
    return {
      device_id: deviceId,
      label: machineDisplayName(),
      hostname: hostname(),
      platform: platform(),
      status: 'online',
      last_seen_at: new Date().toISOString(),
      // @@@fleet-version (#663) - self 快照会在 listDevices 里整行盖掉云端行（label 除外），不带
      // app_version 的话本机行永远显示「版本未知」——本机版本恰恰是最确定的，直接取运行时真值。
      capabilities: { ...(await localCapabilitiesOnce()), app_version: app.getVersion() },
    }
  }

  return { localCapabilitiesOnce, getLocalDeviceSelfSnapshot }
}
