import { eq } from 'drizzle-orm';
import { db, type AppDb } from '@main/db/client';
import { kv, sessions } from '@main/db/schema';

/**
 * A permanently deleted session (已归档 → 永久删除) leaves a tombstone row per id it had (its own id and its engine's):
 * nothing brings it back — not the external-fork scan (`fork-capture`), not a late or left-over journal write
 * (`session-journal`), not a late prompt receipt (`native-prompt-receipts`). Rows, so it holds across restarts.
 */
export const TOMBSTONE_PREFIX = 'fork-capture-tombstone:';

/** Written by the permanent delete in the transaction that deletes the row: the tombstone exists exactly when the row is gone. */
export function tombstoneDeletedSession(providerSessionIds: Array<string | null | undefined>, tx: Pick<AppDb, 'insert'> = db): void {
  const ids = [...new Set(providerSessionIds.filter((id): id is string => !!id))];
  if (!ids.length) return;
  tx.insert(kv).values(ids.map((id) => ({ key: `${TOMBSTONE_PREFIX}${id}`, value: '1', updatedAt: Date.now() })))
    .onConflictDoNothing().run();
}

/**
 * This session was permanently deleted on this machine: its tombstone is there and its row is not. A tombstone beside a
 * live row is one a build before the row-transaction tombstone left when its local delete failed: that session is alive.
 */
export function sessionWasPermanentlyDeleted(sessionId: string): boolean {
  if (!db.select({ key: kv.key }).from(kv).where(eq(kv.key, `${TOMBSTONE_PREFIX}${sessionId}`)).get()) return false;
  return !db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get();
}
