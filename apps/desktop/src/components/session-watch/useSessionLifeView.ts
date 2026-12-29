import { useEffect, useMemo } from 'react'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { sessionLifeViewChannel } from '@/session/shared/core/sessions/sessionEvents'
import { onMachineEvent as onLocalMachineEvent } from '@renderer/lib/ipc'
import { lifeReadable, readLifeVia, watchLife, type LifeRoute } from '@renderer/features/sessions/stores/session-life-views'
import { useSelect } from '@/lib/selectStore'
import { messageForUser } from '@/lib/userFacingError'
import { machineRpc, onLinkChange, onMachineEvent } from './sessionpage-rpc'

/** The phone's route to a session's machine: the device RPC (this computer's runtime when `local`), its link epochs. */
function phoneLifeRoute(deviceId: string, local: boolean, phoneHost: boolean): LifeRoute {
  return local
    ? { key: '', read: (sessionId) => machineRpc(deviceId, true).sessions.lifeView(sessionId), listen: (deliver) => onLocalMachineEvent(null, sessionLifeViewChannel, deliver) }
    : {
        key: deviceId,
        read: (sessionId) => machineRpc(deviceId, false, phoneHost).sessions.lifeView(sessionId),
        listen: (deliver) => onMachineEvent(deviceId, sessionLifeViewChannel, deliver),
        onLink: (change) => onLinkChange(deviceId, change),
      }
}

/** A read of a session's life made by one of the page's own actions: it lands where the pushes do, so the page says it. */
export function readPhoneLife(deviceId: string, local: boolean, sessionId: string): Promise<LifeView> {
  return readLifeVia(phoneLifeRoute(deviceId, local, false), sessionId)
}

/**
 * Same host lifecycle as the desktop (session-life-views). Read on every opening: a start that failed before the page
 * opened pushes nothing more. A link that comes back is a new epoch and is read again.
 */
export function useSessionLifeView({ deviceId, local, phoneHost = false }: { deviceId: string; local: boolean; phoneHost?: boolean },
  sessionId: string, enabled: boolean) {
  const route = useMemo(() => phoneLifeRoute(deviceId, local, phoneHost), [deviceId, local, phoneHost])
  const readable = useMemo(() => lifeReadable(route, sessionId), [route, sessionId])
  const life = useSelect(readable, (value) => value)
  useEffect(() => {
    if (!enabled) return
    const stop = watchLife(route, sessionId)
    void readLifeVia(route, sessionId).catch(() => undefined)
    return stop
  }, [route, sessionId, enabled])
  const current = () => (enabled ? readable.get().view : null)
  return { view: enabled ? life.view : null, error: enabled && life.error ? messageForUser(new Error(life.error)) : null, current }
}
