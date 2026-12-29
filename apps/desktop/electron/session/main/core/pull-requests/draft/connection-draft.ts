import { completeWithConnection, type ConnectionTarget } from '@main/core/agents/connection-completion';
import { log } from '@main/lib/logger';
import type { PullRequestDraftError } from '@shared/core/pull-requests/pull-request-draft';

export type ConnectionDraftAnswer = { ok: true; text: string } | { ok: false; error: PullRequestDraftError };

/**
 * A session on the person's own API connection: one request to that connection, for that model, so the changes go
 * nowhere but where the session's chat already goes.
 */
export async function draftWithConnection(input: {
  connection: ConnectionTarget;
  model: string;
  prompt: string;
  signal: AbortSignal;
}): Promise<ConnectionDraftAnswer> {
  const { connection, model, prompt, signal } = input;
  const answer = await completeWithConnection(connection, { model, prompt }, signal);
  if (!answer.ok) {
    log.warn('pr draft: the connection refused the request', { protocol: connection.protocol, model, status: answer.status });
    return { ok: false, error: { type: 'connection_failed' } };
  }
  return answer.text ? { ok: true, text: answer.text } : { ok: false, error: { type: 'unusable' } };
}
