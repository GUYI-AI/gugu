import { and, eq, gt } from 'drizzle-orm';
import type { PromptUsageReceipt } from '@gugu/session-core/acp';
import { db, sessionDatabaseConnection } from '@main/db/client';
import { sessionPromptReceipts as receipts, sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { setImmediate as yieldToMain } from 'node:timers/promises';
import { foldTokenEntries, type TokenDayRow } from './token-fold';
import type { SourceSpans } from './model-source';
import type { ProviderTokenEntry } from './token-scan';

// The exported db proxy can be rebound. Never retry a receipt against a different physical database.
const pending = new WeakMap<ReturnType<typeof sessionDatabaseConnection>, Map<string, PromptUsageReceipt>>();
const MAX_PENDING = 512;

function persist({ sessionId, requestId, at, input, output, read, write }: PromptUsageReceipt): void {
  const session = db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (session?.provider !== 'opencode') return;
  db.insert(receipts).values({
    sessionId, kind: 'opencode-usage', key: requestId,
    value: JSON.stringify({ at, input, output, read, write }),
  }).onConflictDoNothing().run();
}

// Retry on the next snapshot. A still-locked store must not stall unrelated engines.
export function hasPendingOpenCodeUsage(): boolean {
  return !!pending.get(sessionDatabaseConnection())?.size;
}

function retryOpenCodeUsage(): void {
  const queue = pending.get(sessionDatabaseConnection());
  if (!queue) return;
  for (const [key, receipt] of queue) {
    try {
      persist(receipt);
      queue.delete(key);
    } catch {
      break;
    }
  }
}

function rememberReceipt(receipt: PromptUsageReceipt): void {
  const connection = sessionDatabaseConnection();
  const queue = pending.get(connection) ?? new Map<string, PromptUsageReceipt>();
  const key = JSON.stringify([receipt.sessionId, receipt.requestId]);
  if (queue.has(key)) return;
  if (queue.size >= MAX_PENDING) {
    log.warn('usage: OpenCode receipt retry queue full');
    return;
  }
  queue.set(key, receipt);
  pending.set(connection, queue);
  if (queue.size === 1) log.warn('usage: pending OpenCode counters will retry on the next scan');
}

export function recordOpenCodeUsage({ sessionId, requestId, at, input, output, read, write }: PromptUsageReceipt): void {
  const receipt = { sessionId, requestId, at, input, output, read, write };
  try {
    persist(receipt);
  } catch {
    try { rememberReceipt(receipt); } catch {
      log.warn('usage: no session database for OpenCode counters');
    }
  }
}

/**
 * Keep the range-specific receipt query outside the shared (all-date) log scan.
 * The indexed (session_id, kind, key) pages only contain numbers, never prompt bodies.
 */
export async function openCodeUsageDays(start: number, end: number,
  sources: Readonly<Record<string, SourceSpans>>): Promise<TokenDayRow[]> {
  retryOpenCodeUsage();
  const rows: TokenDayRow[] = [];
  const scope = db.select({ id: sessions.id })
    .from(sessions).where(eq(sessions.provider, 'opencode')).all();
  const limit = 256;
  let queries = 0;
  for (const { id } of scope) {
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
            provider: 'opencode', providerSessionId: id, key,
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
