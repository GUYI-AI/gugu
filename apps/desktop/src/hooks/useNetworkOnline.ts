import { useSyncExternalStore } from 'react'
import { currentLink, onLink } from '../lib/connection/connectionOwner'

/** Not offline per the connection owner: only a down link is (unknown is not). A local offline signal is not evidence
 * that the remote machine is offline. */
export function useNetworkOnline(): boolean {
  return useSyncExternalStore(onLink, () => currentLink() !== 'down', () => true)
}
