import { eq } from 'drizzle-orm';
import { events } from '../lib/events';
import { log } from '../lib/logger';

export const sessionExtensionServices = {
  events,
  log,
  remoteMachines: async () => (await import('./sessions/session-family')).otherMachines,
  async sessionProject(sessionId: string) {
    const [{ db }, { sessions }] = await Promise.all([import('../db/client'), import('../db/schema')]);
    const [session] = await db.select({ projectId: sessions.projectId, archivedAt: sessions.archivedAt })
      .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    return session;
  },
  async notifications() {
    const [{ appSettingsService }, { systemNotificationsUsable }] = await Promise.all([
      import('./settings/settings-service'), import('./agent-hooks/system-notifications'),
    ]);
    const settings = () => appSettingsService.get('notifications').then(({ enabled, sound }) => ({ enabled, sound }));
    return { settings, log, systemUsable: systemNotificationsUsable };
  },
  async consentTimeline() {
    const [{ ask }, { respond }] = await Promise.all([import('./asks'), import('./session-timeline/service')]);
    return { ask, respond };
  },
};

export type SessionExtensionServices = typeof sessionExtensionServices;
