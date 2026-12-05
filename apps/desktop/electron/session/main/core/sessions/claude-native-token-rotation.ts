import { acpAgentStatusBridge } from '@main/core/acp/agent-status-bridge';
import { CLAUDE_TURN_BUDGET_MS, nativeClaudeAccess, onClaudeSessionTokenIssued } from '@main/core/agents/claude-native-auth-source';
import { log } from '@main/lib/logger';
import { loginShellEnv } from '@main/utils/userEnv';
import { sessionLife } from './session-life';
import { liveSessions } from './subscription-migration';

/**
 * A Claude process holds the token it started with for its whole life (`CLAUDE_CODE_OAUTH_TOKEN` is read once). So a
 * session that references the person's sign-in is moved to a fresh token between turns: when a turn ends (and on a
 * slow timer for idle sessions) any idle session whose token would not outlast another turn is rotated as soon as a
 * renewed token exists, so its next message starts a new process that resumes the same conversation. The CLI renews
 * only in its last minutes, so a long turn can still cross the expiry: that turn is withdrawn and its input goes once
 * more on the renewed token (`redelivered`, `SessionLife.redeliver`). A busy session is never interrupted.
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
      const short = [...spawned].filter(([sessionId, { expiresAt }]) => !live.get(sessionId)!.busy && expiresAt <= now + CLAUDE_TURN_BUDGET_MS);
      if (!short.length) return;
      // The CLI renews only near expiry; until then this hands back the same token and nothing moves.
      const access = await nativeClaudeAccess({ ...process.env, ...loginShellEnv() });
      const due = short.filter(([, { expiresAt }]) => access?.expiresAt !== undefined && access.expiresAt > expiresAt).map(([sessionId]) => sessionId);
      if (!due.length) return;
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
