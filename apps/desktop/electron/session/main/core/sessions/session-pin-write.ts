import { eq, sql } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';

/** Write one of a session's two pin flags, then announce exactly that change: the renderer moves the row on it. */
export async function writeSessionPin(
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
