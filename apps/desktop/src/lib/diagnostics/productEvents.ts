import { mobileReporter } from './mobileProductEvents'
import { backend } from '@gugu/core/cloud/backend'
import { productEventsDestination, type ProductEvent } from '../../../shared/product-events'
import { replicaAccount } from '../replica'

/**
 * Reports for the account signed in now. What takes a while (an install, an agent, its first turn) asks for it as it
 * begins: once somebody else is signed in, main drops what it tells, ❌ counts it as theirs.
 */
export function productEventReporter(): (event: ProductEvent) => void {
  if (!window.electronAPI) return mobileReporter()
  const account = replicaAccount().id
  return event => window.electronAPI?.eventSend('product-event:report', { account, event })
}

/** Each host checks its build, server, live account and consent before sending. */
export const reportProductEvent = (event: ProductEvent): void => productEventReporter()(event)

/** Don't invite a submission in a build with no product-event receiver. */
export function hasProductEventReceiver() {
  const destination = backend().productEvents
  return !!destination && !!productEventsDestination(destination.host, destination.key)
}
