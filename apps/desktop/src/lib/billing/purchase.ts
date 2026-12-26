// Whether the signed-in account can buy for itself. Every upgrade and top-up entry asks purchaseFact (through
// billingLinksAvailable), so an account its organization pays for is offered none. Loaded once by each entry point.
import { createAtom } from 'mobx'
import { readCanPurchase } from '@gugu/core/cloud/canPurchase'
import { dataClient } from '../supabase'
import { onAccountChange, replica } from '../replica'
import { followInstallationCapabilities, observedCapability } from '../installationCapabilities'
import { providePurchaseFact } from './purchaseFact'

/** Read once per account and kept across restarts, so a returning account's entries are right from the first frame. */
export const purchaseAccess = replica({
  name: 'purchaseAccess',
  scope: 'account',
  read: () => readCanPurchase(dataClient),
  persist: { maxBytes: 256, maxEntries: 1 },
  fresh: Infinity,
})

function changes(changed: () => void): () => void {
  const stops = [onAccountChange(changed), purchaseAccess.subscribe([], changed), followInstallationCapabilities(changed)]
  return () => stops.forEach(stop => stop())
}

// MobX computations that asked observe the answer too.
let stopObserving: (() => void) | undefined
const atom = createAtom('purchase-access',
  () => { stopObserving = changes(() => atom.reportChanged()) },
  () => { stopObserving?.(); stopObserving = undefined },
)

providePurchaseFact({
  subscribe: changes,
  offered() {
    atom.reportObserved()
    // An installation without billing has nothing to ask about.
    if (!observedCapability('billing')) return true
    const reading = purchaseAccess.peek()
    // Asked after this call returns: it is often a render, which must not set off the other readers' redraws.
    if (reading.state === 'unknown' || (reading.state === 'value' && reading.stale)) queueMicrotask(() => void purchaseAccess.prefetch())
    if (reading.state === 'value') return reading.value
    // Not answered yet offers nothing: an entry is drawn once, ❌ drawn and then taken away. A read that failed leaves
    // purchases as they were, and so does having no account to ask about.
    return reading.state === 'error' || purchaseAccess.key() === null
  },
  refused() {
    atom.reportObserved()
    const reading = purchaseAccess.peek()
    return reading.state === 'value' && !reading.value
  },
})
