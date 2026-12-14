import { and, eq, isNull, or, type SQL } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { withSender } from '@shared/lib/ipc/rpc';
import { currentAccountUserId } from '../apps/account-token';

/**
 * A session belongs to the Gugu account signed in when it was created (owner 12-14: personal and team are isolated
 * identities). Another account signed in on this computer neither lists it nor opens it; signing back in finds it.
 * `sessions.owner_user_id` is written at creation (children take their parent's) and never changed. A session from
 * before the column takes the recorded owner of the agent bound to it at boot (`fillSessionOwner`); one with no
 * such record is listed to every account until one opens it, and that one claims it.
 */
export class SessionOfAnotherAccountError extends Error {
  readonly code = 'session_of_another_account';
  constructor(sessionId: string) {
    super(`Session ${sessionId} belongs to another account`);
  }
}

/** The bottom list queries' filter: the signed-in account's sessions and those nobody holds yet. */
export function visibleToCurrentAccount(): SQL {
  const owner = currentAccountUserId();
  return owner ? or(isNull(sessions.ownerUserId), eq(sessions.ownerUserId, owner))! : isNull(sessions.ownerUserId);
}

export function isVisibleToCurrentAccount(ownerUserId: string | null | undefined): boolean {
  return !ownerUserId || ownerUserId === currentAccountUserId();
}

const SENDER_HANDLER = Symbol.for('emdash.rpc.senderHandler');

/**
 * A client controller whose verbs take session ids (as arguments, or fields of one): a verb given another account's
 * session refuses before it runs. Strings that are no session (a project id, a text) pass.
 */
export function refusingOtherAccounts<T extends Record<string, (...args: never[]) => unknown>>(verbs: T): T {
  const strings = (arg: unknown): unknown[] => Array.isArray(arg) ? arg.flatMap(strings)
    : arg && typeof arg === 'object' ? Object.values(arg) : [arg];
  const refuse = (args: unknown[]) => {
    for (const id of args.flatMap(strings)) {
      if (typeof id !== 'string' || id.length > 64) continue;
      const row = db.select({ owner: sessions.ownerUserId }).from(sessions).where(eq(sessions.id, id)).get();
      if (row && !isVisibleToCurrentAccount(row.owner)) throw new SessionOfAnotherAccountError(id);
    }
  };
  return Object.fromEntries(Object.entries(verbs).map(([name, verb]) => {
    const withSenderId = (verb as unknown as Record<symbol, ((sender: number, ...args: unknown[]) => unknown) | undefined>)[SENDER_HANDLER];
    return [name, withSenderId
      ? withSender((sender: number, ...args: unknown[]) => { refuse(args); return withSenderId(sender, ...args); })
      : (...args: never[]) => { refuse(args); return verb(...args); }];
  })) as T;
}

/** A session no account holds yet becomes `ownerUserId`'s; one with an owner keeps it. */
export function fillSessionOwner(sessionId: string, ownerUserId: string): void {
  db.update(sessions).set({ ownerUserId }).where(and(eq(sessions.id, sessionId), isNull(sessions.ownerUserId))).run();
}

/** Before an agent is bound to the session for `ownerUserId`: an unknown owner becomes this one; another one refuses. */
export function claimSessionForAccount(sessionId: string, ownerUserId: string): void {
  fillSessionOwner(sessionId, ownerUserId);
  const row = db.select({ owner: sessions.ownerUserId }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row) throw new Error(`Session ${sessionId} does not exist`);
  if (row.owner !== ownerUserId) throw new SessionOfAnotherAccountError(sessionId);
}

/** The owner a new session row is written with: its parent's, else the signed-in account's. */
export function ownerForNewSession(parentSessionId?: string | null): string | null {
  const parent = parentSessionId
    ? db.select({ owner: sessions.ownerUserId }).from(sessions).where(eq(sessions.id, parentSessionId)).get()
    : undefined;
  return parent?.owner ?? currentAccountUserId();
}
