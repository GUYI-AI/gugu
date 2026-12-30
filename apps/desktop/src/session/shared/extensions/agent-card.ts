import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { machineKeyOf } from '@gugu/core/shared/deviceMachines'
import type { Device } from '@gugu/core/shared/types/chat'
import { encodeTypedId } from '@gugu/core/shared/typedId.mjs'
import type { ExtensionAgentCard, ExtensionDeviceCard } from './bridge-protocol'

/** An agent's identity row, as much as its card reads. */
export interface AgentCardIdentity {
  id: string
  display_name: string | null
  type: string | null
  owner_user_id: string | null
  device_id: string | null
  removed_at?: string | null
}

/**
 * `<gugu-agent-picker>`'s button for one agent, on both hosts; null: not an agent of this person's, or removed.
 * `devices` are the account's device rows, this computer's marked `is_current_device` (a phone has none so marked).
 */
export function agentCardOf(identity: AgentCardIdentity | null | undefined, ownerId: string, devices: readonly Device[], face: string | null): ExtensionAgentCard | null {
  if (!identity || identity.type !== 'agent' || identity.owner_user_id !== ownerId || identity.removed_at) return null
  const device = devices.find((row) => row.device_id === identity.device_id)
  // One computer may hold several device rows (release and beta builds): this one, and online, if any of them is.
  const rows = device ? devices.filter((row) => machineKeyOf(row) === machineKeyOf(device)) : []
  // The assistant's own cloud computer is never named (contacts say the same, resolveAgentLocation).
  const cloud = !!identity.device_id?.startsWith('cloud:') || !!device?.cloud_computer || device?.capabilities?.assistant_home === true
  return {
    agentId: `user:${identity.id}`,
    name: identity.display_name ?? '',
    face,
    computer: cloud || !device ? null : device.label.trim() || null,
    thisComputer: rows.some((row) => row.is_current_device === true),
    // A computer not known (no device on the profile, the list not read yet) is not called off, as the sheet does not.
    online: cloud || !device || rows.some((row) => deviceAcceptsWork(row)),
  }
}

/**
 * `<gugu-device-picker own>`'s button for one computer; no id: this one. null: not among the account's computers.
 * `devices` are the account's device rows, this computer's marked `is_current_device`.
 */
export function deviceCardOf(devices: readonly Device[], deviceId: string | undefined): ExtensionDeviceCard | null {
  const device = devices.find((row) => (deviceId ? row.device_id === deviceId : row.is_current_device === true))
  if (!device) return null
  const rows = devices.filter((row) => machineKeyOf(row) === machineKeyOf(device))
  return {
    id: encodeTypedId('device', device.device_id),
    name: device.label.trim(),
    online: rows.some((row) => deviceAcceptsWork(row)),
    thisComputer: rows.some((row) => row.is_current_device === true),
  }
}
