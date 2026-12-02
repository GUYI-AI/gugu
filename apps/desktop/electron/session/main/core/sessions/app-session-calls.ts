/** Each scoped registry detaches its old calls before aborting. Cleanup always belongs to the captured set. */
export function createAppCallRegistry() {
  const active = new Map<string, Set<AbortController>>();
  return {
    register(id: string) {
      const controller = new AbortController();
      const calls = active.get(id) ?? new Set<AbortController>();
      active.set(id, calls.add(controller));
      return {
        signal: controller.signal,
        release() {
          calls.delete(controller);
          if (calls.size === 0 && active.get(id) === calls) active.delete(id);
        },
      };
    },
    abort(id: string, reason: () => Error) {
      const calls = active.get(id);
      active.delete(id);
      // Abort listeners or a newer turn can register immediately in a fresh set.
      for (const call of calls ?? []) call.abort(reason());
    },
  };
}

const sessionCalls = createAppCallRegistry();

// Register the host-bound session, never a tool argument, before discovery, lookup or startup can await.
export const registerAppSessionCall = sessionCalls.register;

/** Stopping a task does not revoke the App, terminate its shared process, or cancel a person's UI. */
export function cancelAppSessionCalls(sessionId: string): void {
  sessionCalls.abort(sessionId, () => new DOMException('The calling task was stopped', 'AbortError'));
}
