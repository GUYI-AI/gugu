import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import type { SessionRow } from './orchestration/types';
import { namedSessionRows } from './session-name';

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

export async function projectSessionRows(projectId: string): Promise<SessionRow[]> {
  return namedSessionRows(await db.select().from(sessions).where(eq(sessions.projectId, projectId)));
}

/** `session:<id>` 是账号级地址:本机上够得着任一项目里的会话,别的机器上的由宿主转过去。 */
export async function allSessionRows(): Promise<SessionRow[]> {
  return namedSessionRows(await db.select().from(sessions));
}
