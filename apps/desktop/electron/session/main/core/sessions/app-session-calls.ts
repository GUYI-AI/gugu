const sessionCalls = new Map<string, Set<AbortController>>();

// Register the host-bound session, never a tool argument, before discovery, lookup or startup can await.
export function registerAppSessionCall(sessionId: string) {
  const controller = new AbortController();
  const calls = sessionCalls.get(sessionId) ?? new Set<AbortController>();
  sessionCalls.set(sessionId, calls.add(controller));
  return {
    signal: controller.signal,
    release() {
      calls.delete(controller);
      if (calls.size === 0 && sessionCalls.get(sessionId) === calls) sessionCalls.delete(sessionId);
    },
  };
}

/**
 * Detach the current batch before aborting: callbacks or a newer turn may admit calls immediately.
 * Late cleanup belongs to the captured set. Stopping a task does not revoke the App,
 * terminate its shared process, or cancel a person's UI.
 */
export function cancelAppSessionCalls(sessionId: string): void {
  const calls = sessionCalls.get(sessionId);
  sessionCalls.delete(sessionId);
  for (const controller of calls ?? []) {
    controller.abort(new DOMException('The calling task was stopped', 'AbortError'));
  }
}
