import { and, eq } from 'drizzle-orm';
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
export { events, tapMainEvents } from '../lib/events';
export { log } from '../lib/logger';
import { browserWebContentsRegistry } from './browser/browser-webcontents-registry';
export { sessionHostLocale } from './host-locale';

const loadDatabase = () => Promise.all([import('../db/client'), import('../db/schema')]);

export { projectEvents } from './projects/project-events';
export { sessionEvents } from './sessions/session-events';
export { rememberSessionOnScreen } from './sessions/sessions-on-screen';
import '../app/window';
import '../utils/userEnv';
export { activitySignal } from './activity/signals';
export { agentIdsBySession as appAgentRoster } from './sessionpage/sessionpage-session-agent';
export { readAppSkills } from './agents/app-skills';
export { acquireBrowserPage } from './browser/browser-page-runtime';
export { browserPagePresentation, leaseBrowserPagePresentation, onBrowserPagePresentation } from './browser/browser-page-views';
export { isSupportedBrowserNavigationUrl } from './browser/browser-navigation';
export { leasePageProtocol } from './browser/leased-page-protocol';
export { type PageProtocol } from './browser/page-protocol';
export { pageProtocolMaintenance } from './browser/page-protocol-maintenance';
export { type ServerSessionBrowser, type SessionAppPageScreenTarget } from './browser/server-session-browser';
export { showContentContextMenu } from './context-menu/content-context-menu';
export { captureEditableContext } from './context-menu/editable-context-menu';
export { claimBeforeRequest, releaseBeforeRequest } from './shared/before-request';
export { applyEmbeddedPagePermissions } from './shared/embedded-page-permissions';
import './mcp/owned-stdio-transport';
import './password-vault/host-password-vault';
import './runtime/review-git-env';
import './utils/exec';
export { removeTreeSync } from './utils/remove-tree';
export { MACHINE_FILE_STREAM } from './files/machine-file-streams';
export { createWorkspaceUploads, inWorkspace, readWorkspaceChunk, streamFileRange, WorkspaceTransferError, type WorkspaceWriteChunk } from './files/workspace-transfer';

export const getLocalSessionSource = async () => (await import('./session-import/host-source')).getLocalSessionSource();
export const sessionHistoryGrouping = () => Promise.all([import('./session-history/local-session-group'), import('./session-history/repo-root')]);
export const fileRuntime = () => import('./extension-file-runtime');
export const remoteMachines = async () => (await import('./sessions/session-family')).otherMachines;
export const machineLocalProject = async () => (await import('./projects/project-public-id')).machineLocalProjectOf;
export const projectRootFolder = async () => (await import('./projects/operations/project-folders')).projectRootFolder;
export const projectFolderOfWorkspace = async (workspaceId: string) => (await import('./projects/operations/project-folders')).projectFolderOfWorkspace(workspaceId);
export const persistedWorkspacePath = async (workspaceId: string) => (await import('./projects/utils')).persistedWorkspacePath(workspaceId);
export const resolveWorkspace = async (projectId: string, workspaceId: string) => (await import('./projects/utils')).resolveWorkspace(projectId, workspaceId);
export const appVersion = async () => (await import('./app/utils')).resolveAppVersion();
export const projectGroupBindings = async () => (await import('./projects/operations/device-project-records')).recordedProjectGroupBindings();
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

type AgentRecord = NonNullable<Awaited<ReturnType<typeof agentRecord>>>;

export async function appAgentModels() {
  const [{ db }, { sessions }] = await loadDatabase();
  return new Map((await db.select({ id: sessions.id, config: sessions.config }).from(sessions)).map((row) => [row.id, row.config?.model ?? null]));
}

export async function stopAppAgentSession(id: string, bySession?: string): Promise<boolean> {
  const { refuseItself } = await import('./sessions/utils');
  refuseItself('stop', id, bySession);
  const session = await agentRecord(id);
  if (!session) return false;
  if (session.runtime === 'acp') {
    const { sessionLife } = await import('./sessions/session-life');
    await sessionLife().interrupt(id, { k: 'interrupt', reason: 'user-stop' });
    return true;
  }
  const { resolveSession } = await import('./projects/utils');
  const workspace = resolveSession(session.projectId, id);
  if (!workspace) throw new Error('that agent\'s session workspace is not mounted');
  await workspace.sessions.stopSession(id);
  return true;
}

export const agentName = async (id: string, config: AgentRecord['config']) => (await import('./sessions/session-name')).knownSessionName({ id, config });

export async function agentModel(id: string, fallback: string | null, provider: string | null, runtime: string | null) {
  const [{ sessionPlatformModel, sessionModelLabel }, { sessionModelFromDecision }] = await Promise.all([
    import('./sessions/platform-model-selection'), import('./sessions/session-model-fact'),
  ]);
  const decision = await sessionPlatformModel(id);
  const model = sessionModelFromDecision(decision, fallback).spawn_model_id ?? null;
  const custom = customModelRefFromOption(model);
  return { model, modelLabel: custom ? custom.modelId ?? 'CLI default model' : await sessionModelLabel(id, decision, provider, runtime) };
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

export const findSessionBrowserPage = (sessionId: string, browserId: string) =>
  browserWebContentsRegistry.browsersOfSession(sessionId).find(page => page.browserId === browserId);
export const serverBrowserFactory = async () => (await import('./browser/server-session-browser')).createServerSessionBrowser;
export const nativeSessionPageForScreen = async (id: string) => (await import('./browser/native-session-app-page-screen')).nativeSessionAppPageForScreen(id);
export const nativeSessionScreen = async () => (await import('./browser/session-app-page-screen')).connectSessionAppPageScreen;

export async function sessionActions() {
  const actions = await import('./sessions/session-orchestration');
  return {
    get messageSessionFrom() { return actions.messageSessionFrom; },
    get spawnSessionForApp() { return actions.spawnSessionForApp; },
    get openSessionAppPagesOfApp() { return actions.openSessionAppPagesOfApp; },
    get openSessionFileForApp() { return actions.openSessionFileForApp; },
    get revealAppTabInSession() { return actions.revealAppTabInSession; },
    get openSessionBrowserPane() { return actions.openSessionBrowserPane; },
    get showSessionAppPageOnDesktop() { return actions.showSessionAppPageOnDesktop; },
  };
}

export const readAcpSessionSummaries = async () => (await import('./acp/session-summary-reader')).readAcpSessionSummaries();
export const localAppAgentSessions = async () => (await (await import('./session-timeline/service')).listSessions()).sessions;
export const outwardProjectIdsOnMachines = async () => (await import('./projects/project-public-id')).outwardProjectIdsOnMachines();
export const appAgentHistoryPage = async (sessionId: string, limit: number, beforeSeq?: number) =>
  (await import('./session-timeline/service')).recordHistoryPage({ conversationId: sessionId, limit, ...(beforeSeq === undefined ? {} : { beforeSeq }) });
export const appAgentAcpHistory = async (sessionId: string, limit: number, before?: number) =>
  (await (await import('./acp/controller')).getAcpRuntimeClient()).getHistory({ sessionId, limit, ...(before === undefined ? {} : { before }) });
