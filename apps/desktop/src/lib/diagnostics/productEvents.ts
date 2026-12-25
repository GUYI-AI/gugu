import type { ProductEvent } from '../../../shared/product-events'

/** Main decides whether anything is sent (build, server, account, "Help improve Gugu"); without a desktop host this does nothing. */
export function reportProductEvent(event: ProductEvent): void {
  window.electronAPI?.eventSend('product-event:report', event)
}
