import { isAbsolute, basename } from 'node:path';
import { eq } from 'drizzle-orm';
import { codexRolloutPath, plainRecordPath } from '@gugu/core/local/codex-rollout-path';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { events } from '@main/lib/events';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';

/**
 * The record file a harness reported itself, checked against its session id; null for a harness that reports none.
 * Codex reports its rollout; Claude Code's bridge reports `transcript_path` on the first prompt (claude-agent-acp,
 * `UserPromptSubmit`): `<config root>/projects/<folder>/<session id>.jsonl`.
 */
function reportedRecordPath(providerId: string, providerSessionId: string, path: string): string | null {
  if (providerId === 'codex') return codexRolloutPath(providerSessionId, plainRecordPath(path));
  if (providerId === 'claude') {
    if (!isAbsolute(path) || basename(path) !== `${providerSessionId}.jsonl`) throw new Error(`Claude record path does not match session ${providerSessionId}: ${path}`);
    return path;
  }
  return null;
}

/** Persist the native observation before notifying readers; no guessed directory is stored. */
export function recordSessionRecordLocation(sessionId: string, providerId: string, providerSessionId: string, path: string): void {
  const checked = reportedRecordPath(providerId, providerSessionId, path);
  if (!checked) return;
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row?.config || row.provider !== providerId) return; // Runtime-only views have no stored session.
  const previous = row.config.nativeRecord;
  if (previous?.providerSessionId === providerSessionId && previous.path === checked) return;
  const nativeRecord = { providerSessionId, path: checked };
  db.update(sessions).set({ config: { ...row.config, nativeRecord } }).where(eq(sessions.id, sessionId)).run();
  events.emit(sessionChangedChannel, { sessionId, projectId: row.projectId, changes: { nativeRecordPath: true } });
}

/** A bad provider observation must not abort either ACP or PTY startup. */
export function observeSessionRecordLocation(sessionId: string, providerId: string, providerSessionId: string, path: string): void {
  try {
    recordSessionRecordLocation(sessionId, providerId, providerSessionId, path);
  } catch (error) {
    log.error('Harness reported an invalid session record location', { sessionId, error: String(error) });
  }
}
