import { sessionTurnSettledChannel } from '@shared/core/sessions/sessionEvents';
import { events } from '@renderer/lib/ipc';
import type { productEventReporter } from '@/lib/diagnostics/productEvents';

const MAX_AWAITED = 50;
/** Sessions created here whose first turn has not ended yet. In memory: an app closed before that has no result to tell. */
const awaited = new Map<string, ReturnType<typeof productEventReporter>>();
let off: (() => void) | null = null;

/** Called as an agent is being created on this computer: how its first turn ended is told once, from the host's own notice. */
export function awaitFirstTurn(sessionId: string, tell: ReturnType<typeof productEventReporter>): void {
  awaited.set(sessionId, tell);
  // One that never ran here (creation failed, or it runs on another machine) makes room for the next.
  if (awaited.size > MAX_AWAITED) awaited.delete(awaited.keys().next().value!);
  off ??= events.on(sessionTurnSettledChannel, ({ sessionId: ended, summary }) => {
    const tell = awaited.get(ended);
    if (!tell) return;
    awaited.delete(ended);
    tell({ event: 'agent_first_turn', ...summary });
    if (awaited.size > 0) return;
    off?.();
    off = null;
  });
}
