import { hostname, platform } from 'os'
import { app } from 'electron'
import type { DeviceCapabilities } from '@gugu/core'
import { machineDisplayName } from '@gugu/core/device/machineDisplayName'

type DeviceAgentsBridge = Pick<typeof import('./sessionpage/emdash-main-bridge'), 'installedOfferedAgents'>

export function createDeviceSelfHost(options: {
  runtimeReady: () => boolean
  localDeviceId: () => Promise<string | null>
  loadEmdashBridge: () => DeviceAgentsBridge | null
}) {
  /** What this computer can run, as the dependency manager has found it by now; no agents listed until it has. */
  function localCapabilities(): DeviceCapabilities {
    const runtimes = options.loadEmdashBridge()?.installedOfferedAgents() ?? null
    return runtimes ? { runtimes } : {}
  }

  async function getLocalDeviceSelfSnapshot() {
    if (!options.runtimeReady()) return null
    const deviceId = await options.localDeviceId()
    if (!deviceId) return null
    return {
      device_id: deviceId,
      label: machineDisplayName(),
      hostname: hostname(),
      platform: platform(),
      status: 'online' as const,
      last_seen_at: new Date().toISOString(),
      // The self snapshot replaces the cloud row, so report the running version (#663).
      capabilities: { ...localCapabilities(), app_version: app.getVersion() },
    }
  }

  return { localCapabilities, getLocalDeviceSelfSnapshot }
}
