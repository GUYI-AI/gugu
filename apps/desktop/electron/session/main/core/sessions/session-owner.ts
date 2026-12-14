import { and, eq, isNull, or, type SQL } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { currentAccountUserId } from '../apps/account-token';

/**
 * A session belongs to one Gugu account: the one signed in when it was created (owner 12-14: personal and team are
 * isolated identities; the computer follows the sign-in, each session stays with its own identity). Another account
 * signed in on this computer neither lists it nor opens it; signing back in finds it as it was.
 *
 * `sessions.owner_user_id` is written once and never changed:
 * - at creation, under the signed-in account (children inherit their parent's);
 * - for a session from before the column, by `backfillSessionOwners` at start, from who created it: the earliest agent
 *   the roster bound to it with a recorded owner (a session's first agent is minted under the account that created
 *   it, at its first start), else the owner on the tombstone of an agent removed from it;
 * - when no record says who created it, the first account that opens it (`claimSessionForAccount`).
 *
 * null = not known yet: listed to every account until one opens it.
 */
export function visibleToCurrentAccount(): SQL {
  const owner = currentAccountUserId();
  return owner ? or(isNull(sessions.ownerUserId), eq(sessions.ownerUserId, owner))! : isNull(sessions.ownerUserId);
}

export class SessionOfAnotherAccountError extends Error {
  readonly code = 'session_of_another_account';
  constructor(sessionId: string) {
    super(`Session ${sessionId} belongs to another account`);
  }
}

/** Before an agent is bound to the session for `ownerUserId`: an unknown owner becomes this one; another one refuses. */
export function claimSessionForAccount(sessionId: string, ownerUserId: string): void {
  if (!ownerUserId) throw new Error('A session is claimed by a signed-in account');
  db.update(sessions).set({ ownerUserId }).where(and(eq(sessions.id, sessionId), isNull(sessions.ownerUserId))).run();
  const row = db.select({ owner: sessions.ownerUserId }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row) throw new Error(`Session ${sessionId} does not exist`);
  if (row.owner !== ownerUserId) throw new SessionOfAnotherAccountError(sessionId);
}

/** The owner a new session row is written with: its parent's, else the signed-in account's. */
export function ownerForNewSession(parentSessionId?: string | null): string | null {
  if (parentSessionId) {
    const parent = db.select({ owner: sessions.ownerUserId }).from(sessions).where(eq(sessions.id, parentSessionId)).get();
    if (parent?.owner) return parent.owner;
  }
  return currentAccountUserId();
}

/** Every session's recorded owner (null = not known yet). */
export function sessionOwners(): Map<string, string | null> {
  return new Map(db.select({ id: sessions.id, owner: sessions.ownerUserId }).from(sessions).all().map(row => [row.id, row.owner]));
}

/** Fills the owner of sessions that have none from `creators` (session id → its creating account). Returns how many. */
export function backfillSessionOwners(creators: ReadonlyMap<string, string>): number {
  let filled = 0;
  db.transaction((tx) => {
    for (const [sessionId, ownerUserId] of creators) {
      if (!ownerUserId) continue;
      filled += tx.update(sessions).set({ ownerUserId })
        .where(and(eq(sessions.id, sessionId), isNull(sessions.ownerUserId))).run().changes;
    }
  });
  return filled;
}

/**
 * The same rule for raw SQL over `sessions` (search): `alias` names the sessions row. Append to a WHERE with AND and
 * bind the returned params in order.
 */
export function visibleToCurrentAccountRaw(alias: string): { sql: string; params: string[] } {
  const owner = currentAccountUserId();
  return owner
    ? { sql: `(${alias}.owner_user_id IS NULL OR ${alias}.owner_user_id = ?)`, params: [owner] }
    : { sql: `${alias}.owner_user_id IS NULL`, params: [] };
}

/** Whether the session with this owner is listed to the signed-in account (null owner: not known yet, listed). */
export function isVisibleToCurrentAccount(ownerUserId: string | null | undefined): boolean {
  return !ownerUserId || ownerUserId === currentAccountUserId();
}
