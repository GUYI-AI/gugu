import { anySignal } from '@gugu/core/shared/anySignal';
import type { GitBranchChanges } from '@gugu/session-core/git';
import { runtimeModelId } from '@gugu/session-core/models/custom-model';
import { err, ok, type Result } from '@gugu/session-shared';
import { worktreeOf } from '@main/core/git/worktree/mutations';
import { resolveCustomModel } from '@main/core/agents/custom-models';
import { getSessions } from '@main/core/sessions/getSessions';
import { sessionPlatformModel } from '@main/core/sessions/platform-model-selection';
import { log } from '@main/lib/logger';
import type {
  DraftPullRequestParams,
  PullRequestDraft,
  PullRequestDraftError,
} from '@shared/core/pull-requests/pull-request-draft';
import { draftWithConnection } from './connection-draft';
import { buildDraftPrompt, parseDraftAnswer } from './draft-prompt';
import { draftWithHarness, textOnlyHarness } from './harness-draft';
import { getPlatformDraftResolver } from './platform-draft-hook';

/** A harness may have to start a CLI and think; past this it is given up and its process stopped. */
const DRAFT_TIMEOUT_MS = 150_000;

const running = new Map<string, AbortController>();

export function cancelDraft(requestId: string): void {
  running.get(requestId)?.abort(new Error('cancelled'));
}

async function sessionRow(sessionId: string) {
  const session = (await getSessions({ includeArchived: true })).find((row) => row.id === sessionId);
  if (!session) throw new Error(`pr draft: no session ${sessionId}`);
  return session;
}

/** Whether anything can write for this session, so "Generate" is offered only where `draftPullRequest` has a way. */
export async function canDraftPullRequest(sessionId: string): Promise<boolean> {
  if (await sessionPlatformModel(sessionId)) return true;
  const session = await sessionRow(sessionId);
  if (session.customModel) return Boolean(session.customModel.modelId);
  return textOnlyHarness(session.providerId) !== null;
}

export async function draftPullRequest(
  projectId: string,
  workspaceId: string,
  { sessionId, base, requestId }: DraftPullRequestParams,
): Promise<Result<PullRequestDraft, PullRequestDraftError>> {
  const cancel = new AbortController();
  const timeout = AbortSignal.timeout(DRAFT_TIMEOUT_MS);
  const signal = anySignal([cancel.signal, timeout]);
  running.set(requestId, cancel);
  const startedAt = Date.now();
  try {
    let changes: GitBranchChanges;
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'git' });
      changes = await worktree.getBranchChanges(base);
    } catch (error) {
      log.warn('pr draft: reading the branch changes failed', { projectId, workspaceId, error });
      return err({ type: 'git' });
    }
    if (!changes.commits.trim()) return err({ type: 'no_changes' });
    signal.throwIfAborted();

    const session = await sessionRow(sessionId);
    const prompt = buildDraftPrompt(changes);
    const platform = await sessionPlatformModel(sessionId);
    const connection = platform ? null : await resolveCustomModel(session.providerId, sessionId);
    let answer: { text: string; drafter: PullRequestDraft['drafter'] };
    if (platform) {
      const resolver = getPlatformDraftResolver();
      if (!resolver) return err({ type: 'platform_failed' });
      const result = await resolver({ sessionId, modelId: platform.modelId, prompt, signal });
      signal.throwIfAborted();
      if (!result.ok) return err(result.error);
      answer = { text: result.text, drafter: { providerId: null, model: result.model } };
    } else if (connection?.models[0]) {
      const model = connection.models[0];
      const result = await draftWithConnection({ connection, model, prompt, signal });
      if (!result.ok) return err(result.error);
      answer = { text: result.text, drafter: { providerId: null, connection: connection.name, model } };
    } else if (connection) {
      // A connection that names no model leaves it to the harness, and then where the changes go is not known.
      return err({ type: 'unsupported_harness' });
    } else {
      const result = await draftWithHarness({
        providerId: session.providerId,
        sessionId,
        model: runtimeModelId(session.model) ?? undefined,
        prompt,
        signal,
      });
      if (!result.ok) return err(result.error);
      answer = { text: result.text, drafter: { providerId: session.providerId, model: result.model } };
    }

    const parsed = parseDraftAnswer(answer.text);
    if (!parsed) return err({ type: 'unusable' });
    log.info('pr draft: written', { sessionId, ...answer.drafter, elapsedMs: Date.now() - startedAt, cut: changes.cut });
    return ok({ ...parsed, drafter: answer.drafter, cut: changes.cut });
  } catch (error) {
    if (cancel.signal.aborted) return err({ type: 'cancelled' });
    if (timeout.aborted) return err({ type: 'timeout' });
    log.error('pr draft failed', { projectId, sessionId, error });
    return err({ type: 'harness_failed' });
  } finally {
    running.delete(requestId);
  }
}
