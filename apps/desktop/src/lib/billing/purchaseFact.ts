// @@@purchase-fact - whether the signed-in account can buy, as far as it is known. The upgrade gate, the session copy and
// every surface that draws a purchase entry ask here, so it imports only React: they sit low in the module graph.
// lib/billing/purchase answers once an entry point loaded it; until then nothing is asked and purchases are as ever.
import { useSyncExternalStore } from 'react'

type PurchaseFact = { offered(): boolean; refused(): boolean; subscribe(changed: () => void): () => void }

let fact: PurchaseFact = { offered: () => true, refused: () => false, subscribe: () => () => {} }

export function providePurchaseFact(next: PurchaseFact): void {
  fact = next
}

/** Whether a purchase entry may be drawn now. */
export const accountCanPurchase = (): boolean => fact.offered()

/** The service said this account cannot buy: what sentences that would send a person to buy are chosen by. */
export const accountCannotPurchase = (): boolean => fact.refused()

const subscribe = (changed: () => void) => fact.subscribe(changed)

const standing = () => accountCanPurchase() ? 'offered' : accountCannotPurchase() ? 'refused' : 'unanswered'

/** For a surface that draws a purchase entry or its refusal: draws again when the answer arrives or the account changes. */
export function useAccountCanPurchase(): boolean {
  return useSyncExternalStore(subscribe, standing) === 'offered'
}
