import type { ProviderPermissionModeMap } from '@gugu/session-core/acp/models/permissions';

/**
 * Codex offers three tiers, as Orca does: Ask (`read-only`), Approve for me (`ai-review`), Full access. It has no
 * edits-only tier; a session that recorded `edit` resolves down to Ask.
 */
export const CODEX_PERMISSION_MODES = {
  'read-only': { id: ':read-only' },
  'ai-review': { id: 'auto-review' },
  'full-access': { id: ':danger-full-access' },
} satisfies ProviderPermissionModeMap;

export type CodexPermissionMode = 'read-only' | 'ai-review' | 'full-access';

/** The built-in profile Approve for me runs in: Codex's workspace sandbox, with its reviewer answering. */
export const CODEX_AI_REVIEW_PROFILE = ':workspace';

export const CODEX_AUTONOMY_BY_MODE: Record<
  CodexPermissionMode,
  { approvalsReviewer: 'user' | 'auto_review'; approvalPolicy: 'never' | 'on-request'; sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access' }
> = {
  // Ask: a read-only sandbox, and Codex asks the person before anything beyond it (on-request) —
  // never a silent `operation not permitted` refusal.
  'read-only': { approvalsReviewer: 'user', approvalPolicy: 'on-request', sandboxMode: 'read-only' },
  'ai-review': { approvalsReviewer: 'auto_review', approvalPolicy: 'on-request', sandboxMode: 'workspace-write' },
  'full-access': { approvalsReviewer: 'user', approvalPolicy: 'never', sandboxMode: 'danger-full-access' },
};
