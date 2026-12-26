// @@@lent-to-account — accounts in their own processes: what this window holds for the shown account's process (a page it
// works, a picture it watches, an App's small window). There is one way back for all of it: the process gives it back,
// its link is lost, or the window shows another account.
import { log } from '@main/lib/logger';

type Loan = { account: string; giveBack(): Promise<void> };
const loans = new Set<Loan>();

/** Kept until the returned function is called, here or by `takeBack`; `end` runs once. */
export function lendTo(account: string, end: () => void | Promise<void>): () => Promise<void> {
  const loan: Loan = { account, giveBack: async () => { if (loans.delete(loan)) await end(); } };
  loans.add(loan);
  return loan.giveBack;
}

/** Everything lent to that account's process; to any, without one named. */
export function takeBack(account?: string): void {
  for (const loan of [...loans]) {
    if (account !== undefined && loan.account !== account) continue;
    void loan.giveBack().catch((error: unknown) => log.warn('Something lent to an account was not given back', { error: String(error) }));
  }
}
