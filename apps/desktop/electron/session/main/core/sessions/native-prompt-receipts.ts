import type { TranscriptTurn } from '@gugu/session-core/acp';
import { indexNativePrompts, indexPromptTurns, nativePromptDigest, sameHostPrompt, SESSION_CONTEXT_SENT, type HostPrompt, type PromptTurn, type SessionContextSent } from '@gugu/session-core/acp/native-prompt';
import { db, type AppDb } from '@main/db/client';
import { kv } from '@main/db/schema';
import { eq, like } from 'drizzle-orm';

type Tx = Pick<AppDb, 'select' | 'insert' | 'delete'>;
const key = (sessionId: string, digest: string) => `native-prompt:${sessionId}:${digest}`;
/** Receipts kept before files were kept with them hold the words alone. */
const read = (value: string): HostPrompt | null => {
  const kept = JSON.parse(value) as string | HostPrompt | null;
  return typeof kept === 'string' ? { text: kept } : kept;
};

/**
 * What the person sent with the prompts its agent recorded differently (`native-prompt.ts`): a live user message
 * carries the receipt of the text sent, kept here by it. A receipt seen with two different originals is kept as unknown
 * (null), as `indexNativePrompts` does.
 */
export function keepNativePromptReceipts(sessionId: string, turn: TranscriptTurn, tx: Tx = db): void {
  for (const [digest, prompt] of indexNativePrompts(turn.items)) {
    const id = key(sessionId, digest);
    const kept = tx.select({ value: kv.value }).from(kv).where(eq(kv.key, id)).get();
    const value = JSON.stringify(kept && !sameHostPrompt(read(kept.value), prompt) ? null : prompt);
    tx.insert(kv).values({ key: id, value }).onConflictDoUpdate({ target: kv.key, set: { value } }).run();
  }
  // Which turn each prompt opened or joined (`@@@turn-identity`): by receipt, every turn the same words were sent in,
  // in the order they were first kept; by the agent's own id for the message, the one turn.
  for (const { digest, native, link } of indexPromptTurns(turn)) {
    const id = turnKey(sessionId, digest);
    const kept = tx.select({ value: kv.value }).from(kv).where(eq(kv.key, id)).get();
    const links = kept ? JSON.parse(kept.value) as PromptTurn[] : [];
    if (!links.some(one => one.turn === link.turn && one.opened === link.opened)) {
      const value = JSON.stringify([...links, link]);
      tx.insert(kv).values({ key: id, value }).onConflictDoUpdate({ target: kv.key, set: { value } }).run();
    }
    if (native) {
      const value = JSON.stringify(link);
      tx.insert(kv).values({ key: nativeTurnKey(sessionId, native), value }).onConflictDoUpdate({ target: kv.key, set: { value } }).run();
    }
  }
  // The session context a prompt carried, to the agent session it was sent to: that session is not sent it again.
  for (const item of turn.items) {
    const sent = item.kind === 'message' && item.role === 'user' ? item._meta?.[SESSION_CONTEXT_SENT] as SessionContextSent | undefined : undefined;
    if (!sent?.digest || !sent.providerSessionId) continue;
    const id = contextKey(sessionId, sent.providerSessionId);
    tx.insert(kv).values({ key: id, value: sent.digest }).onConflictDoUpdate({ target: kv.key, set: { value: sent.digest } }).run();
  }
  // A compaction the agent completed may have summarised away what it was sent: from here on it holds a new context.
  // Its id names that context (`contextEpoch`), and nothing sent before counts as held.
  const compacted = turn.items.filter(item => item.kind === 'compaction' && item.status === 'completed').at(-1);
  if (compacted?.kind === 'compaction') {
    const id = epochKey(sessionId);
    tx.insert(kv).values({ key: id, value: compacted.compactionId }).onConflictDoUpdate({ target: kv.key, set: { value: compacted.compactionId } }).run();
    tx.delete(kv).where(like(kv.key, `${contextKey(sessionId, '')}%`)).run();
  }
}

/**
 * The context an agent session is in since its last completed compaction: the compaction's id, or '' before any.
 * Part of the key a delivery is recorded under (`deliveryContextKey`), so what one context was given is given again
 * in the next.
 */
export function contextEpoch(sessionId: string): string {
  return db.select({ value: kv.value }).from(kv).where(eq(kv.key, epochKey(sessionId))).get()?.value ?? '';
}

const contextKey = (sessionId: string, providerSessionId: string) => `session-context-sent:${sessionId}:${providerSessionId}`;
const epochKey = (sessionId: string) => `context-epoch:${sessionId}`;
const turnKey = (sessionId: string, digest: string) => `native-prompt-turn:${sessionId}:${digest}`;
const nativeTurnKey = (sessionId: string, nativeId: string) => `native-prompt-turn-id:${sessionId}:${nativeId}`;

/** The turns a prompt with this receipt was sent in (`indexPromptTurns`), in the order they were kept; [] = none kept. */
export function promptTurnsByReceipt(sessionId: string, digest: string): PromptTurn[] {
  const kept = db.select({ value: kv.value }).from(kv).where(eq(kv.key, turnKey(sessionId, digest))).get();
  return kept ? JSON.parse(kept.value) as PromptTurn[] : [];
}

/** The turn the prompt the agent numbered `nativeId` was sent in; undefined = the agent never said. */
export function promptTurnByNativeId(sessionId: string, nativeId: string): PromptTurn | undefined {
  const kept = db.select({ value: kv.value }).from(kv).where(eq(kv.key, nativeTurnKey(sessionId, nativeId))).get();
  return kept ? JSON.parse(kept.value) as PromptTurn : undefined;
}

/** The digest of the session context this agent session was last sent; undefined = none recorded. */
export function sessionContextSent(sessionId: string, providerSessionId: string): string | undefined {
  return db.select({ value: kv.value }).from(kv).where(eq(kv.key, contextKey(sessionId, providerSessionId))).get()?.value;
}

/** The host original of a recorded prompt, by its receipt: undefined = no receipt, null = cannot be told. */
export function nativePromptReceipt(sessionId: string, digest: string): HostPrompt | null | undefined {
  const kept = db.select({ value: kv.value }).from(kv).where(eq(kv.key, key(sessionId, digest))).get();
  return kept ? read(kept.value) : undefined;
}

/** The host's words for a recorded prompt's native text: undefined = no receipt, null = cannot be told. */
export function nativePromptOriginal(sessionId: string, nativeText: string): string | null | undefined {
  const prompt = nativePromptReceipt(sessionId, nativePromptDigest(nativeText));
  return prompt === undefined || prompt === null ? prompt : prompt.text;
}
