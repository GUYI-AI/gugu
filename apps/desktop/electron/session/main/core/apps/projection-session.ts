import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';

/** A late program callback cannot open a new resource for an already-ended task. */
export async function projectionSessionProject(sessionId: string): Promise<string> {
  const [session] = await db.select({ projectId: sessions.projectId, archivedAt: sessions.archivedAt })
    .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (!session || session.archivedAt !== null) throw new Error('Projection task has ended');
  return session.projectId;
}
