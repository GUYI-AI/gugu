import type { Device } from '@gugu/core/shared/types/chat'

/** The machine an agent runs on, as Settings › Models addresses it (null = this computer), and its shown name there. */
export function agentMachine(deviceId: string, devices: readonly Device[]): { machine: string | null; name: string | null } {
  const device = devices.find(d => d.device_id === deviceId)
  if (device?.is_current_device) return { machine: null, name: null }
  return { machine: deviceId, name: device ? device.label || device.hostname : null }
}
