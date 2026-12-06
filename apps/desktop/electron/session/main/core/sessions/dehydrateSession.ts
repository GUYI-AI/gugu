import { and, eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { resolveSession } from '../projects/utils';
import { lifeOwns } from './session-pending';

export async function dehydrateSession(
  projectId: string,
  sessionId: string
): Promise<void> {
  const [row] = await db
    .select({ runtime: sessions.runtime, provider: sessions.provider })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.projectId, projectId),
      )
    )
    .limit(1);

  // A session Life owns keeps its engine while no page shows it, as ACP does; idle reclaim rests it.
  if (row && lifeOwns(row)) {
    return;
  }

  const session = resolveSession(projectId, sessionId);
  await session?.sessions.detachSession(sessionId);
}
