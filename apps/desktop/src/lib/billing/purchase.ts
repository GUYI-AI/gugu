// Whether the signed-in account can buy for itself. Every upgrade and top-up entry asks purchaseFact (through
// billingLinksAvailable), so an account its organization pays for is offered none. Loaded once by each entry point.
import { createAtom } from 'mobx'
import { readCanPurchase } from '@gugu/core/cloud/canPurchase'
import { dataClient } from '../supabase'
import { onAccountChange, replica } from '../replica'
import { followInstallationCapabilities, observedCapability } from '../installationCapabilities'
import { getRendererSession, observeRendererSession } from '../sessionPublication'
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

// @@@held-answer - the read is held here while an account is signed in, and asking only looks. A look that began a read
// would hear that read fail as a change and begin it again: without end, where a kept answer stays stale and the request
// is refused at once, as after a sign-in ended. The window froze on it.
let heldFor: string | null = null
let release = () => {}
function hold(): void {
  const account = observedCapability('billing') ? getRendererSession()?.user.id ?? null : null
  if (account === heldFor) return
  release()
  heldFor = account
  release = account ? purchaseAccess.hold() : () => {}
}
observeRendererSession(hold)
followInstallationCapabilities(hold)
hold()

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
