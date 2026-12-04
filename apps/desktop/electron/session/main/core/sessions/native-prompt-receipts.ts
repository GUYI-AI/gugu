import { randomUUID } from 'node:crypto';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { indexNativePrompts, indexPromptTurns, nativePromptDigest, sameHostPrompt, SESSION_CONTEXT_SENT, type HostPrompt, type PromptTurn, type SessionContextSent } from '@gugu/session-core/acp/native-prompt';
import { log } from '@main/lib/logger';
import { db, type AppDb } from '@main/db/client';
import { kv } from '@main/db/schema';
import { eq } from 'drizzle-orm';
import { decodeNativePromptReceipt, nativePromptKey, nativePromptSearchPrefix, nativePromptTurnKey, promptTurnKey } from './native-prompt-receipt-keys';

type Tx = Pick<AppDb, 'select' | 'insert'>;

/**
 * What the person sent with the prompts its agent recorded differently (`native-prompt.ts`): a live user message
 * carries the receipt of the text sent, kept here by it. A receipt seen with two different originals is kept as unknown
 * (null), as `indexNativePrompts` does.
 */
export function keepNativePromptReceipts(sessionId: string, turn: TranscriptTurn, tx?: Tx): void {
  if (!tx) {
    db.transaction(transaction => keepNativePromptReceipts(sessionId, turn, transaction));
    return;
  }
  let changed = false;
  for (const [digest, prompt] of indexNativePrompts(turn.items)) {
    const id = nativePromptKey(sessionId, digest);
    const kept = tx.select({ value: kv.value }).from(kv).where(eq(kv.key, id)).get();
    const value = JSON.stringify(kept && !sameHostPrompt(decodeNativePromptReceipt(kept.value), prompt) ? null : prompt);
    if (kept?.value === value) continue;
    tx.insert(kv).values({ key: id, value }).onConflictDoUpdate({ target: kv.key, set: { value } }).run();
    const token = randomUUID();
    tx.insert(kv).values({ key: nativePromptSearchPrefix(sessionId) + digest, value: token })
      .onConflictDoUpdate({ target: kv.key, set: { value: token } }).run();
    changed = true;
  }
  if (changed) requestReceiptSearchRefresh(sessionId);
  // Which turn each prompt opened or joined (`@@@turn-identity`): by receipt, every turn the same words were sent in,
  // in the order they were first kept; by each message id the agent numbered in the turn (the person's or its own), the
  // one turn.
  for (const { digest, native, link } of indexPromptTurns(turn)) {
    if (digest !== undefined) {
      const id = promptTurnKey(sessionId, digest);
      const kept = tx.select({ value: kv.value }).from(kv).where(eq(kv.key, id)).get();
      const links = kept ? JSON.parse(kept.value) as PromptTurn[] : [];
      if (!links.some(one => one.turn === link.turn && one.opened === link.opened)) {
        const value = JSON.stringify([...links, link]);
        tx.insert(kv).values({ key: id, value }).onConflictDoUpdate({ target: kv.key, set: { value } }).run();
      }
    }
    if (native) {
      const value = JSON.stringify(link);
      tx.insert(kv).values({ key: nativePromptTurnKey(sessionId, native), value }).onConflictDoUpdate({ target: kv.key, set: { value } }).run();
    }
  }
  // The session context a prompt carried, to the agent session it was sent to: that session is not sent it again.
  for (const item of turn.items) {
    const sent = item.kind === 'message' && item.role === 'user' ? item._meta?.[SESSION_CONTEXT_SENT] as SessionContextSent | undefined : undefined;
    if (!sent?.digest || !sent.providerSessionId) continue;
    const id = contextKey(sessionId, sent.providerSessionId);
    tx.insert(kv).values({ key: id, value: sent.digest }).onConflictDoUpdate({ target: kv.key, set: { value: sent.digest } }).run();
  }
}

function requestReceiptSearchRefresh(sessionId: string): void {
  // The transaction is synchronous. The search worker only sees committed receipt changes.
  queueMicrotask(() => {
    void import('../session-index/session-index').then(index => index.refreshSessionIndexReceipts(sessionId)).catch(error =>
      log.warn('sessionIndex: native prompt refresh failed', { sessionId, error: String(error) }));
  });
}

const contextKey = (sessionId: string, providerSessionId: string) => `session-context-sent:${sessionId}:${providerSessionId}`;

/** The turns a prompt with this receipt was sent in (`indexPromptTurns`), in the order they were kept; [] = none kept. */
export function promptTurnsByReceipt(sessionId: string, digest: string): PromptTurn[] {
  const kept = db.select({ value: kv.value }).from(kv).where(eq(kv.key, promptTurnKey(sessionId, digest))).get();
  return kept ? JSON.parse(kept.value) as PromptTurn[] : [];
}

/** The turn holding the message the agent numbered `nativeId` (the person's or its own); undefined = none kept. */
export function promptTurnByNativeId(sessionId: string, nativeId: string): PromptTurn | undefined {
  const kept = db.select({ value: kv.value }).from(kv).where(eq(kv.key, nativePromptTurnKey(sessionId, nativeId))).get();
  return kept ? JSON.parse(kept.value) as PromptTurn : undefined;
}

/** The digest of the session context this agent session was last sent; undefined = none recorded. */
export function sessionContextSent(sessionId: string, providerSessionId: string): string | undefined {
  return db.select({ value: kv.value }).from(kv).where(eq(kv.key, contextKey(sessionId, providerSessionId))).get()?.value;
}

/** The host original of a recorded prompt, by its receipt: undefined = no receipt, null = cannot be told. */
export function nativePromptReceipt(sessionId: string, digest: string): HostPrompt | null | undefined {
  const kept = db.select({ value: kv.value }).from(kv).where(eq(kv.key, nativePromptKey(sessionId, digest))).get();
  return kept ? decodeNativePromptReceipt(kept.value) : undefined;
}

/** The host's words for a recorded prompt's native text: undefined = no receipt, null = cannot be told. */
export function nativePromptOriginal(sessionId: string, nativeText: string): string | null | undefined {
  const prompt = nativePromptReceipt(sessionId, nativePromptDigest(nativeText));
  return prompt === undefined || prompt === null ? prompt : prompt.text;
}
