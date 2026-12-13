import type { Device } from '@gugu/core/shared/types/chat'
import type { DeviceServerUpdate } from '@gugu/core/shared/types/deviceHost'
import { serverSupportsConfirmedRestart } from '@gugu/core/cloud/serverMachineHealth'

/** Shared by the device action and the prompt for the same reported update. */
export function canRestartServerUpdate(update: DeviceServerUpdate | null | undefined, capabilities: Device['capabilities']): boolean {
  if (serverSupportsConfirmedRestart(capabilities)) {
    return update?.state === 'ready' || (update?.state === 'failed' && update.reason === 'boot-failed')
  }
  return update?.scope === 'account' || update?.scope === undefined
}
