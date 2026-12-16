import { useSyncExternalStore } from 'react'
import {
  hasCapability, startInstallationCapabilities, subscribeInstallationCapabilities, type InstallationCapability,
} from '@gugu/core/cloud/optionalServices'
import { rendererLogger } from './log'

let started = false

/** Every window reads the backend's capabilities once, on first use, retrying after a failure. */
function ensureCapabilitiesRead(): void {
  if (started) return
  started = true
  const log = rendererLogger('installation-capabilities')
  startInstallationCapabilities(error => log.error({ error: error instanceof Error ? error.message : String(error) },
    'capabilities() unreadable; optional services stay hidden, retrying'))
}

/** Whether this installation offers `name`; re-renders when the answer arrives. */
export function useCapability(name: InstallationCapability): boolean {
  ensureCapabilitiesRead()
  return useSyncExternalStore(subscribeInstallationCapabilities, () => hasCapability(name))
}
