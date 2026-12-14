import type { HostPrompt, PromptTurn } from '@gugu/session-core/acp/native-prompt';

/**
 * Where the host keeps a session's prompt receipts in its `kv` table (`native-prompt-receipts.ts`), and how they read:
 * here without the database, so the fold thread reads them through its own connection (`fold-worker.ts`).
 */
export const receiptKey = (sessionId: string, digest: string) => `native-prompt:${sessionId}:${digest}`;
export const turnKey = (sessionId: string, digest: string) => `native-prompt-turn:${sessionId}:${digest}`;
export const nativeTurnKey = (sessionId: string, nativeId: string) => `native-prompt-turn-id:${sessionId}:${nativeId}`;

/** Receipts kept before files were kept with them hold the words alone. */
export const readReceipt = (value: string): HostPrompt | null => {
  const kept = JSON.parse(value) as string | HostPrompt | null;
  return typeof kept === 'string' ? { text: kept } : kept;
};

/** A session's receipts as a fold reads them (`TurnFoldDeps.hostPrompts`, `promptTurns`), from `get` (a `kv` value by key). */
export function receiptReaders(sessionId: string, get: (key: string) => string | undefined) {
  return {
    hostPrompts: (digest: string): HostPrompt | null | undefined => {
      const kept = get(receiptKey(sessionId, digest));
      return kept === undefined ? undefined : readReceipt(kept);
    },
    promptTurns: {
      byReceipt: (digest: string): PromptTurn[] => { const kept = get(turnKey(sessionId, digest)); return kept ? JSON.parse(kept) as PromptTurn[] : []; },
      byNativeId: (nativeId: string): PromptTurn | undefined => { const kept = get(nativeTurnKey(sessionId, nativeId)); return kept ? JSON.parse(kept) as PromptTurn : undefined; },
    },
  };
}
