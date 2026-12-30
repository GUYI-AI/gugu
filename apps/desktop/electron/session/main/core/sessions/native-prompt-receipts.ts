import type { TranscriptTurn } from '@gugu/session-core/acp';
import { indexNativePrompts, indexPromptTurns, nativePromptDigest, sameHostPrompt, SESSION_CONTEXT_SENT, type HostPrompt, type PromptTurn, type SessionContextSent } from '@gugu/session-core/acp/native-prompt';
import { db, type AppDb } from '@main/db/client';
import { sessionPromptReceipts } from '@main/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { readReceipt, receiptReaders } from './native-prompt-receipt-keys';
import { sessionWasPermanentlyDeleted } from './session-tombstones';

type Tx = Pick<AppDb, 'select' | 'transaction'>;
type Kind = typeof sessionPromptReceipts.$inferSelect['kind'];
type Receipt = typeof sessionPromptReceipts.$inferInsert;

/** Receipts live in `session_prompt_receipts`, which goes with the session row (ON DELETE CASCADE). */
const readKept = (source: Pick<AppDb, 'select'>, sessionId: string, kind: Kind, key: string): string | undefined =>
  source.select({ value: sessionPromptReceipts.value }).from(sessionPromptReceipts)
    .where(and(eq(sessionPromptReceipts.sessionId, sessionId), eq(sessionPromptReceipts.kind, kind), eq(sessionPromptReceipts.key, key)))
    .get()?.value;

/**
 * What the person sent with the prompts its agent recorded differently (`native-prompt.ts`): a live user message
 * carries the receipt of the text sent, kept here by it. A receipt seen with two different originals is kept as unknown
 * (null), as `indexNativePrompts` does.
 *
 * @@@receipt-writes - a running turn is kept every second (`running-turns.ts`) and nearly all of its receipts are
 * already here: what is kept for its keys is read in one query, and only what differs is written, in one commit.
 */
export function keepNativePromptReceipts(sessionId: string, turn: TranscriptTurn, tx: Tx = db): void {
  // A late turn of a session deleted since (`@@@journal-closed`): its receipts went with its row and are not kept again.
  if (sessionWasPermanentlyDeleted(sessionId)) return;
  const prompts = [...indexNativePrompts(turn.items)];
  const turns = indexPromptTurns(turn);
  // The session context a prompt carried, to the agent session it was sent to: that session is not sent it again.
  const contexts = turn.items.flatMap(item => {
    const sent = item.kind === 'message' && item.role === 'user' ? item._meta?.[SESSION_CONTEXT_SENT] as SessionContextSent | undefined : undefined;
    return sent?.digest && sent.providerSessionId ? [sent] : [];
  });
  const keys = [...new Set([
    ...prompts.map(([digest]) => digest),
    ...turns.flatMap(({ digest, native }) => [digest, native].filter(key => key !== undefined)),
    ...contexts.map(sent => sent.providerSessionId),
  ])];
  if (!keys.length) return;

  const id = (kind: Kind, key: string) => `${kind}\0${key}`;
  const values = new Map(tx.select().from(sessionPromptReceipts)
    .where(and(eq(sessionPromptReceipts.sessionId, sessionId), inArray(sessionPromptReceipts.kind, sessionPromptReceipts.kind.enumValues), inArray(sessionPromptReceipts.key, keys)))
    .all().map(row => [id(row.kind, row.key), row.value]));
  const changed = new Map<string, Receipt>();
  const keep = (kind: Kind, key: string, value: string): void => {
    if (values.get(id(kind, key)) === value) return;
    values.set(id(kind, key), value);
    changed.set(id(kind, key), { sessionId, kind, key, value });
  };

  for (const [digest, prompt] of prompts) {
    const kept = values.get(id('prompt', digest));
    keep('prompt', digest, JSON.stringify(kept !== undefined && !sameHostPrompt(readReceipt(kept), prompt) ? null : prompt));
  }
  // Which turn each prompt opened or joined (`@@@turn-identity`): by receipt, every turn the same words were sent in,
  // in the order they were first kept; by each message id the agent numbered in the turn (the person's or its own), the
  // one turn.
  for (const { digest, native, link } of turns) {
    if (digest !== undefined) {
      const kept = values.get(id('turns', digest));
      const links = kept !== undefined ? JSON.parse(kept) as PromptTurn[] : [];
      if (!links.some(one => one.turn === link.turn && one.opened === link.opened)) keep('turns', digest, JSON.stringify([...links, link]));
    }
    if (native) keep('turn-id', native, JSON.stringify(link));
  }
  for (const sent of contexts) keep('context-sent', sent.providerSessionId, sent.digest);

  if (!changed.size) return;
  tx.transaction(write => {
    for (const row of changed.values()) {
      write.insert(sessionPromptReceipts).values(row)
        .onConflictDoUpdate({ target: [sessionPromptReceipts.sessionId, sessionPromptReceipts.kind, sessionPromptReceipts.key], set: { value: row.value } })
        .run();
    }
  });
}

const receipts = (sessionId: string) => receiptReaders((kind, key) => readKept(db, sessionId, kind, key));

/** The turns a prompt with this receipt was sent in (`indexPromptTurns`), in the order they were kept; [] = none kept. */
export function promptTurnsByReceipt(sessionId: string, digest: string): PromptTurn[] {
  return receipts(sessionId).promptTurns.byReceipt(digest);
}

/** The turn holding the message the agent numbered `nativeId` (the person's or its own); undefined = none kept. */
export function promptTurnByNativeId(sessionId: string, nativeId: string): PromptTurn | undefined {
  return receipts(sessionId).promptTurns.byNativeId(nativeId);
}

/** The digest of the session context this agent session was last sent; undefined = none recorded. */
export function sessionContextSent(sessionId: string, providerSessionId: string): string | undefined {
  return readKept(db, sessionId, 'context-sent', providerSessionId);
}

/** The host original of a recorded prompt, by its receipt: undefined = no receipt, null = cannot be told. */
export function nativePromptReceipt(sessionId: string, digest: string): HostPrompt | null | undefined {
  return receipts(sessionId).hostPrompts(digest);
}

/** The host's words for a recorded prompt's native text: undefined = no receipt, null = cannot be told. */
export function nativePromptOriginal(sessionId: string, nativeText: string): string | null | undefined {
  const prompt = nativePromptReceipt(sessionId, nativePromptDigest(nativeText));
  return prompt === undefined || prompt === null ? prompt : prompt.text;
}
