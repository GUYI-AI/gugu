import type { GitObjectRef } from '@gugu/session-core/git';

/** A pull request's title and description, written by the session's own model for the branch's changes. */
export type PullRequestDraft = {
  title: string;
  body: string;
  /**
   * Who wrote it: the harness, or with `providerId` null the person's own API connection (`connection`, its name) or a
   * Gugu model; and the model, when it is known.
   */
  drafter: { providerId: string | null; connection?: string; model: string | null };
  /** Parts of the changes that were too long: the model saw only their beginning. */
  cut: Array<'commits' | 'files' | 'diff'>;
};

export type PullRequestDraftFailure =
  | 'no_changes'
  | 'git'
  | 'unsupported_harness'
  | 'harness_start'
  | 'harness_tool'
  | 'harness_failed'
  | 'model_unavailable'
  | 'connection_failed'
  | 'platform_signed_out'
  | 'platform_no_model'
  | 'platform_refused'
  | 'platform_failed'
  | 'timeout'
  | 'cancelled'
  | 'unusable';

/** Which step failed. What git, the harness or the gateway said goes to the log, not to the person. */
export type PullRequestDraftError = { type: PullRequestDraftFailure };

export type DraftPullRequestParams = { sessionId: string; base: GitObjectRef; requestId: string };
