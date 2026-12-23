import { and, eq, gt } from 'drizzle-orm';
import type { PromptUsageReceipt } from '@gugu/session-core/acp';
import { db } from '@main/db/client';
import { sessionPromptReceipts as receipts, sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { setImmediate as yieldToMain } from 'node:timers/promises';
import { foldTokenEntries, type TokenDayRow } from './token-fold';
import type { SourceSpans } from './model-source';
import type { ProviderTokenEntry } from './token-scan';

// A receipt belongs to this Gugu session, not to an OpenCode installation or a copied transcript.
// Its primary key also makes replay of a completion harmless. It goes away with the session.
export function recordOpenCodeUsage({ sessionId, requestId, at, input, output, read, write }: PromptUsageReceipt): void {
  try {
    const session = db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (session?.provider !== 'opencode') return;
    db.insert(receipts).values({
      sessionId, kind: 'opencode-usage', key: requestId,
      value: JSON.stringify({ at, input, output, read, write }),
    }).onConflictDoNothing().run();
  } catch {
    log.warn('usage: could not persist OpenCode counters');
  }
}

/**
 * Keep the range-specific receipt query outside the shared (all-date) log scan.
 * The indexed (session_id, kind, key) pages only contain numbers, never prompt bodies.
 */
export async function openCodeUsageDays(start: number, end: number,
  sources: Readonly<Record<string, SourceSpans>>): Promise<TokenDayRow[]> {
  const rows: TokenDayRow[] = [];
  const scope = db.select({ id: sessions.id, native: sessions.providerSessionId })
    .from(sessions).where(eq(sessions.provider, 'opencode')).all();
  const limit = 256;
  let queries = 0;
  for (const { id, native } of scope) {
    let cursor = '';
    for (;;) {
      if (++queries % 32 === 0) await yieldToMain();
      const page = db.select({ key: receipts.key, value: receipts.value }).from(receipts)
        .where(and(eq(receipts.sessionId, id), eq(receipts.kind, 'opencode-usage'), gt(receipts.key, cursor)))
        .orderBy(receipts.key).limit(limit).all();
      const entries: ProviderTokenEntry[] = [];
      for (const { key, value } of page) {
        cursor = key;
        try {
          const { at, input, output, read, write } = JSON.parse(value);
          if (at < start || at >= end || ![at, input, output, read, write].every(n => Number.isSafeInteger(n) && n >= 0)) continue;
          entries.push({
            provider: 'opencode', providerSessionId: native?.trim() || id, key,
            ts: at, model: 'unknown', input, output, cacheRead: read, cacheWrite: write,
          });
        } catch {
          // A corrupt receipt cannot invalidate other sessions. Never log raw receipt values.
        }
      }
      for (const day of foldTokenEntries(entries, sources)) rows.push(day);
      if (page.length < limit) break;
      await yieldToMain();
    }
  }
  return rows;
}
