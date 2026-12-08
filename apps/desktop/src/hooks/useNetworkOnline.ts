import { useSyncExternalStore } from 'react'
import { linkUp, onLink } from '../lib/connection/connectionOwner'

/** The connection owner's link fact. A local offline signal is not evidence that the remote machine is offline. */
export function useNetworkOnline(): boolean {
  return useSyncExternalStore(onLink, linkUp, () => true)
}
