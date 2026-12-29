import { useEffect, useMemo } from 'react'
import { lifeReadable, readLifeVia, watchLife } from '@renderer/features/sessions/stores/session-life-views'
import { useSelect } from '@/lib/selectStore'
import { messageForUser } from '@/lib/userFacingError'
import { phoneLifeRoute } from './phoneLifeRoute'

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
