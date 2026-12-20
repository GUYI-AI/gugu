import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { listedSessionRows } from './session-row-readers';
import { mapSessionRowToSession } from './utils';

/**
 * spec session-graph:会话的可见性只有一个过滤器 —— `sessions.archived_at`;这个 GUGU_HOME 叫不出名字的行(@@@session-outside-home)
 * 在任何列表里都不出现。项目页与侧栏的会话列表都从这里读。
 */
export async function getSessionsForProject(projectId: string) {
  const rows = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.projectId, projectId), isNull(sessions.archivedAt)));
  return listedSessionRows(rows).map(({ row, name }) => mapSessionRowToSession(row, false, name));
}
