import { useEffect } from 'react'
import { platform } from '@/platform'
import { getRendererSession } from '@/lib/sessionPublication'
import { machineSessionListClient } from '@/session/renderer/features/remote-hosts/machine-session-list'
import { removeDeviceSessions, syncDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'

/** The remote-hosts store owns remote computers; the signed-in shell owns its local host's row (the "needs you" list reads it too). */
export function useLocalSessionDirectory(accountId: string, deviceId: string | undefined): void {
  useEffect(() => {
    if (!platform.capabilities.sessionHost || !deviceId) return
    let active = true
    const release = syncDeviceSessions(deviceId, machineSessionListClient, {
      route: 'local',
      owns: () => active && getRendererSession()?.user.id === accountId,
    })
    return () => { active = false; release(); removeDeviceSessions(deviceId) }
  }, [accountId, deviceId])
}
