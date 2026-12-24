import type { GitObjectRef } from '@gugu/session-core/git';

/** A pull request's title and description, written by the session's own model for the branch's changes. */
export type PullRequestDraft = {
  title: string;
  body: string;
  /** Who wrote it: the harness (null = a Gugu model, asked directly) and the model, when it is known. */
  drafter: { providerId: string | null; model: string | null };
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
  | 'platform_signed_out'
  | 'platform_no_model'
  | 'platform_refused'
  | 'platform_failed'
  | 'timeout'
  | 'cancelled'
  | 'unusable';

export type PullRequestDraftError = {
  type: PullRequestDraftFailure;
  /** What git, the harness or the gateway said, shown with the reason. */
  message?: string;
};

export type DraftPullRequestParams = { sessionId: string; base: GitObjectRef; requestId: string };
