import { eq, sql } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';

/**
 * #2548 固定到左侧栏 — the one write path, same shape as setSessionPinned: the renderer moves the row on the change
 * event. A pinned child keeps its own row as well as its place under its parent.
 */
export async function setSessionPinnedToSidebar(sessionId: string, isPinnedToSidebar: boolean): Promise<void> {
  const [row] = await db
    .select({ projectId: sessions.projectId })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!row) throw new Error(`Session not found: ${sessionId}`);

  await db
    .update(sessions)
    .set({
      isPinnedToSidebar: isPinnedToSidebar ? 1 : 0,
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(sessions.id, sessionId));

  events.emit(sessionChangedChannel, {
    sessionId,
    projectId: row.projectId,
    changes: { isPinnedToSidebar },
  });
}
