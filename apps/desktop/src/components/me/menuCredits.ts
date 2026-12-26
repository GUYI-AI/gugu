import { formatCredits, isLowBalance, type SpendingSnapshot } from '../../lib/billing'

type Spending = Pick<SpendingSnapshot, 'state' | 'balance' | 'power'>

/**
 * 「剩余积分」 = what can still be spent (the plan period's remaining credits plus the wallet, less in-flight holds),
 * the same figure the usage page derives — not the wallet alone, which left out the plan's credits.
 * undefined = not read yet; null = the read failed. With no period window read (no plan row), the wallet is what is
 * known, as before.
 */
export function menuCredits(spending: Spending): string | null | undefined {
  const credits = spendable(spending)
  return credits == null ? credits : formatCredits(credits)
}

/** The figure shown is under the one low-balance line (billing's isLowBalance, the composer's reminder reads it too). */
export function menuCreditsLow(spending: Spending): boolean {
  const credits = spendable(spending)
  return credits != null && isLowBalance(credits)
}

function spendable(spending: Spending) {
  if (spending.state === 'unknown') return undefined
  return spending.power ? spending.power.spendable : spending.balance
}
