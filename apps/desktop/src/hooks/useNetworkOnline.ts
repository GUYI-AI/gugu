import { useSyncExternalStore } from 'react'
import { link } from '../lib/connection/link'
import { tellEach } from '../lib/connection/tellEach'

/** @@@shown-down - a link that is down is shown so once it has been down SHOWN_MS on end: a break of two or three seconds
 * does not flash. Back, it is shown at once. */
const SHOWN_MS = 2_000
const changed = new Set<() => void>()
let shown = false
let timer: ReturnType<typeof setTimeout> | undefined
function show(down: boolean): void {
  if (shown === down) return
  shown = down
  tellEach(changed, listener => listener())
}
function follow(): void {
  clearTimeout(timer)
  if (link.state() !== 'down') show(false)
  else if (!shown) timer = setTimeout(() => show(true), SHOWN_MS)
}
link.onChange(follow)
follow()
const subscribe = (listener: () => void): (() => void) => { changed.add(listener); return () => { changed.delete(listener) } }

/** Not offline as the connection tells it: only a link that is down is (not known is not), and only after `@@@shown-down`.
 * A local offline signal is not evidence that the remote machine is offline. */
export function useNetworkOnline(): boolean {
  return useSyncExternalStore(subscribe, () => !shown, () => true)
}
