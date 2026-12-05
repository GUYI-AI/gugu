import type { AcpSendPromptError, AcpTranscriptParser, NormalizedEvent, QueuedPrompt, TranscriptTurnOutcome } from '@gugu/session-core/acp';
import { acpErr, TURN_RESUMES } from '@gugu/session-core/acp';
import { ok, type Result } from '@gugu/session-shared';
import type { SessionPromptResult } from './cell-deps';

export type PromptResult = Result<SessionPromptResult, AcpSendPromptError>;

/** Owned teardown, not a provider-authored failure. Retains the cancelled request's identity. */
export function cancelledPromptResult(sessionId: string, requestId?: string): PromptResult {
  return acpErr.promptFailed({ name: 'AcpPromptCancelled', code: 'CANCELLED', message: 'ACP session stopped',
    data: { reason: 'session-stop', sessionId, ...(requestId ? { requestId } : {}) } });
}

/** What a settled turn tells whoever waits on its prompt; a `resumed` one asks the host to continue it. */
export function settledTurnResult(outcome: TranscriptTurnOutcome, cancelled?: () => PromptResult): PromptResult {
  if (outcome.kind === 'error') return acpErr.promptFailed({ name: 'ForegroundError', message: outcome.detail ?? outcome.reason ?? 'Foreground failed' });
  if (outcome.kind === 'cancelled' && outcome.reason === 'resumed') {
    return acpErr.promptFailed({ name: 'TurnResumes', code: TURN_RESUMES, message: 'The sign-in under the turn expired; it continues on the renewed one' });
  }
  return outcome.kind === 'cancelled' && cancelled ? cancelled() : ok({ queued: false });
}

/** A dispatch is admitted independently of the foreground cycle that owns its native echo. */
export type PromptRequest = {
  messageId: string;
  prompt: QueuedPrompt;
  steered: boolean;
  cycle: Promise<PromptResult> | null;
  submitted: Extract<NormalizedEvent, { kind: 'message' }>;
  accepted: boolean;
  dispatched: boolean;
  completion: ReturnType<typeof Promise.withResolvers<PromptResult>>;
};

export function acceptPromptMessage(request: PromptRequest, messageId: string,
  push: (event: NormalizedEvent) => void, providerId: string,
  echo?: Extract<NormalizedEvent, { kind: 'message' }>): void {
  if (!echo) throw new Error(`ACP provider '${providerId}' returned an accepted receipt before its user echo (${messageId})`);
  request.accepted = true;
  push(echo);
}

export function settleAcceptedRequests(requests: Map<string, PromptRequest>, transcript: AcpTranscriptParser,
  cancelled?: (requestId: string) => PromptResult): void {
  for (const [id, request] of requests) {
    if (!request.accepted) continue;
    const owner = transcript.entityOwner({ ...request.submitted, messageId: request.messageId });
    if (!owner?.outcome) continue;
    request.completion.resolve(settledTurnResult(owner.outcome, cancelled && (() => cancelled(id))));
    requests.delete(id);
  }
}
