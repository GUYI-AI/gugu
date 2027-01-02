// The one way into buying for a personal account: every upgrade, top-up and cloud computer entry asks for the payment
// sheet here (components/billing/PurchaseHost). The web panel keeps bills, refunds and gift codes.
import type { PurchaseEntry } from '../../../shared/product-events'
import { reportProductEvent } from '../diagnostics/productEvents'
import { canPurchaseHere } from '../session/appLinks'
import { UI_EVENTS } from '../uiEvents'

export type PurchaseTarget =
  | { tab: 'plans' | 'topup' }
  /** Buying or renewing a cloud computer goes straight to paying; `onPaid` once the payment has arrived. */
  | { computer: string; onPaid?: () => void }

export function openPurchase(target: PurchaseTarget, entry: PurchaseEntry): void {
  if (!canPurchaseHere()) return
  reportProductEvent({ event: 'purchase_opened', entry })
  // The settings dialog is a sibling focus layer: leave it, as feedback does.
  window.dispatchEvent(new CustomEvent(UI_EVENTS.closeSettings))
  window.dispatchEvent(new CustomEvent(UI_EVENTS.openPurchase, { detail: target }))
}
