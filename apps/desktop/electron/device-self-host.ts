import { hostname, platform } from 'os'
import { app } from 'electron'
import { detectDeviceCapabilities, type DeviceCapabilities, type DeviceCapabilityDetection } from '@gugu/core'
import { machineDisplayName } from '@gugu/core/device/machineDisplayName'
import { deviceAgentCommands } from './device-agent-commands'

export function createDeviceSelfHost(options: {
  runtimeReady: () => boolean
  localDeviceId: () => Promise<string | null>
}) {
  let detection: DeviceCapabilityDetection | null = null
  /** What this computer can run, as found so far. The first call starts the one lookup of this process. */
  function localCapabilitiesOnce(): DeviceCapabilities {
    return (detection ??= detectDeviceCapabilities({ agents: deviceAgentCommands() })).found()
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
      capabilities: { ...localCapabilitiesOnce(), app_version: app.getVersion() },
    }
  }

  return { localCapabilitiesOnce, getLocalDeviceSelfSnapshot }
}
