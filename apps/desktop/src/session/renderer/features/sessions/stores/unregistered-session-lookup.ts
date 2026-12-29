let unregistered: (sessionId: string) => boolean = () => false;

/** Whether this page is still creating the session, so its host has no row of it yet. session-selectors binds it (observed). */
export function bindUnregisteredSessionLookup(is: (sessionId: string) => boolean): void {
  unregistered = is;
}

export function isUnregisteredSession(sessionId: string): boolean {
  return unregistered(sessionId);
}
