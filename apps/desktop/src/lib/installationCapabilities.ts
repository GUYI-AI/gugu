import { createAtom } from 'mobx'
import { useSyncExternalStore } from 'react'
import {
  acceptInstallationSnapshot, hasCapability, installationCapabilities, refreshInstallationCapabilities, startInstallationCapabilities,
  subscribeInstallationCapabilities, type InstallationCapability,
} from '@gugu/core/cloud/optionalServices'
import { desktopFirstFrame } from '../../shared/first-frame'
import { rendererLogger } from './log'

function takeHostCapabilities(): void {
  const answer = desktopFirstFrame()?.installation
  if (!answer) return
  try {
    acceptInstallationSnapshot(answer)
  } catch {
    rendererLogger('installation-capabilities').error({}, 'Could not read the host capability snapshot. The window will request its own answer.')
  }
}

let started = false

/** A window without a first-frame answer reads on first use, retrying after a failure. */
function ensureCapabilitiesRead(): void {
  if (started) return
  started = true
  // Billing subscribes while App is being imported, before the renderer entry point runs.
  takeHostCapabilities()
  const log = rendererLogger('installation-capabilities')
  startInstallationCapabilities(error => log.error({ error: error instanceof Error ? error.message : String(error) },
    'capabilities() unreadable; optional services stay hidden, retrying'))
}

/** For a surface whose offers can change while the App runs: asks the server again as it opens. */
export function refreshCapabilities(): void {
  ensureCapabilitiesRead()
  refreshInstallationCapabilities().catch(error => rendererLogger('installation-capabilities').error(
    { error: error instanceof Error ? error.message : String(error) }, 'capabilities() unreadable; the previous answer stands'))
}

/** Outside React: called on every change of the answer (the read starts if it has not). */
export function followInstallationCapabilities(listener: () => void): () => void {
  ensureCapabilitiesRead()
  return subscribeInstallationCapabilities(listener)
}

// Command providers and other MobX computations observe the same answer as React.
let stopObserving: (() => void) | undefined
const capabilitiesAtom = createAtom('installation-capabilities',
  () => { stopObserving = followInstallationCapabilities(() => capabilitiesAtom.reportChanged()) },
  () => { stopObserving?.(); stopObserving = undefined },
)

export function observedCapability(name: InstallationCapability): boolean {
  capabilitiesAtom.reportObserved()
  return hasCapability(name)
}

/** Whether this installation offers `name`; re-renders when the answer arrives. */
export function useCapability(name: InstallationCapability): boolean {
  ensureCapabilitiesRead()
  return useSyncExternalStore(subscribeInstallationCapabilities, () => hasCapability(name))
}

const NOTHING: ReadonlySet<string> = new Set()
/** Everything this installation offers, empty until it has answered; re-renders when the answer arrives. */
export function useCapabilitySet(): ReadonlySet<string> {
  ensureCapabilitiesRead()
  return useSyncExternalStore(subscribeInstallationCapabilities, () => installationCapabilities()?.capabilities ?? NOTHING)
}

/** Whether this installation offers `name`, or null while it has not answered yet; re-renders when the answer arrives. */
export function useCapabilityAnswer(name: InstallationCapability): boolean | null {
  ensureCapabilitiesRead()
  return useSyncExternalStore(subscribeInstallationCapabilities, () => installationCapabilities()?.capabilities.has(name) ?? null)
}
