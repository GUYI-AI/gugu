import { resolveGuguHome, type DeviceRuntimeHost } from '@gugu/core'
import type { createAccountAuth } from '../foundation/account'
import { createLogger } from '../lib/logger'
import { subscribeDesktopOwnerBroadcast } from '../owned-agent-changes'
import { supabase } from '../supabase'
import { createConnectionRuntime } from './connection-runtime'

export function createDesktopOwnerConnectionRuntime({
  emdash, getSessionpageAuth, getDeviceRuntimeHost, localDeviceId,
}: {
  emdash: Pick<typeof import('./emdash-main-bridge'), 'assistantPanelLocal'>
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  getDeviceRuntimeHost: () => Pick<DeviceRuntimeHost, 'instanceId'> | null
  localDeviceId: () => Promise<string | null>
}) {
  return createConnectionRuntime({
    getAuth: getSessionpageAuth,
    instanceId: () => getDeviceRuntimeHost()?.instanceId ?? null,
    deviceId: async () => { const id = await localDeviceId(); if (!id) throw new Error('CONNECTION_DEVICE_UNAVAILABLE'); return id },
    local: emdash.assistantPanelLocal,guguHome: resolveGuguHome(process.env),
    subscribeChanges: (ownerId,changed) => subscribeDesktopOwnerBroadcast({ supabase,
      warn: message => createLogger('owner-connections').warn({},message),
      topic: `gugu:user:${ownerId}:events`,event: 'connection_changed',label: `owner-connections:${ownerId}`,said: 'Owner connections',onChanged: changed }),
    failed: () => createLogger('owner-connections').warn({},'Owner connection publication will retry on the next change'),
  })
}
