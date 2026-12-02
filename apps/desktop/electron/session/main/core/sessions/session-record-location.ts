import { eq } from 'drizzle-orm';
import { codexRolloutPath } from '@gugu/core/local/codex-rollout-path';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { events } from '@main/lib/events';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';

/** Persist the native observation before notifying readers; no guessed directory is stored. */
export function recordSessionRecordLocation(sessionId: string, providerId: string, providerSessionId: string, path: string): void {
  if (providerId !== 'codex') return;
  const checked = codexRolloutPath(providerSessionId, path);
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
