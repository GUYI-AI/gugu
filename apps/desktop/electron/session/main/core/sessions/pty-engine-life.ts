/**
 * Which terminal engines Life runs, and how each one ended. The terminal leg claims its session before it spawns and
 * releases it at teardown; while claimed, the provider decides no restarts and keeps no outbox for it, and its engine
 * ending is told here (once per ended engine, never for a stop the provider was asked for).
 */
export type PtyEngineExit = { readonly cause: Error; readonly code: number | null; readonly signal: string | null };

const claimed = new Map<string, Set<(exit: PtyEngineExit) => void>>();

export function claimPtyEngine(sessionId: string): void {
  if (!claimed.has(sessionId)) claimed.set(sessionId, new Set());
}

export function releasePtyEngine(sessionId: string): void {
  claimed.delete(sessionId);
}

export function lifeRunsPtyEngine(sessionId: string): boolean {
  return claimed.has(sessionId);
}

export function onPtyEngineExit(sessionId: string, cb: (exit: PtyEngineExit) => void): () => void {
  const listeners = claimed.get(sessionId);
  if (!listeners) throw new Error(`terminal engine ${sessionId} is not run by session-life`);
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function ptyEngineExited(sessionId: string, exit: PtyEngineExit): void {
  for (const listener of [...claimed.get(sessionId) ?? []]) listener(exit);
}
