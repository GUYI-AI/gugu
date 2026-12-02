import { and, eq } from 'drizzle-orm';
import { events, tapMainEvents } from '../lib/events';
import { log } from '../lib/logger';
import { sessionHostLocale } from './host-locale';

const loadDatabase = () => Promise.all([import('../db/client'), import('../db/schema')]);

export { events, log, tapMainEvents, sessionHostLocale as locale };
export { projectEvents } from './projects/project-events';
export { sessionEvents } from './sessions/session-events';
export { changedOnItsMachine, MACHINE_FILE_STREAM, machineFileStreams, openStreamVersion, streamedRange, streamGoesOn } from './files/machine-file-streams';
export { createWorkspaceUploads, inWorkspace, readWorkspaceChunk, streamFileRange, WorkspaceTransferError, type WorkspaceWriteChunk } from './files/workspace-transfer';

export const fileRuntime = () => import('./extension-file-runtime');
export const remoteMachines = async () => (await import('./sessions/session-family')).otherMachines;
export const notificationFocus = async () => (await import('./agent-hooks/notification')).focusAppFromNotification;
export const machineLocalProject = async () => (await import('./projects/project-public-id')).machineLocalProjectOf;
export const outwardProjectIds = async () => (await import('./projects/project-public-id')).outwardProjectIdsOnMachines();
export const projectRootFolder = async () => (await import('./projects/operations/project-folders')).projectRootFolder;
export const projectFolderOfWorkspace = async (workspaceId: string) => (await import('./projects/operations/project-folders')).projectFolderOfWorkspace(workspaceId);
export const listAppProjects = async () => (await import('./projects/project-agent-actions')).runProjectAgentAction({}, { action: 'project_list' });
export const desktopOpenIn = async (): Promise<Pick<typeof import('./app/service').appService, 'openIn' | 'openInMenu'>> => (await import('./app/service')).appService;

export async function sessionActions() {
  const actions = await import('./sessions/session-orchestration');
  return {
    get messageSessionFrom() { return actions.messageSessionFrom; },
    get openSessionAppPagesOfApp() { return actions.openSessionAppPagesOfApp; },
    get openSessionFileForApp() { return actions.openSessionFileForApp; },
    get revealExtensionTabInSession() { return actions.revealExtensionTabInSession; },
    get spawnSessionForApp() { return actions.spawnSessionForApp; },
  };
}
export const agentRoster = async () => (await import('./sessionpage/sessionpage-session-agent')).agentIdsBySession;

export async function installRequester(sessionId: string) {
  const { localAgentForSession } = await import('./sessionpage/sessionpage-session-agent');
  const agent = await localAgentForSession(sessionId, process.env).catch(() => null);
  return { name: agent?.name ?? 'Agent', agentUserId: agent?.gugu_user_id ?? null };
}

export async function sessionProject(sessionId: string) {
  const [{ db }, { sessions }] = await loadDatabase();
  const [session] = await db.select({ projectId: sessions.projectId, archivedAt: sessions.archivedAt })
    .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  return session;
}

export async function agentRecord(sessionId: string) {
  const [{ db }, { sessions }] = await loadDatabase();
  const { id, workspaceId, projectId, config, provider, runtime } = sessions;
  const [session] = await db.select({ id, workspaceId, projectId, config, provider, runtime })
    .from(sessions).where(eq(id, sessionId)).limit(1);
  return session;
}

export async function agentModels() {
  const [{ db }, { sessions }] = await loadDatabase();
  const rows = await db.select({ id: sessions.id, config: sessions.config }).from(sessions);
  return new Map(rows.map(({ id, config }) => [id, config?.model ?? null]));
}

export async function sessionIndexFacts() {
  const [{ db }, { projectRemotes, projects, sessions }] = await loadDatabase();
  return Promise.all([
    db.select({ projectId: sessions.projectId, projectPath: projects.path, projectName: projects.name })
      .from(sessions).innerJoin(projects, eq(projects.id, sessions.projectId)),
    db.select({ path: projects.path, url: projectRemotes.remoteUrl }).from(projects)
      .leftJoin(projectRemotes, and(eq(projectRemotes.projectId, projects.id), eq(projectRemotes.remoteName, 'origin'))),
  ]);
}

export async function notifications() {
  const [{ appSettingsService }, { systemNotificationsUsable }] = await Promise.all([
    import('./settings/settings-service'), import('./agent-hooks/system-notifications'),
  ]);
  const settings = () => appSettingsService.get('notifications').then(({ enabled, sound }) => ({ enabled, sound }));
  return { settings, log, systemUsable: systemNotificationsUsable };
}

export async function consentTimeline() {
  const [{ ask }, { respond }] = await Promise.all([import('./asks'), import('./session-timeline/service')]);
  return { ask, respond };
}

export async function localAgentSessions() {
  const { listSessions } = await import('./session-timeline/service');
  return (await listSessions()).sessions;
}

export async function agentHistory(conversationId: string, limit: number, beforeSeq?: number) {
  const { recordHistoryPage } = await import('./session-timeline/service');
  return recordHistoryPage({ conversationId, limit, ...(beforeSeq === undefined ? {} : { beforeSeq }) });
}

export type SessionExtensionServices = typeof import('./session-extension-services');
