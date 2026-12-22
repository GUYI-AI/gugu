import { sessionTurnSettledChannel } from '@shared/core/sessions/sessionEvents';
import { events } from '@renderer/lib/ipc';
import { reportProductEvent } from '@/lib/diagnostics/productEvents';

const MAX_AWAITED = 50;
/** Sessions created here whose first turn has not ended yet. In memory: an app closed before that has no result to tell. */
const awaited = new Set<string>();
let off: (() => void) | null = null;

/** Called as an agent is being created on this computer: how its first turn ended is told once, from the host's own notice. */
export function awaitFirstTurn(sessionId: string): void {
  awaited.add(sessionId);
  // One that never ran here (creation failed, or it runs on another machine) makes room for the next.
  if (awaited.size > MAX_AWAITED) awaited.delete(awaited.values().next().value!);
  off ??= events.on(sessionTurnSettledChannel, ({ sessionId: ended, summary }) => {
    // An account's process of an earlier version says no summary.
    if (!summary || !awaited.delete(ended)) return;
    reportProductEvent({ event: 'agent_first_turn', ...summary });
    if (awaited.size > 0) return;
    off?.();
    off = null;
  });
}
