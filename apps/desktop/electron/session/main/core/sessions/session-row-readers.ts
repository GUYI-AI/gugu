import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import type { SessionRow } from './orchestration/types';
import { accountSessions, type Viewer } from './account-sessions';

/** The row's transport. `type` is nullable in the schema; pre-ACP rows are pty, same as everywhere else. */
export function transportOf(row: SessionRow): SessionRuntime {
  return row.runtime === 'acp' ? 'acp' : 'pty';
}

export async function projectSessionRows(projectId: string): Promise<SessionRow[]> {
  return db.select().from(sessions).where(eq(sessions.projectId, projectId));
}

/**
 * `session:<id>` 是账号级地址:本机上够得着这个账号任一项目里的会话,别的机器上的由宿主转过去。
 * 只在 `viewer` 看得见的会话里找(account-sessions.ts):另一个账号的会话,这个账号的 agent 叫不到。
 */
export async function allSessionRows(viewer: Viewer): Promise<SessionRow[]> {
  const s = accountSessions(viewer);
  return db.with(s).select().from(s);
}
