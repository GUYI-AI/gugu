import { eventEngine, eventFailure } from '../../../../../shared/product-events';
import { agentFailureReason } from '@gugu/core/shared/agentQuotaReason';
import { guguReasonInText } from '@gugu/session-core/session-record/contract';
import { sessionLifeViewChannel, sessionTurnSettledChannel } from '@shared/core/sessions/sessionEvents';
import { events } from '@renderer/lib/ipc';
import type { productEventReporter } from '@/lib/diagnostics/productEvents';

const MAX_AWAITED = 50;
/** Sessions created here whose first turn has not ended yet. In memory: an app closed before that has no result to tell. */
const awaited = new Map<string, { tell: ReturnType<typeof productEventReporter>; startSettled?: true; engine?: string }>();
// Only sessions whose first turn we saw succeed. Keep the account-bound reporter, never the result text.
const active = new Map<string, { tell: ReturnType<typeof productEventReporter>; engine: string }>();
let off: (() => void)[] = [];

/**
 * Called as an agent is being created on this computer. Its first start that failed and how its first turn ended are each
 * told once, from the host's own notices: one that failed and then started by itself tells both.
 */
export function awaitFirstTurn(sessionId: string, tell: ReturnType<typeof productEventReporter>, engine?: string | null): void {
  active.delete(sessionId);
  awaited.set(sessionId, { tell, ...(engine ? { engine: eventEngine(engine) } : {}) });
  // One that never ran here (creation failed, or it runs on another machine) makes room for the next.
  if (awaited.size > MAX_AWAITED) awaited.delete(awaited.keys().next().value!);
  if (off.length > 0) return;
  off = [
    events.on(sessionLifeViewChannel, ({ sessionId: id, kind, failure }) => {
      const session = awaited.get(id);
      // Without a stage it is not a start that failed: a sign-out, or a fault later on. Once ready, the start is settled.
      if (!session || session.startSettled || (kind !== 'ready' && !failure?.at)) return;
      session.startSettled = true;
      if (!failure?.at) return;
      const reason = guguReasonInText(failure.message) ?? agentFailureReason(failure.message) ?? 'generic';
      session.tell({ event: 'agent_start_failed', reason });
    }),
    events.on(sessionTurnSettledChannel, ({ sessionId: ended, summary }) => {
      const session = awaited.get(ended);
      if (!session) {
        const later = active.get(ended);
        if (later && summary.result === 'failed') later.tell({ event: 'agent_later_failed', engine: later.engine, reason: eventFailure(summary.reason) });
        return;
      }
      awaited.delete(ended);
      if (session.engine && summary.result === 'completed') {
        active.set(ended, { tell: session.tell, engine: session.engine });
        if (active.size > MAX_AWAITED) active.delete(active.keys().next().value!);
      }
      session.tell({ event: 'agent_first_turn', ...summary });
      if (awaited.size > 0 || active.size > 0) return;
      for (const stop of off) stop();
      off = [];
    }),
  ];
}
