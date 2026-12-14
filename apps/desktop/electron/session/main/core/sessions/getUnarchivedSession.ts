import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { log } from '@main/lib/logger';
import { scheduleExternalForkCapture } from './fork-capture';
import { mapSessionRowToSession } from './utils';
import { accountSessions, type Viewer } from './account-sessions';

let requestSequence = 0;

/** 这条会话(未归档时)。外部 fork 由这一次读顺带扫一趟,扫到的经 session:created 进侧栏。 */
export async function getUnarchivedSession(viewer: Viewer, projectId: string, sessionId: string) {
  const requestId = ++requestSequence;
  const startedAt = Date.now();
  log.info('getUnarchivedSession: enter', { requestId, projectId, sessionId });
  try {
    // Captured forks land after this read returns and reach the sidebar via
    // session:created events — the list call itself stays fast.
    scheduleExternalForkCapture(projectId, sessionId);
    const s = accountSessions(viewer);
    const rows = await db
      .with(s)
      .select()
      .from(s)
      // spec session-graph:会话的可见性看 `sessions.archived_at` 与它归不归 `viewer`(account-sessions.ts)。侧栏这一列就是
      // 从这里来的,少了它,归档过的会话会在下一次刷新时原地复活(渲染层那一次乐观移行看起来是对的,
      // 而 reload 之后就露馅)。
      .where(
        and(
          eq(s.id, sessionId),
          eq(s.projectId, projectId),
          isNull(s.archivedAt)
        )
      );
    const result = rows.map((r) => mapSessionRowToSession(r, false));
    log.info('getUnarchivedSession: return', {
      requestId,
      projectId,
      count: result.length,
      elapsedMs: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    log.error('getUnarchivedSession: error', {
      requestId,
      projectId,
      elapsedMs: Date.now() - startedAt,
      error,
    });
    throw error;
  }
}
