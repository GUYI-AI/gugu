import { inArray } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { activityJournal } from '@main/core/activity/collector';
import { agentIdsBySession } from '../sessionpage/sessionpage-session-agent';
import { namedSessionRows, sessionName } from './session-name';
import type { AttentionPage } from '@shared/core/sessions/attentionEvents';

/** How far back a bell meeting this machine for the first time reads: the bell's keep window (notification-center.ts). */
const FIRST_CONTACT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The bell's notifications from this machine: one per failure or wait its journal recorded (activity/journal.ts
 * `attention`), with the session's name and agent as they are now. `after`: the `cursor` of the last answer; null the first
 * time.
 */
export async function attentionEvents(after: number | null): Promise<AttentionPage> {
  const page = activityJournal().attention(after, Date.now() - FIRST_CONTACT_MS);
  const ids = [...new Set(page.events.map(event => event.session_id))];
  const rows = ids.length ? db.select().from(sessions).where(inArray(sessions.id, ids)).all() : [];
  // A session this home cannot name has no title here (@@@session-outside-home); its events stay, untitled.
  const titles = new Map(namedSessionRows(rows).map(row => [row.id, sessionName(row)]));
  const agents = ids.length ? await agentIdsBySession(process.env) : new Map<string, string>();
  return {
    ...page,
    events: page.events.map(event => ({ ...event, title: titles.get(event.session_id) ?? null,
      agentUserId: agents.get(event.session_id)?.slice('user:'.length) ?? null })),
  };
}
