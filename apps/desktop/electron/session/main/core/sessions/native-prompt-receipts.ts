import type { TranscriptTurn } from '@gugu/session-core/acp';
import { indexNativePrompts, indexPromptTurns, nativePromptDigest, sameHostPrompt, SESSION_CONTEXT_SENT, type HostPrompt, type PromptTurn, type SessionContextSent } from '@gugu/session-core/acp/native-prompt';
import { db, type AppDb } from '@main/db/client';
import { sessionPromptReceipts } from '@main/db/schema';
import { and, eq } from 'drizzle-orm';
import { sessionWasPermanentlyDeleted } from './session-tombstones';

type Tx = Pick<AppDb, 'select' | 'insert'>;
type Kind = typeof sessionPromptReceipts.$inferSelect['kind'];

/** Receipts live in `session_prompt_receipts`, which goes with the session row (ON DELETE CASCADE). */
const readKept = (source: Pick<AppDb, 'select'>, sessionId: string, kind: Kind, key: string): string | undefined =>
  source.select({ value: sessionPromptReceipts.value }).from(sessionPromptReceipts)
    .where(and(eq(sessionPromptReceipts.sessionId, sessionId), eq(sessionPromptReceipts.kind, kind), eq(sessionPromptReceipts.key, key)))
    .get()?.value;
const keep = (tx: Pick<AppDb, 'insert'>, sessionId: string, kind: Kind, key: string, value: string): void => {
  tx.insert(sessionPromptReceipts).values({ sessionId, kind, key, value })
    .onConflictDoUpdate({ target: [sessionPromptReceipts.sessionId, sessionPromptReceipts.kind, sessionPromptReceipts.key], set: { value } })
    .run();
};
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
  // A late turn of a session deleted since (`@@@journal-closed`): its receipts went with its row and are not kept again.
  if (sessionWasPermanentlyDeleted(sessionId)) return;
  for (const [digest, prompt] of indexNativePrompts(turn.items)) {
    const kept = readKept(tx, sessionId, 'prompt', digest);
    keep(tx, sessionId, 'prompt', digest, JSON.stringify(kept !== undefined && !sameHostPrompt(read(kept), prompt) ? null : prompt));
  }
  // Which turn each prompt opened or joined (`@@@turn-identity`): by receipt, every turn the same words were sent in,
  // in the order they were first kept; by each message id the agent numbered in the turn (the person's or its own), the
  // one turn.
  for (const { digest, native, link } of indexPromptTurns(turn)) {
    if (digest !== undefined) {
      const kept = readKept(tx, sessionId, 'turns', digest);
      const links = kept !== undefined ? JSON.parse(kept) as PromptTurn[] : [];
      if (!links.some(one => one.turn === link.turn && one.opened === link.opened)) keep(tx, sessionId, 'turns', digest, JSON.stringify([...links, link]));
    }
    if (native) keep(tx, sessionId, 'turn-id', native, JSON.stringify(link));
  }
  // The session context a prompt carried, to the agent session it was sent to: that session is not sent it again.
  for (const item of turn.items) {
    const sent = item.kind === 'message' && item.role === 'user' ? item._meta?.[SESSION_CONTEXT_SENT] as SessionContextSent | undefined : undefined;
    if (!sent?.digest || !sent.providerSessionId) continue;
    keep(tx, sessionId, 'context-sent', sent.providerSessionId, sent.digest);
  }
}

/** The turns a prompt with this receipt was sent in (`indexPromptTurns`), in the order they were kept; [] = none kept. */
export function promptTurnsByReceipt(sessionId: string, digest: string): PromptTurn[] {
  const kept = readKept(db, sessionId, 'turns', digest);
  return kept !== undefined ? JSON.parse(kept) as PromptTurn[] : [];
}

/** The turn holding the message the agent numbered `nativeId` (the person's or its own); undefined = none kept. */
export function promptTurnByNativeId(sessionId: string, nativeId: string): PromptTurn | undefined {
  const kept = readKept(db, sessionId, 'turn-id', nativeId);
  return kept !== undefined ? JSON.parse(kept) as PromptTurn : undefined;
}

/** The digest of the session context this agent session was last sent; undefined = none recorded. */
export function sessionContextSent(sessionId: string, providerSessionId: string): string | undefined {
  return readKept(db, sessionId, 'context-sent', providerSessionId);
}

/** The host original of a recorded prompt, by its receipt: undefined = no receipt, null = cannot be told. */
export function nativePromptReceipt(sessionId: string, digest: string): HostPrompt | null | undefined {
  const kept = readKept(db, sessionId, 'prompt', digest);
  return kept !== undefined ? read(kept) : undefined;
}

/** The host's words for a recorded prompt's native text: undefined = no receipt, null = cannot be told. */
export function nativePromptOriginal(sessionId: string, nativeText: string): string | null | undefined {
  const prompt = nativePromptReceipt(sessionId, nativePromptDigest(nativeText));
  return prompt === undefined || prompt === null ? prompt : prompt.text;
}
