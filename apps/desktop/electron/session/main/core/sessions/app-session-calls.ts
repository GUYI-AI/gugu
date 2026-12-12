import { anySignal } from '@gugu/core/shared/anySignal';

/** Each scoped registry detaches its old calls before aborting. Cleanup always belongs to the captured set. */
function createAppCallRegistry() {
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
    /** The calls registered now, aborted later by the returned function; calls registered after it are not in it. */
    snapshot(id: string, reason: () => Error) {
      const calls = [...active.get(id) ?? []];
      return () => { for (const call of calls) call.abort(reason()); };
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

/** Stopping a task does not revoke the App, terminate its shared process, or cancel a person's UI. */
export function cancelAppSessionCalls(sessionId: string): void {
  sessionCalls.abort(sessionId, () => new DOMException('The calling task was stopped', 'AbortError'));
}

/** The session's calls now, stopped by the returned function once their turn is known to be the one stopped. */
export function snapshotAppSessionCalls(sessionId: string): () => void {
  return sessionCalls.snapshot(sessionId, () => new DOMException('The calling task was stopped', 'AbortError'));
}

/** App revocation and a task's current calls are independent authorization scopes. */
const appCalls = createAppCallRegistry();

function registerAccess(appId: string, parent?: AbortSignal, sessionId?: string) {
  const own = appCalls.register(appId);
  // Register the host-bound session, never a tool argument, before discovery, lookup or startup can await.
  const session = sessionId ? sessionCalls.register(sessionId) : undefined;
  return {
    signal: anySignal([parent, own.signal, session?.signal]),
    revoked: own.signal,
    release() {
      own.release();
      session?.release();
    },
  };
}

/** Open after checking current grants. Also usable by page/input resources; release when the resource closes. */
export function openAppProgramAccess(appId: string, parent?: AbortSignal, sessionId?: string): {
  signal: AbortSignal;
  release(): void;
} {
  const { signal, release } = registerAccess(appId, parent, sessionId);
  return { signal, release };
}

/** Invalidates only resources already admitted; a re-enabled App receives a fresh scope. Synchronous. */
export function revokeAppProgramAccess(appId: string): void {
  appCalls.abort(appId, () => Object.assign(new Error('App program access was revoked'), { code: 'denied' }));
}

/** Register before any preparation or startup, so revocation cannot be lost while waiting for either. */
export async function withAppProgramAccess<T>(appId: string, parent: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>, sessionId?: string): Promise<T> {
  const access = registerAccess(appId, parent, sessionId);
  const { signal, revoked } = access;
  let abort!: () => void;
  try {
    signal.throwIfAborted();
    const cancelled = new Promise<never>((_resolve, reject) => {
      // A single call still waits for use() to release its handed authority (F106).
      // App revocation also closes the complete program surface synchronously, so only it may return early.
      abort = () => reject(revoked.reason);
      revoked.addEventListener('abort', abort, { once: true });
    });
    const result = await Promise.race([work(signal), cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    if (abort) revoked.removeEventListener('abort', abort);
    access.release();
  }
}
