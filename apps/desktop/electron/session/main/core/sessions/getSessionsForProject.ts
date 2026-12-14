import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { mapSessionRowToSession } from './utils';
import { accountSessions, type Viewer } from './account-sessions';

/**
 * spec session-graph:会话的可见性看两列 —— `sessions.archived_at`,以及它归不归 `viewer`(account-sessions.ts)。
 * 项目页与侧栏的会话列表都从这里读。
 */
export async function getSessionsForProject(viewer: Viewer, projectId: string) {
  const s = accountSessions(viewer);
  const rows = await db.with(s).select().from(s).where(and(eq(s.projectId, projectId), isNull(s.archivedAt)));
  return rows.map((r) => mapSessionRowToSession(r, false));
}
