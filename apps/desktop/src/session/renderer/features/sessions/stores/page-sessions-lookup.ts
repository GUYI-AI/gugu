import type { PageSessionsStore } from '@renderer/features/sessions/page-sessions-store';

let pageSessionsOf: (sessionId: string) => PageSessionsStore | undefined = () => undefined;

/**
 * session-selectors reads a session's conversation table through this hook instead of importing session-registry:
 * that import closed the cycle session-registry -> page-sessions-store -> open-file-in-file-editor -> session-selectors.
 * session-registry binds it when it loads (as terminal-registry binds terminal-lookup.ts). Unbound means
 * session-registry never loaded, so nothing was ever acquired: `undefined`, what the empty registry answers.
 */
export function bindPageSessionsLookup(get: (sessionId: string) => PageSessionsStore | undefined): void {
  pageSessionsOf = get;
}

export function lookupPageSessions(sessionId: string): PageSessionsStore | undefined {
  return pageSessionsOf(sessionId);
}
