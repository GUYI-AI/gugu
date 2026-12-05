import { eq, sql } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { birthExpertOfConfig, birthGroupOfConfig, type BirthExpert, type BirthGroup } from '@shared/core/sessions/create-session';
import { sessionBornInChatId } from '@shared/core/sessions/sessions';
import { resolveWorkspace } from '@main/core/projects/utils';
import { sessionParentId } from './utils';

/** The chat a session was created in, as its row keeps it (birthGroupConfig): what its identity's first mint joins. */
export async function sessionBirthGroup(sessionId: string): Promise<BirthGroup | null> {
  const row = (await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)))[0];
  return birthGroupOfConfig(row?.config);
}

/** The expert a session's agent was created carrying, as its row keeps it (birthExpertConfig): put on at its first mint. */
export async function sessionBirthExpert(sessionId: string): Promise<BirthExpert | null> {
  const row = (await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)))[0];
  return birthExpertOfConfig(row?.config);
}

/**
 * The folder a session's private chat gets (owner 12-04: every Agent is born with a folder): the directory it works in,
 * when neither it nor a parent was born in a chat. Null when it lives in a chat (that chat's folders are its), or is gone.
 */
export async function sessionPrivateFolder(sessionId: string): Promise<string | null> {
  const seen = new Set<string>();
  let own: { projectId: string; workspaceId: string | null } | null = null;
  for (let id: string | null = sessionId; id && !seen.has(id);) {
    seen.add(id);
    const row = (await db.select({ projectId: sessions.projectId, workspaceId: sessions.workspaceId, parentSessionId: sessions.parentSessionId, config: sessions.config })
      .from(sessions).where(eq(sessions.id, id)))[0];
    if (!row) return null;
    if (sessionBornInChatId(row.config)) return null;
    own ??= row;
    id = sessionParentId(row);
  }
  return own?.workspaceId ? (await resolveWorkspace(own.projectId, own.workspaceId))?.path ?? null : null;
}

/** Consume a creation-only folder without overwriting a concurrent change to the session configuration. */
export function clearBirthFolder(sessionId: string): void {
  db.update(sessions).set({ config: sql`json_remove(${sessions.config}, '$.birthFolder')` }).where(eq(sessions.id, sessionId)).run();
}
