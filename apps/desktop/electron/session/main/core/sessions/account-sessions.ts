import { eq, inArray, isNull, or, type SQL } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { currentAccountUserId } from '../apps/account-token';
import { SessionOfAnotherAccountError } from './session-owner';

/**
 * @@@account-sessions - the one door to sessions for a person. A session belongs to the account it was created under
 * (session-owner.ts); another account signed in on this computer neither lists nor opens it. Every read that shows
 * sessions to someone — the desktop, a phone or web client, an App, an agent acting for its owner — goes through here and
 * says whose eyes it reads for. Reading the `sessions` table directly is left to work that is across accounts on purpose
 * (bookkeeping by a session id already held, migrations, the owner settlement); account-sessions.guard.test.ts names every
 * such file and why, and fails on any other.
 */

/** Whose eyes a read is for. Built once at the entry point and passed down, so no read can leave it out. */
export type Viewer = { readonly accountUserId: string | null };

/** The account signed in on this computer (null: nobody; then only sessions with no known owner are shown). */
export function signedInViewer(): Viewer {
  return { accountUserId: currentAccountUserId() };
}

function shownWhere(viewer: Viewer): SQL {
  return viewer.accountUserId
    ? or(isNull(sessions.ownerUserId), eq(sessions.ownerUserId, viewer.accountUserId))!
    : isNull(sessions.ownerUserId);
}

/**
 * The sessions `viewer` is shown, as a common table expression with every column of `sessions`:
 * `const s = accountSessions(viewer); db.with(s).select(...).from(s)`. Joined rows come back keyed `account_sessions`.
 */
export function accountSessions(viewer: Viewer) {
  return db.$with('account_sessions').as(db.select().from(sessions).where(shownWhere(viewer)));
}

/** The same table for raw SQL: put `WITH ${sql}` before the query, read `account_sessions`, bind `params` first. */
export function accountSessionsSql(viewer: Viewer): { sql: string; params: string[] } {
  return viewer.accountUserId
    ? { sql: 'account_sessions AS (SELECT * FROM sessions WHERE owner_user_id IS NULL OR owner_user_id = ?)', params: [viewer.accountUserId] }
    : { sql: 'account_sessions AS (SELECT * FROM sessions WHERE owner_user_id IS NULL)', params: [] };
}

/** The ids of every session `viewer` is shown, archived ones too: for filtering what another index found. */
export function shownSessionIds(viewer: Viewer): Set<string> {
  const s = accountSessions(viewer);
  return new Set(db.with(s).select({ id: s.id }).from(s).all().map((row) => row.id));
}

/** Of `ids`, the sessions that are here but another account's: what a list made of other records (automations) leaves out. */
export function otherAccountSessionIds(viewer: Viewer, ids: readonly string[]): Set<string> {
  if (ids.length === 0) return new Set();
  const rows = db.select({ id: sessions.id, owner: sessions.ownerUserId }).from(sessions).where(inArray(sessions.id, [...ids])).all();
  return new Set(rows.filter((row) => !shownTo(viewer, row.owner)).map((row) => row.id));
}

/** Whether a session with this owner is shown to `viewer` (null owner: not known yet, shown). */
export function shownTo(viewer: Viewer, ownerUserId: string | null | undefined): boolean {
  return !ownerUserId || ownerUserId === viewer.accountUserId;
}

/**
 * Before a session is opened, read or driven by id for `viewer`: another account's session refuses
 * (SessionOfAnotherAccountError). A session id that does not exist passes; the caller reports that as it always has.
 */
export function requireAccountSession(viewer: Viewer, sessionId: string): void {
  const row = db.select({ owner: sessions.ownerUserId }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (row && !shownTo(viewer, row.owner)) throw new SessionOfAnotherAccountError(sessionId);
}

/**
 * A verb a person (or a phone, a web page, a remote host) calls on sessions by id: each id that is another account's
 * refuses before the verb runs, so a stale list or a guessed id opens nothing of another account's. `ids` says which
 * arguments are session ids.
 */
export function onAccountSessions<A extends unknown[], R>(ids: (...args: NoInfer<A>) => readonly (string | null | undefined)[], verb: (...args: A) => R): (...args: A) => R {
  return (...args: A) => {
    const viewer = signedInViewer();
    for (const id of ids(...args)) if (id) requireAccountSession(viewer, id);
    return verb(...args);
  };
}
