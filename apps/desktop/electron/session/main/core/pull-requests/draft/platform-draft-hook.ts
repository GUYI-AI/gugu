// A session on a Gugu model drafts through the platform: the ticket and the gateway belong to the host bundle, so
// the host installs the call here (same shape as platform-model-catalog-hook.ts). The answer is a value, not a
// thrown class: the two bundles do not share class identities.
import type { PullRequestDraftError } from '@shared/core/pull-requests/pull-request-draft';

export type PlatformDraftRequest = {
  sessionId: string;
  /** The session's Gugu model; the host falls back to the naming model when it cannot be asked for plain text. */
  modelId: string;
  prompt: string;
  signal: AbortSignal;
};

export type PlatformDraftAnswer =
  | { ok: true; text: string; model: string }
  | { ok: false; error: PullRequestDraftError };

type PlatformDraftResolver = (request: PlatformDraftRequest) => Promise<PlatformDraftAnswer>;

let resolver: PlatformDraftResolver | null = null;

export function setPlatformDraftResolver(fn: PlatformDraftResolver | null): void {
  resolver = fn;
}

export function getPlatformDraftResolver(): PlatformDraftResolver | null {
  return resolver;
}
