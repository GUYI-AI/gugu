import type { TerminalManagerStore } from '@renderer/features/sessions/terminals/terminal-manager';

let terminalsOf: (sessionId: string) => TerminalManagerStore | undefined = () => undefined;

/**
 * session-selectors reads a session's terminals through this hook instead of importing terminal-registry: that import
 * closed the cycle terminal-registry -> terminal-manager -> open-file-in-file-editor -> session-selectors.
 * terminal-registry binds it when it loads, as it binds the local workspace backend's terminals. Unbound means
 * terminal-registry never loaded, so nothing was ever acquired: `undefined`, what the empty registry answers.
 */
export function bindTerminalLookup(get: (sessionId: string) => TerminalManagerStore | undefined): void {
  terminalsOf = get;
}

export function lookupTerminals(sessionId: string): TerminalManagerStore | undefined {
  return terminalsOf(sessionId);
}
