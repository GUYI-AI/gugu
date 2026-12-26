import type { ProductEvent } from '../../../shared/product-events'
import { replicaAccount } from '../replica'

/**
 * Reports for the account signed in now. What takes a while (an install, an agent, its first turn) asks for it as it
 * begins: once somebody else is signed in, main drops what it tells, ❌ counts it as theirs.
 */
export function productEventReporter(): (event: ProductEvent) => void {
  const account = replicaAccount().id
  return event => window.electronAPI?.eventSend('product-event:report', { account, event })
}

/** Main decides whether anything is sent (build, server, account, "Help improve Gugu"); without a desktop host this does nothing. */
export const reportProductEvent = (event: ProductEvent): void => productEventReporter()(event)
