import { useSyncExternalStore } from 'react'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { readIdentityDirectoryBridge } from '../lib/identityDirectoryBridge'
import { directoryDevices, subscribeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'

/** A Pi engine alone does not establish a phone host; only the account's known device does.
 *  Every agent avatar reads this, so it selects one boolean from the identity and device directories — a device
 *  heartbeat or another contact's rename does not re-render the badge (the contacts / devices contexts would). */
export function useKnownPhoneAgent(agentId: string | undefined): boolean {
  const bridge = readIdentityDirectoryBridge()
  // The agent's device is its profile cell (@@@profile-cell), held for my agents (the contacts read).
  const deviceId = useSyncExternalStore(bridge?.subscribe ?? noSubscribe, () => agentDeviceId(agentId), () => null)
  return useSyncExternalStore(subscribeDeviceSessions, () => isKnownPhone(deviceId), () => false)
}

/** The same answer read once, for an action rather than a rendered badge. */
export function isKnownPhoneAgent(agentId: string): boolean { return isKnownPhone(agentDeviceId(agentId)) }

function agentDeviceId(agentId: string | undefined): string | null {
  return readIdentityDirectoryBridge()?.getProfiles()?.[agentId ?? '']?.device_id ?? null
}
function isKnownPhone(deviceId: string | null): boolean {
  return !!deviceId && directoryDevices().some((device) => device.device_id === deviceId && isPhoneDevice(device))
}

const noSubscribe = () => () => undefined
