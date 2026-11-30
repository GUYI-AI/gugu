import { formatCredits, type SpendingSnapshot } from '../../lib/billing'

/**
 * 「剩余积分」 = what can still be spent (the plan period's remaining credits plus the wallet, less in-flight holds),
 * the same figure the usage page derives — not the wallet alone, which left out the plan's credits.
 * undefined = not read yet; null = the read failed. With no period window read (no plan row), the wallet is what is
 * known, as before.
 */
export function menuCredits(spending: Pick<SpendingSnapshot, 'state' | 'balance' | 'power'>): string | null | undefined {
  if (spending.state === 'unknown') return undefined
  if (spending.power) return formatCredits(spending.power.spendable)
  return spending.balance === null ? null : formatCredits(spending.balance)
}
