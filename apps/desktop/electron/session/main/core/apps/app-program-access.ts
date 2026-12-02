import { anySignal } from '@gugu/core/shared/anySignal';
import { registerAppSessionCall } from '../sessions/app-session-calls';

/** App revocation and a task's current calls are independent authorization scopes. */
const active = new Map<string, Set<AbortController>>();

function registerAccess(appId: string, parent?: AbortSignal, sessionId?: string) {
  const controller = new AbortController();
  const own = active.get(appId) ?? new Set<AbortController>();
  own.add(controller);
  active.set(appId, own);
  const session = sessionId ? registerAppSessionCall(sessionId) : undefined;
  return {
    signal: anySignal([parent, controller.signal, session?.signal]),
    revoked: controller.signal,
    release() {
      own.delete(controller);
      if (own.size === 0 && active.get(appId) === own) active.delete(appId);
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
