// Whether the signed-in account can buy for itself. Every upgrade and top-up entry asks here (through
// billingLinksAvailable), so an account its organization pays for is offered none.
import { createAtom } from 'mobx'
import { readCanPurchase } from '@gugu/core/cloud/canPurchase'
import { dataClient } from '../supabase'
import { replica, useReplica, type Reading } from '../replica'
import { useCapability } from '../installationCapabilities'

/** Read once per account and kept across restarts, so a returning account's entries are right from the first frame. */
export const purchaseAccess = replica({
  name: 'purchaseAccess',
  scope: 'account',
  read: () => readCanPurchase(dataClient),
  persist: { maxBytes: 16, maxEntries: 1 },
  fresh: Infinity,
})

/**
 * Not answered yet offers nothing: an entry is drawn once, ❌ drawn and then taken away. A read that failed leaves
 * purchases as they were, and so does having no account to ask about.
 */
function offered(reading: Reading<boolean>): boolean {
  if (reading.state === 'value') return reading.value
  return reading.state === 'error' || purchaseAccess.key() === null
}

// MobX computations that asked observe the answer too.
let stopObserving: (() => void) | undefined
const atom = createAtom('purchase-access',
  () => { stopObserving = purchaseAccess.subscribe([], () => atom.reportChanged()) },
  () => { stopObserving?.(); stopObserving = undefined },
)

/** Ask the answer outside a component's own subscription; starts the read for an account not asked about yet. */
export function accountCanPurchase(): boolean {
  atom.reportObserved()
  const reading = purchaseAccess.peek()
  if (reading.state === 'unknown' || (reading.state === 'value' && reading.stale)) void purchaseAccess.prefetch()
  return offered(reading)
}

/** The service said this account cannot buy: what sentences that would send a person to buy are chosen by. */
export function accountCannotPurchase(): boolean {
  atom.reportObserved()
  const reading = purchaseAccess.peek()
  return reading.state === 'value' && !reading.value
}

/**
 * For a surface that draws a purchase entry: reads it, and draws again when the answer arrives. An installation without
 * billing has nothing to ask about.
 */
export function useAccountCanPurchase(): boolean {
  const billing = useCapability('billing')
  const reading = useReplica(purchaseAccess, billing ? [] : null)
  return !billing || offered(reading)
}
