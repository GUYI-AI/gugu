import { and, eq } from 'drizzle-orm';
import { events } from '../lib/events';
import { log } from '../lib/logger';
import { sessionHostLocale } from './host-locale';

const loadDatabase = () => Promise.all([import('../db/client'), import('../db/schema')]);

export const sessionExtensionServices = {
  events,
  log,
  locale: sessionHostLocale,
  remoteMachines: async () => (await import('./sessions/session-family')).otherMachines,
  notificationFocus: async () => (await import('./agent-hooks/notification')).focusAppFromNotification,
  async sessionActions() {
    const actions = await import('./sessions/session-orchestration');
    return {
      get messageSessionFrom() { return actions.messageSessionFrom; },
      get openSessionAppPagesOfApp() { return actions.openSessionAppPagesOfApp; },
      get openSessionFileForApp() { return actions.openSessionFileForApp; },
      get revealExtensionTabInSession() { return actions.revealExtensionTabInSession; },
      get spawnSessionForApp() { return actions.spawnSessionForApp; },
    };
  },
  agentRoster: async () => (await import('./sessionpage/sessionpage-session-agent')).agentIdsBySession,
  async installRequester(sessionId: string) {
    const { localAgentForSession } = await import('./sessionpage/sessionpage-session-agent');
    const agent = await localAgentForSession(sessionId, process.env).catch(() => null);
    return { name: agent?.name ?? 'Agent', agentUserId: agent?.gugu_user_id ?? null };
  },
  async sessionProject(sessionId: string) {
    const [{ db }, { sessions }] = await loadDatabase();
    const [session] = await db.select({ projectId: sessions.projectId, archivedAt: sessions.archivedAt })
      .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    return session;
  },
  async agentRecord(sessionId: string) {
    const [{ db }, { sessions }] = await loadDatabase();
    const { id, workspaceId, projectId, config, provider, runtime } = sessions;
    const [session] = await db.select({ id, workspaceId, projectId, config, provider, runtime })
      .from(sessions).where(eq(id, sessionId)).limit(1);
    return session;
  },
  async agentModels() {
    const [{ db }, { sessions }] = await loadDatabase();
    const rows = await db.select({ id: sessions.id, config: sessions.config }).from(sessions);
    return new Map(rows.map(({ id, config }) => [id, config?.model ?? null]));
  },
  async sessionIndexFacts() {
    const [{ db }, { projectRemotes, projects, sessions }] = await loadDatabase();
    return Promise.all([
      db.select({ projectId: sessions.projectId, projectPath: projects.path, projectName: projects.name })
        .from(sessions).innerJoin(projects, eq(projects.id, sessions.projectId)),
      db.select({ path: projects.path, url: projectRemotes.remoteUrl }).from(projects)
        .leftJoin(projectRemotes, and(eq(projectRemotes.projectId, projects.id), eq(projectRemotes.remoteName, 'origin'))),
    ]);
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
  async localAgentSessions() {
    const { listSessions } = await import('./session-timeline/service');
    return (await listSessions()).sessions;
  },
  async agentHistory(conversationId: string, limit: number, beforeSeq?: number) {
    const { recordHistoryPage } = await import('./session-timeline/service');
    return recordHistoryPage({ conversationId, limit, ...(beforeSeq === undefined ? {} : { beforeSeq }) });
  },
};

export type SessionExtensionServices = typeof sessionExtensionServices;
