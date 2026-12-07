import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { createBearerSupabaseClient } from '@gugu/core/cloud/bearerSupabaseClient';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { sessionBornInChatId } from '@shared/core/sessions/sessions';
import { localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import { sessionParentId } from './utils';

/** The one signed-in account whose project groups this machine fills in. */
export type BirthBackfillAccount = { userId: string; accessToken: string };

/**
 * @@@project-birth-backfill - a group's agents are the tasks born in it (`bornInChatId`). Tasks created before
 * birth chats were recorded have none: they lived in a group through their local project, by the mapping this
 * machine kept in `taskpage-project-groups.json` (`owners[<account>][<projectId>] = <chatId>`). That mapping is
 * no longer written or read anywhere else, so it is read here once per sign-in to give such a root task the birth
 * chat of its project, for the signed-in account only and only where the task's own agent still sits in the group.
 * The mapping outlives the era that wrote it: a task created later in the same project was never seated there, and
 * stamping it would make it a group agent that is not a member (no join runs for an agent that already landed).
 * A task that already has a birth (or task) chat is never touched, so running again changes nothing.
 * `birthJoinAnnounced` is written with it: the seat these old agents hold predates the record, and a task created
 * long ago must not be announced in the group as if it had just started there.
 */
export async function backfillProjectBirthChats(account: BirthBackfillAccount, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const projects = await projectGroupsOf(account.userId, env);
  if (!projects.size) return 0;
  const candidates = db
    .select({ id: sessions.id, projectId: sessions.projectId, parentSessionId: sessions.parentSessionId, config: sessions.config })
    .from(sessions)
    .all()
    // A child lives where its root does (chat-agents): only roots get a birth chat.
    .filter((row) => !sessionParentId(row) && !sessionBornInChatId(row.config) && projects.has(row.projectId));
  if (!candidates.length) return 0;
  let filled = 0;
  for (const row of candidates) {
    const chatId = projects.get(row.projectId)!;
    const agent = (await localAgentForSession(row.id, env, account.userId))?.gugu_user_id;
    if (!agent || !(await memberChatIds(account, agent)).has(chatId)) continue;
    const written = db
      .update(sessions)
      .set({ config: sql`json_set(${sessions.config}, '$.birthChatId', ${chatId}, '$.birthJoinAnnounced', json('true'))` })
      .where(and(
        eq(sessions.id, row.id),
        sql`json_extract(${sessions.config}, '$.birthChatId') IS NULL`,
        sql`json_extract(${sessions.config}, '$.taskChatId') IS NULL`,
      ))
      .run();
    if (!written.changes) continue;
    filled += 1;
    events.emit(sessionChangedChannel, { sessionId: row.id, projectId: row.projectId, changes: { bornInChatId: chatId } });
  }
  return filled;
}

/** This account's `projectId → chatId` entries of the old mapping. No file = nothing to fill; an unreadable one throws. */
async function projectGroupsOf(userId: string, env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  const path = join(resolveGuguHome(env), 'taskpage-project-groups.json');
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ENOENT') return new Map();
    throw new Error(`project group mapping ${path} is unreadable`, { cause: error });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`project group mapping ${path} is unreadable`, { cause: error });
  }
  const owners = (parsed as { owners?: unknown } | null)?.owners;
  const mine = owners && typeof owners === 'object' ? (owners as Record<string, unknown>)[userId] : undefined;
  const out = new Map<string, string>();
  if (!mine || typeof mine !== 'object') return out;
  for (const [projectId, chatId] of Object.entries(mine as Record<string, unknown>)) {
    if (projectId && typeof chatId === 'string' && chatId) out.set(projectId, chatId);
  }
  return out;
}

/** The chats the account's agent sits in now (its own member rows): a group it left or never joined is not filled in. */
async function memberChatIds(account: BirthBackfillAccount, agentUserId: string): Promise<Set<string>> {
  const { data, error } = await createBearerSupabaseClient(account.accessToken, 'chat').rpc('list_my_chats_as', { p_as_user_id: agentUserId });
  if (error) throw new Error(`list_my_chats_as failed: ${error.message}`);
  return new Set(((data as Array<{ chat_id: string }> | null) ?? []).map((row) => row.chat_id));
}
