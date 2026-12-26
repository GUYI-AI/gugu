// @@@purchase-fact - whether the signed-in account can buy, as far as it is known. It imports nothing: the upgrade gate and
// the session copy sit low in the module graph. lib/billing/purchase answers once loaded; until then nothing is asked.
type PurchaseFact = { offered(): boolean; refused(): boolean }

let fact: PurchaseFact = { offered: () => true, refused: () => false }

export function providePurchaseFact(next: PurchaseFact): void {
  fact = next
}

/** Whether a purchase entry may be drawn now. */
export const accountCanPurchase = (): boolean => fact.offered()

/** The service said this account cannot buy: what sentences that would send a person to buy are chosen by. */
export const accountCannotPurchase = (): boolean => fact.refused()
