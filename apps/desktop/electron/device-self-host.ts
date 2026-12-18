import { hostname, platform } from 'os'
import { app } from 'electron'
import { detectDeviceCapabilities, type DeviceCapabilities } from '@gugu/core'
import { machineDisplayName } from '@gugu/core/device/machineDisplayName'
import { deviceAgentCommands } from './device-agent-commands'

export function createDeviceSelfHost(options: {
  runtimeReady: () => boolean
  localDeviceId: () => Promise<string | null>
}) {
  // @@@cached-capabilities Probes fork subprocesses. Cache success only: pinning a transient error would keep
  // every later heartbeat from writing capabilities until the process restarted.
  let cachedLocalCapabilities: Promise<DeviceCapabilities> | null = null
  function localCapabilitiesOnce(): Promise<DeviceCapabilities> {
    return (cachedLocalCapabilities ??= detectDeviceCapabilities({ agents: deviceAgentCommands() }).catch((error: unknown) => {
      cachedLocalCapabilities = null
      throw error
    }))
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
      capabilities: { ...(await localCapabilitiesOnce()), app_version: app.getVersion() },
    }
  }

  return { localCapabilitiesOnce, getLocalDeviceSelfSnapshot }
}
