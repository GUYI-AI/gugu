import type Database from 'better-sqlite3';
import type { HostPrompt, PromptTurn } from '@gugu/session-core/acp/native-prompt';

/** Receipts kept before files were kept with them hold the words alone. */
export const readReceipt = (value: string): HostPrompt | null => {
  const kept = JSON.parse(value) as string | HostPrompt | null;
  return typeof kept === 'string' ? { text: kept } : kept;
};

/**
 * The main and fold processes read the same three receipt kinds, each through its own database connection.
 * The caller binds the session ID. Keys are opaque, including native IDs containing colons.
 */
export function receiptReaders(get: (kind: 'prompt' | 'turns' | 'turn-id', key: string) => string | undefined) {
  return {
    hostPrompts: (digest: string): HostPrompt | null | undefined => {
      const kept = get('prompt', digest);
      return kept === undefined ? undefined : readReceipt(kept);
    },
    promptTurns: {
      byReceipt: (digest: string): PromptTurn[] => { const kept = get('turns', digest); return kept ? JSON.parse(kept) as PromptTurn[] : []; },
      byNativeId: (nativeId: string): PromptTurn | undefined => { const kept = get('turn-id', nativeId); return kept ? JSON.parse(kept) as PromptTurn : undefined; },
    },
  };
}

/** The fold worker keeps one statement on its own read-only connection, not the main thread's database. */
export function prepareFoldReceipts(source: Database.Database) {
  const kept = source.prepare<[string, string, string], { value: string }>(
    'SELECT value FROM session_prompt_receipts WHERE session_id = ? AND kind = ? AND key = ?',
  );
  return (sessionId: string) => receiptReaders((kind, key) => kept.get(sessionId, kind, key)?.value);
}
