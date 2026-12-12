import { eq, sql } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';

/** Write one of a session's two pin flags, then announce exactly that change: the renderer moves the row on it. */
async function writeSessionPin(
  sessionId: string,
  changes: { isPinned: boolean } | { isPinnedToSidebar: boolean },
): Promise<void> {
  const [row] = await db
    .select({ projectId: sessions.projectId })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!row) throw new Error(`Session not found: ${sessionId}`);

  await db
    .update(sessions)
    .set({
      ...('isPinned' in changes
        ? { isPinned: changes.isPinned ? 1 : 0 }
        : { isPinnedToSidebar: changes.isPinnedToSidebar ? 1 : 0 }),
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(sessions.id, sessionId));

  events.emit(sessionChangedChannel, {
    sessionId,
    projectId: row.projectId,
    changes,
  });
}

// 桌面侧栏与手机置顶都经这一个写入口:渲染层据此当场挪行,手机的列表订阅也旁听这一条。
export function setSessionPinned(sessionId: string, isPinned: boolean): Promise<void> {
  return writeSessionPin(sessionId, { isPinned });
}

/**
 * #2548 固定到左侧栏 — the one write path, same shape as setSessionPinned: the renderer moves the row on the change
 * event. A pinned child keeps its own row as well as its place under its parent.
 */
export function setSessionPinnedToSidebar(sessionId: string, isPinnedToSidebar: boolean): Promise<void> {
  return writeSessionPin(sessionId, { isPinnedToSidebar });
}
