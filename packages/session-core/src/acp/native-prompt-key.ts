/** Where a user message carries the digest of the native prompt it was sent as. The key predates Codex receipts: stored Hermes rows already carry it. */
export const HOST_PROMPT_HASH = 'gugu.hermesNativePromptSha256';

/**
 * A prompt receipt's `_meta` key: the agent took this input but keeps no record of it (a Codex `/goal` command becomes
 * a thread goal, not a user message). The host keeps the person's message in its own journal, so it is still there once
 * the turn settles from the record, after a reload and after a restart.
 */
export const UNRECORDED_PROMPT = 'guguUnrecorded';

/**
 * A user message's `_meta` key: this prompt carried the session context (`pendingSessionContext`) to the agent session
 * `providerSessionId`, as the text whose digest is `digest`. The host keeps it with the prompt receipts, and the next
 * agent process of that session is not sent the same context again (`AcpRuntimeStartInput.sessionContextSent`).
 */
export const SESSION_CONTEXT_SENT = 'guguSessionContextSent';
export type SessionContextSent = { digest: string; providerSessionId: string };

/**
 * A user message's `_meta` key: this prompt carried the host's turn context (`SessionCell.setTurnContext`), as the text
 * whose digest is the value. That context is on the wire only, never a transcript row: the host learns from this which
 * turn carried what it handed over.
 */
export const TURN_CONTEXT_SENT = 'guguTurnContextSent';
