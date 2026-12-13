import type { Channels } from '../connection/channels'
import type { listenAccount } from '../connection'
import type { Link } from '../connection/link'
import { readToldAgain } from '../replica'

/**
 * The events of the account's channel that the log does not keep stand again (@@@told-again): when the channel does. After
 * a break with no pushes coming about (the attempt ended, the channel refused): when that is known.
 */
export function followAccountEvents(at: {
  accountId: string
  listen: typeof listenAccount
  onAnswered: Channels['onAnswered']
  link: Pick<Link, 'onLook' | 'writing'>
}): () => void {
  let owed = false
  const standsAgain = (): void => {
    owed = false
    readToldAgain('events').catch(() => undefined) // each reading says its own failure
  }
  const stops = [
    at.link.onLook(() => { owed = true }),
    at.listen(at.accountId, 'im_revision_advanced', () => undefined, (again) => {
      if (!again) return
      owed = true
      if (!at.link.writing()) standsAgain()
    }),
    at.onAnswered(() => { if (owed) standsAgain() }),
  ]
  return () => { for (const stop of stops) stop() }
}
