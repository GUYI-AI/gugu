import { toSerializedError } from '@gugu/session-shared/result';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import { ranFrom } from '@gugu/session-core/session-record/runtime-turn';
import type { TurnSettlement, TurnSummary } from '@shared/core/sessions/sessionEvents';

export function turnSummary(turn: TranscriptTurn, outcome: NonNullable<TranscriptTurn['outcome']>): TurnSummary {
  const from = ranFrom(turn);
  const reply = turn.items.find(item => item.kind === 'message' && item.role === 'assistant');
  const repliedAt = reply?.kind === 'message' ? reply.at : undefined;
  const reason = outcome.kind !== 'error' ? undefined
    : outcome.guguReason ? 'platform_refused' : outcome.signInRequired ? 'sign_in_required' : outcome.reason;
  return {
    result: outcome.kind === 'done' ? 'completed' : outcome.kind === 'cancelled' ? 'stopped' : 'failed',
    ...(reason ? { reason } : {}),
    ...(from !== undefined && repliedAt !== undefined ? { first_reply_ms: Math.max(0, repliedAt - from) } : {}),
    ...(from !== undefined && turn.endedAt !== undefined ? { duration_ms: Math.max(0, turn.endedAt - from) } : {}),
  };
}

/** The notification is downstream of the write, including failures; replay is not a new live settlement. */
export async function persistWithTurnSettlement(
  input: { sessionId: string; source: string; turn: TranscriptTurn },
  write: () => Promise<void>,
  publish: (receipt: TurnSettlement) => void,
): Promise<void> {
  const referenceId = input.turn.referenceId;
  const terminal = input.source !== 'replay' && input.turn.outcome && referenceId
    ? { sessionId: input.sessionId, referenceId, summary: turnSummary(input.turn, input.turn.outcome) } : null;
  try {
    await write();
  } catch (error) {
    if (terminal) publish({ ...terminal, status: 'failed', cause: toSerializedError(error) });
    throw error;
  }
  if (terminal) publish({ ...terminal, status: 'persisted' });
}
