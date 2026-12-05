import { acpAgentStatusBridge } from '@main/core/acp/agent-status-bridge';
import { CLAUDE_TURN_BUDGET_MS, nativeClaudeAccess, onClaudeSessionTokenIssued } from '@main/core/agents/claude-native-auth-source';
import { log } from '@main/lib/logger';
import { loginShellEnv } from '@main/utils/userEnv';
import { sessionLife } from './session-life';
import { liveSessions } from './subscription-migration';

/**
 * A Claude process holds the token it started with for its whole life (`CLAUDE_CODE_OAUTH_TOKEN` is read once). So a
 * session that references the person's sign-in is moved to a fresh token between turns: when a turn ends (and on a
 * slow timer for idle sessions) any idle session whose token would not outlast another turn is renewed in the
 * person's root and rotated, so its next message starts a new process that resumes the same conversation. A busy
 * session is never interrupted; the provider's own 401 handling stays as the fallback, not the path.
 */
const CHECK_INTERVAL_MS = 60_000;
const spawned = new Map<string, { expiresAt: number; unwatch: () => void }>();
let timer: ReturnType<typeof setInterval> | null = null;
let checking: Promise<void> | null = null;

/** Called when a Claude process is started on a referenced token. */
function recordClaudeSessionToken(sessionId: string, expiresAt: number | undefined): void {
  spawned.get(sessionId)?.unwatch();
  if (expiresAt === undefined) { spawned.delete(sessionId); return; }
  const unwatch = acpAgentStatusBridge.watch(sessionId, () => { void checkClaudeSessionTokens(); });
  spawned.set(sessionId, { expiresAt, unwatch });
  timer ??= setInterval(() => { void checkClaudeSessionTokens(); }, CHECK_INTERVAL_MS);
  timer.unref?.();
}

function forget(sessionId: string): void {
  spawned.get(sessionId)?.unwatch();
  spawned.delete(sessionId);
  if (!spawned.size && timer) { clearInterval(timer); timer = null; }
}

export function checkClaudeSessionTokens(now = Date.now()): Promise<void> {
  checking ??= (async () => {
    try {
      const live = new Map(liveSessions('claude').map((session) => [session.sessionId, session]));
      for (const sessionId of [...spawned.keys()]) if (!live.has(sessionId)) forget(sessionId);
      const due = [...spawned].filter(([sessionId, { expiresAt }]) => !live.get(sessionId)!.busy && expiresAt <= now + CLAUDE_TURN_BUDGET_MS)
        .map(([sessionId]) => sessionId);
      if (!due.length) return;
      // Renew first: rotating onto the same short-lived token would gain nothing.
      const access = await nativeClaudeAccess({ ...process.env, ...loginShellEnv() });
      if (!access?.expiresAt || access.expiresAt <= now + CLAUDE_TURN_BUDGET_MS) return;
      for (const sessionId of due) forget(sessionId);
      await sessionLife().rotate(due, async () => {});
    } catch (error) {
      // Never the token: the authority's errors carry fixed words only.
      log.warn('Could not move idle Claude sessions to a renewed sign-in', { error: error instanceof Error ? error.message : String(error) });
    } finally {
      checking = null;
    }
  })();
  return checking;
}

/** Installed once with the session lifecycle. */
export function installClaudeNativeTokenRotation(): void {
  onClaudeSessionTokenIssued(recordClaudeSessionToken);
}
