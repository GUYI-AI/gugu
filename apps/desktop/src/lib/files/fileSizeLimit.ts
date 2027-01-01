import { useContext } from 'react'
import { onPlanChange } from '../billing/useSpendingPower'
import { replica, useReplica } from '../replica'
import { SurfaceShownContext } from '../retainedSurface'
import { resourceUsage } from '../usage/resources'

/** The largest single file this account may send, as the server says it (`null`: no limit). Every composer asks, so it is
 *  kept for the account and read again when the plan changes, ❌ polled as a meter on screen is. */
const fileSizeLimit = replica({
  name: 'fileSizeLimit',
  scope: 'account',
  read: async () => (await resourceUsage.reread(null, 'all', false, ['file_bytes'])).items.find(row => row.key === 'file_bytes')?.limit ?? null,
  fresh: Infinity,
  watch: { start: () => onPlanChange(() => { void fileSizeLimit.refresh() }) },
})

/** `undefined` while unread or unlimited: the server still decides every send. */
export function useFileSizeLimit(): number | undefined {
  const shown = useContext(SurfaceShownContext)
  const read = useReplica(fileSizeLimit, shown ? [] : null)
  return read.state === 'value' && !read.error ? read.value ?? undefined : undefined
}
