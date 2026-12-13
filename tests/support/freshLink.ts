import { requests } from '../../apps/desktop/src/lib/connection/clock'
import { link } from '../../apps/desktop/src/lib/connection/link'

/** The link and its retry clock belong to the module: each case starts with it up, no socket and nothing waiting to be tried again. */
export function freshLink(): void {
  requests.clear()
  link.socketEnded(false, link.proofs())
  link.os(true)
}
