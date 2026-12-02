import { anySignal } from '@gugu/core/shared/anySignal';
import { createAppCallRegistry, registerAppSessionCall } from '../sessions/app-session-calls';

/** App revocation and a task's current calls are independent authorization scopes. */
const appCalls = createAppCallRegistry();

function registerAccess(appId: string, parent?: AbortSignal, sessionId?: string) {
  const own = appCalls.register(appId);
  const session = sessionId ? registerAppSessionCall(sessionId) : undefined;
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
