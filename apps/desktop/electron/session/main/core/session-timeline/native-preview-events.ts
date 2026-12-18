/** Preview invalidation carries identity only; it never attaches the full live session model. */
import { subscribeSet } from '@gugu/core/shared/subscribeSet';
const listeners = new Set<(sessionId?: string) => void>();

export function onNativeMessagePreviewChanged(listener: (sessionId?: string) => void): () => void {
  return subscribeSet(listeners, listener);
}

export function publishNativeMessagePreviewChanged(sessionId?: string): void {
  for (const listener of listeners) listener(sessionId);
}
