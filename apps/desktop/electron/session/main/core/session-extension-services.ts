import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';

export const sessionExtensionServices = {
  async sessionProject(sessionId: string) {
    const [session] = await db.select({ projectId: sessions.projectId, archivedAt: sessions.archivedAt })
      .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    return session;
  },
};

export type SessionExtensionServices = typeof sessionExtensionServices;
