import { anySignal } from '@gugu/core/shared/anySignal';

/** App revocation and a task's current calls are independent authorization scopes. */
const active = new Map<string, Set<AbortController>>();
const sessionCalls = new Map<string, Set<AbortController>>();

function registerAccess(appId: string, parent?: AbortSignal, sessionId?: string) {
  const controller = new AbortController();
  const own = active.get(appId) ?? new Set<AbortController>();
  own.add(controller);
  active.set(appId, own);
  // The session comes from the host's caller binding, never a tool argument. Register
  // synchronously, before tool discovery, caller lookup or program startup can await.
  const session = sessionId ? sessionCalls.get(sessionId) ?? new Set<AbortController>() : undefined;
  const sessionCreateController = session ? new AbortController() : undefined;
  if (session && sessionCreateController && sessionId) {
    session.add(sessionCreateController);
    sessionCalls.set(sessionId, session);
  }
  return {
    signal: anySignal([parent, controller.signal, sessionCreateController?.signal]),
    revoked: controller.signal,
    release() {
      own.delete(controller);
      if (own.size === 0 && active.get(appId) === own) active.delete(appId);
      if (sessionCreateController) session?.delete(sessionCreateController);
      if (session && sessionId && session.size === 0 && sessionCalls.get(sessionId) === session) sessionCalls.delete(sessionId);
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

/**
 * Stop the calls admitted for this task before this synchronous boundary. Remove the
 * batch before aborting: callbacks and a newer turn may admit new calls immediately.
 * Late cleanup belongs to the captured set and cannot detach or cancel that new turn.
 * This does not revoke the App, terminate its shared process, or cancel a person's UI.
 */
export function cancelAppSessionCalls(sessionId: string): void {
  const calls = sessionCalls.get(sessionId);
  sessionCalls.delete(sessionId);
  for (const controller of calls ?? []) {
    controller.abort(new DOMException('The calling task was stopped', 'AbortError'));
  }
}

/** Invalidates only resources already admitted; a re-enabled App receives a fresh scope. Synchronous. */
export function revokeAppProgramAccess(appId: string): void {
  const own = active.get(appId);
  active.delete(appId);
  for (const controller of own ?? []) {
    controller.abort(Object.assign(new Error('App program access was revoked'), { code: 'denied' }));
  }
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
