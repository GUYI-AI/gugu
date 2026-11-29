import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { birthGroupConfig, birthGroupOfConfig, type BirthGroup } from '@shared/core/sessions/create-session';

/** The chat a session was created in, as its row keeps it (birthGroupConfig): what its identity's first mint joins. */
export async function sessionBirthGroup(sessionId: string): Promise<BirthGroup | null> {
  const row = (await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)))[0];
  return birthGroupOfConfig(row?.config);
}

/**
 * Before a group was the unit of work, a session lived in its project's group. A row from then records no birth group:
 * it takes its project's group once (`projectGroups`: local project id → that group, as the old version left it on the
 * account), as a task — its agent joined that group when it was minted. A fork of it is then born there too.
 */
export function adoptLegacyBirthGroups(projectGroups: ReadonlyMap<string, string>): number {
  let adopted = 0;
  for (const row of db.select({ id: sessions.id, projectId: sessions.projectId, config: sessions.config }).from(sessions).all()) {
    const chatId = projectGroups.get(row.projectId);
    if (!chatId || !row.config || birthGroupOfConfig(row.config)) continue;
    db.update(sessions)
      .set({ config: { ...row.config, ...birthGroupConfig({ chatId, asTask: true }) } })
      .where(eq(sessions.id, row.id))
      .run();
    adopted += 1;
  }
  return adopted;
}
