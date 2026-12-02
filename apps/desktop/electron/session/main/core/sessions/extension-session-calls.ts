const sessionCalls = new Map<string, Set<AbortController>>();

/** Register synchronously for the task stamped by the host before tool discovery or startup. */
export function registerExtensionSessionCall(sessionId: string) {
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

/** Detach this task's current calls before aborting so the next turn starts with its own set. */
export function cancelExtensionSessionCalls(sessionId: string): void {
  const calls = sessionCalls.get(sessionId);
  sessionCalls.delete(sessionId);
  for (const controller of calls ?? []) {
    controller.abort(new DOMException('The calling task was stopped', 'AbortError'));
  }
}
