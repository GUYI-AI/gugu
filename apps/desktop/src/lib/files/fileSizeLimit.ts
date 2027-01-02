import { useContext, useEffect } from 'react'
import { onPlanChange } from '../billing/useSpendingPower'
import { onAccountChange, replica, useReplica } from '../replica'
import { SurfaceShownContext } from '../retainedSurface'
import { resourceUsage } from '../usage/resources'

/** The largest single file this account may send, as the server says it (`null`: no limit). Every composer asks, so it is
 *  read once for the account and again when the plan changes, ❌ polled as a meter on screen is. */
const fileSizeLimit = replica({
  name: 'fileSizeLimit',
  scope: 'account',
  read: async () => (await resourceUsage.reread(null, 'all', false, ['file_bytes'])).items.find(row => row.key === 'file_bytes')?.limit ?? null,
  fresh: Infinity,
})

// The plan is followed once per account, from its first composer on, ❌ for as long as a composer is on screen: a
// conversation switch replaces the composer, and following anew reads the limit and the credits again.
let stopFollowing: (() => void) | undefined
onAccountChange(() => { stopFollowing?.(); stopFollowing = undefined })

/** `undefined` while unread or unlimited: the server still decides every send. */
export function useFileSizeLimit(): number | undefined {
  const shown = useContext(SurfaceShownContext)
  useEffect(() => { if (shown) stopFollowing ??= onPlanChange(() => { void fileSizeLimit.refresh() }) }, [shown])
  const read = useReplica(fileSizeLimit, shown ? [] : null)
  return read.state === 'value' && !read.error ? read.value ?? undefined : undefined
}
