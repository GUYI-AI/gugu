import { useSyncExternalStore } from 'react'
import { rendererLogger } from '@/lib/log'
import { getIOSOwnerPublicationSnapshot, subscribeIOSOwnerPublication } from '../ios-runtime/startIOSOwnerPublication'
import { iosAgentClient } from './iosAgentClient'
import { IOSHostRuntimeStore } from './iosHostRuntimeStore'
import { installIOSLocalHostRoute } from './iosLocalHostRoute'

// A mounts the existing owner publication first. This never starts auth/refresh.
// One App-root store retains configuration custody across subscription remounts.
export const iosHostRuntime = new IOSHostRuntimeStore({
  getSnapshot: getIOSOwnerPublicationSnapshot,
  subscribe: subscribeIOSOwnerPublication,
}, iosAgentClient, undefined,
  error => rendererLogger('mobile/ios-host').error({ code: error.code, error: error.message }, 'phone Agent host failed'))
installIOSLocalHostRoute({ getSnapshot: getIOSOwnerPublicationSnapshot }, iosAgentClient)

export function useIOSHostRuntimeSnapshot(runtime: IOSHostRuntimeStore = iosHostRuntime) {
  return useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot)
}
