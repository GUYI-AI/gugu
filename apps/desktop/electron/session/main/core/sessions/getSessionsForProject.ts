import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { mapSessionRowToSession } from './utils';
import { visibleToCurrentAccount } from './session-owner';

/**
 * spec session-graph:会话的可见性看两列 —— `sessions.archived_at`,以及它归不归此刻登录的账号(session-owner.ts)。
 * 项目页与侧栏的会话列表都从这里读。
 */
export async function getSessionsForProject(projectId: string) {
  const rows = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.projectId, projectId), isNull(sessions.archivedAt), visibleToCurrentAccount()));
  return rows.map((r) => mapSessionRowToSession(r, false));
}
