import { inArray } from 'drizzle-orm';
import { listReapedAgents } from '@gugu/core';
import { agentFailureReason } from '@gugu/core/shared/agentQuotaReason';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { activityJournal } from '@main/core/activity/collector';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { agentIdsBySession } from '../sessionpage/sessionpage-session-agent';
import { listedSessionRows } from './session-row-readers';
import type { AttentionPage } from '@shared/core/sessions/attentionEvents';

/** How far back a bell meeting this machine for the first time reads: the bell's keep window (notification-center.ts). */
const FIRST_CONTACT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Each session's agent, `user:<uuid>`: the one it has now, else the last one removed from it. Removing an identity takes its
 * roster row away and leaves a tombstone, and what that agent failed at is still in the bell under its own face.
 */
async function agentsEverBySession(env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  const removed = (await listReapedAgents(env)).flatMap(({ conversation_id, gugu_user_id }) =>
    conversation_id ? [[conversation_id, `user:${gugu_user_id}`] as const] : []);
  return new Map([...removed, ...await agentIdsBySession(env)]);
}

/**
 * The bell's notifications from this machine: one per failure or wait its journal recorded (activity/journal.ts
 * `attention`), with the session's name and agent as they are now. A session still stopped on a failure also says why, on
 * the newest error of it here (`page.more`: a newer one may follow, so none is said). `after`: the `cursor` of the last answer; null the first
 * time.
 */
export async function attentionEvents(after: number | null): Promise<AttentionPage> {
  const page = activityJournal().attention(after, Date.now() - FIRST_CONTACT_MS);
  const ids = [...new Set(page.events.map(event => event.session_id))];
  const rows = ids.length ? db.select().from(sessions).where(inArray(sessions.id, ids)).all() : [];
  // A session this home cannot name has no title here (@@@session-outside-home); its events stay, untitled.
  const titles = new Map(listedSessionRows(rows).map(({ row, name }) => [row.id, name]));
  const agents = ids.length ? await agentsEverBySession(process.env) : new Map<string, string>();
  const newestError = new Map(page.more ? [] : page.events.filter(event => event.status === 'error').map(event => [event.session_id, event.seq]));
  return {
    ...page,
    events: page.events.map(event => ({ ...event, title: titles.get(event.session_id) ?? null,
      agentUserId: agents.get(event.session_id)?.slice('user:'.length) ?? null,
      reason: newestError.get(event.session_id) === event.seq ? agentFailureReason(agentStatusWriter.currentError(event.session_id)) : null })),
  };
}
