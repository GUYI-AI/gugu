import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { birthGroupOfConfig, type BirthGroup } from '@shared/core/sessions/create-session';

/** The chat a session was created in, as its row keeps it (birthGroupConfig): what its identity's first mint joins. */
export async function sessionBirthGroup(sessionId: string): Promise<BirthGroup | null> {
  const row = (await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)))[0];
  return birthGroupOfConfig(row?.config);
}
