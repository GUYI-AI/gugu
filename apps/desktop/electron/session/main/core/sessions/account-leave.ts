import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { sessionReclaimedChannel } from '@shared/core/sessions/provisionEvents';
import { interruptibleSessions } from './host-activity';
import { knownSessionName } from './session-name';
import { liveSessions, stopForSwitch } from './subscription-migration';

/**
 * @@@account-leave - Leaving this Gugu account for another on this computer. Its process ends and takes its sessions with
 * it, except the terminals in tmux: Claude's live sign-in is one per computer, so the ones running Claude are stopped first,
 * as for a switch between Claude accounts (subscription-switch.ts).
 */

/** The working sessions leaving would interrupt. */
export async function sessionsLeavingInterrupts(): Promise<string[]> {
  const claude = (await liveSessions('claude')).filter((session) => session.busy).map((session) => session.sessionId);
  return [...new Set([...interruptibleSessions(), ...claude])];
}

/**
 * Stops every Claude terminal; one that would not holds up none of the others. The name of the first that would not, or
 * null: with one still running the account is not left.
 */
export async function stopTerminalsBeforeLeaving(): Promise<string | null> {
  let running: string | null = null;
  for (const session of await liveSessions('claude')) {
    if (session.acp) continue;
    try {
      await stopForSwitch(session);
    } catch (error) {
      log.warn('A Claude terminal could not be stopped before leaving the account', { sessionId: session.sessionId, error: String(error) });
      const row = db.select().from(sessions).where(eq(sessions.id, session.sessionId)).get();
      running ??= (row && knownSessionName(row)) ?? session.sessionId;
      continue;
    }
    events.emit(sessionReclaimedChannel, { projectId: session.projectId, sessionId: session.sessionId });
  }
  return running;
}
