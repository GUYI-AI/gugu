import { useSyncExternalStore } from 'react'
import { link } from '../lib/connection/link'

/** Not offline as the connection tells it: only a link that is down is (not known is not). A local offline signal is not
 * evidence that the remote machine is offline. */
export function useNetworkOnline(): boolean {
  return useSyncExternalStore(link.onChange, () => link.state() !== 'down', () => true)
}
