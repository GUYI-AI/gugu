import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '@main/db/client';
import { messages, sessionPending, sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { taskExchangeFromRow, type TaskExchangePage, type TaskExchangeRequest } from '@shared/core/sessions/session-collaboration';

const PAGE_SIZE = 200;

/**
 * A message's one receipt: session-life's pending row when the session's leg is on session-life (its receipt lives only
 * there), else the receipt the legacy outbox wrote into the message row (legs not moved yet, and rows from before).
 * When the non-ACP legs move into session-life, receipts are read from session_pending only and the metadata branch is
 * deleted with them.
 */
const receipt = sql<string | null>`coalesce(${sessionPending.state}, CASE WHEN json_valid(${messages.metadata}) THEN json_extract(${messages.metadata}, '$.state') END)`;
const ownPendingRow = and(eq(sessionPending.messageId, messages.id), eq(sessionPending.sessionId, messages.sessionId));
const watchers = new Map<string, { request: TaskExchangeRequest; changed: () => void }>();

/** Reads only the named recipient's durable inbox, then filters the exact sender. No provider startup. */
export function readTaskExchanges(request: TaskExchangeRequest): TaskExchangePage {
  if (!request.conversationId || !request.fromSessionId || !Number.isSafeInteger(request.after ?? 0) || (request.after ?? 0) < 0) {
    throw new Error('Invalid task exchange address or cursor');
  }
  if (!db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, request.conversationId)).get()) {
    throw new Error('Task exchange recipient session is missing');
  }
  const position = sql<number>`${messages}.rowid`;
  const rows = db.select({ id: messages.id, position, sessionId: messages.sessionId, content: messages.content, timestamp: messages.timestamp, metadata: messages.metadata, receipt })
    .from(messages).leftJoin(sessionPending, ownPendingRow).where(and(eq(messages.sessionId, request.conversationId), gt(position, request.after ?? 0)))
    .orderBy(position).limit(PAGE_SIZE).all();
  return {
    entries: rows.flatMap((row) => { const entry = taskExchangeFromRow(row, request.fromSessionId); return entry ? [entry] : []; }),
    cursor: rows.at(-1)?.position ?? request.after ?? 0,
    hasMore: rows.length === PAGE_SIZE,
  };
}

export function watchTaskExchanges(id: string, request: TaskExchangeRequest, changed: () => void): void {
  watchers.set(id, { request, changed });
}
export function unwatchTaskExchanges(id: string): void { watchers.delete(id); }
/** Called after the accepted receipt is committed, including native startup delegations. */
export function taskExchangeRecorded(conversationId: string): void {
  for (const watcher of watchers.values()) {
    if (watcher.request.conversationId !== conversationId) continue;
    try { watcher.changed(); } catch (error) { log.warn('Task exchange projection failed after delivery was committed', { conversationId, error: String(error) }); }
  }
}
