import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import type { SessionRow } from './orchestration/types';
import { knownSessionName, sessionName } from './session-name';

/**
 * @@@session-outside-home - The one source of every list of sessions: each row with its name, and only the rows this
 * Gugu home can name. A bound session's name lives on its identity's roster record (agents.json in GUGU_HOME) while its
 * row lives with the profile, so a row can outlive its name here: the app started once with another GUGU_HOME, or a
 * roster record removed by another process sharing the home. Such a row is in no list and nothing renames or rewrites
 * it, so it is listed again, named, once its home or record is back; boot names it (reportSessionsOutsideHome).
 * Lifecycle (start, stop, reload, delivery by id) reads every row and needs no name. Only this source and the reads of
 * one session by id call `sessionName` (session-name-callers.test.ts holds that list).
 */
export function listedSessionRows<T extends { id: string; config?: { agentDisplayName?: string } | null }>(rows: readonly T[]): Array<{ row: T; name: string }> {
  return rows.flatMap((row) => knownSessionName(row) === undefined ? [] : [{ row, name: sessionName(row) }]);
}

/** The row's transport. `type` is nullable in the schema; pre-ACP rows are pty, same as everywhere else. */
export function transportOf(row: SessionRow): SessionRuntime {
  return row.runtime === 'acp' ? 'acp' : 'pty';
}

/**
 * The `runtime` column, named: null (rows from before the column, all terminal legs) is 'pty', the same convention as
 * `mapSessionRowToSession`. Nothing writes any other value; 'unknown' is only the type's answer if one ever appears.
 */
export function summaryRuntime(runtime: string | null): SessionpageSessionSummary['runtime'] {
  if (runtime === 'acp') return 'acp';
  if (runtime === 'pty' || runtime === null) return 'pty';
  return 'unknown';
}

/** A persisted session's runtime by id; null when no session has that id (a side chat, a deleted session). */
export function sessionRuntime(sessionId: string): SessionpageSessionSummary['runtime'] | null {
  const row = db.select({ runtime: sessions.runtime }).from(sessions).where(eq(sessions.id, sessionId)).get();
  return row ? summaryRuntime(row.runtime) : null;
}

/** The `runtime` column as stored, unnamed: null when the row left it out, undefined when no session has that id. */
export function storedRuntime(sessionId: string): string | null | undefined {
  return db.select({ runtime: sessions.runtime }).from(sessions).where(eq(sessions.id, sessionId)).get()?.runtime;
}

export async function projectSessionRows(projectId: string): Promise<SessionRow[]> {
  return db.select().from(sessions).where(eq(sessions.projectId, projectId));
}

/** `session:<id>` 是账号级地址:本机上够得着任一项目里的会话,别的机器上的由宿主转过去。 */
export async function allSessionRows(): Promise<SessionRow[]> {
  return db.select().from(sessions);
}
