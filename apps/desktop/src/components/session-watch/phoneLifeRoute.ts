import { sessionLifeViewChannel } from '@/session/shared/core/sessions/sessionEvents'
import { onMachineEvent as onLocalMachineEvent } from '@renderer/lib/ipc'
import type { LifeRoute } from '@renderer/features/sessions/stores/session-life-views'
import { machineRpc, onLinkChange, onMachineEvent } from './sessionpage-rpc'

/** The phone's route to a session's machine: the device RPC (this computer's runtime when `local`), its link epochs. */
export function phoneLifeRoute(deviceId: string, local: boolean, phoneHost: boolean): LifeRoute {
  return local
    ? { key: '', read: (sessionId) => machineRpc(deviceId, true).sessions.lifeView(sessionId), listen: (deliver) => onLocalMachineEvent(null, sessionLifeViewChannel, deliver) }
    : {
        key: deviceId,
        read: (sessionId) => machineRpc(deviceId, false, phoneHost).sessions.lifeView(sessionId),
        listen: (deliver) => onMachineEvent(deviceId, sessionLifeViewChannel, deliver),
        onLink: (change) => onLinkChange(deviceId, change),
      }
}
