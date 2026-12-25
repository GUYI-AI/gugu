import type { CustomModelRef } from '@gugu/session-core/models/custom-model';

// @@@connection-drift - an engine fixes its route to a saved connection (protocol, route, format converter) when it
// starts. The key and the upstream address are read on every request, so only a change of that route needs a new
// process. A save or removal judges it then (custom-models.ts); a delivery only looks the answer up here. The delivery
// never refuses anything itself: the new start reads the session's model as it is by then, and says why if it cannot.

export const connectionLaunches = new Map<string, { providerId: string; ref: CustomModelRef; route: string; stale?: boolean }>();

/** Asked before any byte reaches the engine: the lost-channel answer restarts it and hands this row over once. */
export function connectionDriftAdmission(sessionId: string) {
  if (!connectionLaunches.get(sessionId)?.stale) return null;
  // Once per change: the new start records the new route, and a start that fails does not restart again.
  connectionLaunches.delete(sessionId);
  return { result: 'channel-lost' as const, cause: { name: 'ConnectionChanged', message: 'The model connection changed' } };
}
