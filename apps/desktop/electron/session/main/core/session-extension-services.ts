import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';

export const sessionExtensionServices = {
  async sessionProject(sessionId: string) {
    const [session] = await db.select({ projectId: sessions.projectId, archivedAt: sessions.archivedAt })
      .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    return session;
  },
  async notifications() {
    const [{ appSettingsService }, { log }, { systemNotificationsUsable }] = await Promise.all([
      import('./settings/settings-service'), import('../lib/logger'), import('./agent-hooks/system-notifications'),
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
