import { eq, inArray } from 'drizzle-orm';
import { inChunks } from '@main/db/in-chunks';
import type { AnsweredAsk, Settlement } from '@gugu/session-core/session-record/contract';
import { db } from '@main/db/client';
import { kv } from '@main/db/schema';

/**
 * The last Ask a person answered in each session. An answer lets the turn go on, so the status reading keeps no trace of it;
 * the notification list still shows it as handled, the way a failure stays listed while the session rests in error. Both end
 * at the same edge: the session starting its next turn (agent-status-writer). Kept beside the interrupted-turn record.
 */
const PREFIX = 'session-answered-ask:';

export function answeredAskOf(settlement: Settlement): AnsweredAsk {
  return {
    itemId: settlement.itemId,
    ...(settlement.kind ? { kind: settlement.kind } : {}),
    ...(settlement.origin ? { source: settlement.origin.source } : {}),
    optionId: settlement.optionId,
    option: settlement.options?.find(option => option.optionId === settlement.optionId) ?? null,
    resolvedBy: settlement.resolvedBy,
    resolvedAt: settlement.resolvedAt,
  };
}

export function recordAnsweredAsk(sessionId: string, answered: AnsweredAsk, now = Date.now()): void {
  const value = JSON.stringify(answered);
  db.insert(kv)
    .values({ key: `${PREFIX}${sessionId}`, value, updatedAt: now })
    .onConflictDoUpdate({ target: kv.key, set: { value, updatedAt: now } })
    .run();
}

/** True when there was one to clear. */
export function clearAnsweredAsk(sessionId: string): boolean {
  return db.delete(kv).where(eq(kv.key, `${PREFIX}${sessionId}`)).run().changes > 0;
}

/**
 * These sessions' records, for the session list: key lookups in slices (`inChunks`), so neither the number of listed
 * sessions nor the number of records elsewhere on the machine sets the cost or hits SQLite's parameter limit.
 */
export function readAnsweredAsks(sessionIds: readonly string[]): Map<string, AnsweredAsk> {
  const rows = inChunks(sessionIds, (chunk) => db.select({ key: kv.key, value: kv.value }).from(kv)
    .where(inArray(kv.key, chunk.map((id) => `${PREFIX}${id}`))).all());
  return new Map(rows.map((row) => [row.key.slice(PREFIX.length), JSON.parse(row.value) as AnsweredAsk]));
}
