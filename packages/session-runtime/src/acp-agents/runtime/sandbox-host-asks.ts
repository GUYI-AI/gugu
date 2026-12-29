import { randomUUID } from 'node:crypto';

/** The questions sandboxed sessions have about hosts, waiting for the host process to answer. */
export function createSandboxHostAsks(emit: (event: { sessionId: string; requestId: string; host: string | null }) => void) {
  const waiting = new Map<string, (allow: boolean) => void>();
  return {
    ask(sessionId: string, host: string, signal: AbortSignal): Promise<boolean> {
      const requestId = randomUUID();
      return new Promise((resolve) => {
        const answer = (allow: boolean) => {
          signal.removeEventListener('abort', gone);
          waiting.delete(requestId);
          resolve(allow);
        };
        const gone = () => {
          emit({ sessionId, requestId, host: null });
          answer(false);
        };
        waiting.set(requestId, answer);
        signal.addEventListener('abort', gone, { once: true });
        emit({ sessionId, requestId, host });
      });
    },
    answer({ requestId, allow }: { requestId: string; allow: boolean }): void {
      waiting.get(requestId)?.(allow);
    },
  };
}
