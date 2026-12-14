import { and, eq } from 'drizzle-orm';
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
export { events, tapMainEvents } from '../lib/events';
export { log } from '../lib/logger';
export { currentAccountAccessToken, forgetAccountFile, publishAccountFile, resolveAccountFile, uploadAccountKeptFile } from './apps/account-token';
export { sessionHostLocale } from './host-locale';

const loadDatabase = () => Promise.all([import('../db/client'), import('../db/schema')]);
/** Whose eyes an App's read is for: the signed-in account (account-sessions.ts), loaded lazily like the database. */
const signedIn = async () => (await import('./sessions/account-sessions')).signedInViewer();

export { projectEvents } from './projects/project-events';
export { sessionEvents } from './sessions/session-events';
export { rememberSessionOnScreen } from './sessions/sessions-on-screen';
export { openAppProgramAccess, revokeAppProgramAccess, withAppProgramAccess } from './sessions/app-session-calls';
export { hostPasswordVault } from './password-vault/host-password-vault';
export { activitySignal } from './activity/signals';
export { appServerName, readAppSkills } from './agents/app-skills';
export { isSupportedBrowserNavigationUrl } from './browser/browser-navigation';
export { claimBeforeRequest, releaseBeforeRequest } from './shared/before-request';
export { applyEmbeddedPagePermissions } from './shared/embedded-page-permissions';
export { getGitExecutable } from './utils/exec';
export { removeTreeSync } from './utils/remove-tree';
export { changedOnItsMachine, MACHINE_FILE_STREAM, machineFileStreams, openStreamVersion, streamedRange, streamGoesOn } from './files/machine-file-streams';
export { createWorkspaceUploads, inWorkspace, readWorkspaceChunk, streamFileRange, WorkspaceTransferError } from './files/workspace-transfer';

export const getLocalSessionSource = async () => (await import('./session-import/host-source')).getLocalSessionSource();
export const sessionHistoryGrouping = () => Promise.all([import('./session-history/local-session-group'), import('./session-history/repo-root')]);
export const fileRuntime = () => import('./extension-file-runtime');
type PromptLibrary = typeof import('./prompt-library/service').promptLibraryService;
export const personalAppPrompts = async (): Promise<Pick<PromptLibrary, 'getPrompts' | 'editPrompts'>> =>
  (await import('./prompt-library/service')).promptLibraryService;
type DesktopApp = typeof import('./app/service').appService;
export const desktopOpenIn = async (): Promise<Pick<DesktopApp, 'openIn' | 'openInMenu' | 'rememberOpenIn'>> =>
  (await import('./app/service')).appService;
export const appAgentRoster = async (env: NodeJS.ProcessEnv) => (await import('./sessionpage/sessionpage-session-agent')).agentIdsBySession(env);
export const appLocalSessionAgent = async (sessionId: string, env: NodeJS.ProcessEnv) => (await import('./sessionpage/sessionpage-session-agent')).localAgentForSession(sessionId, env);
export const appSessionConversation = async (sessionId: string, env: NodeJS.ProcessEnv) =>
  (await (await import('./sessionpage/sessionpage-session-agent')).sessionAgents(env)).get(sessionId)?.chatId ?? null;
export async function boundAppScheduleServices(ownerId: string, agentId: string, env: NodeJS.ProcessEnv) {
  const sessionId = await (await import('./sessionpage/sessionpage-session-agent')).boundAppScheduleSession(ownerId, agentId, env);
  const { agentScheduleHome, listAppSchedules, planAppScheduleChange, settledAppScheduleChange, watchAgentSchedules } = await import('./automations/app-agent-schedules');
  return { sessionId, schedule: { agentScheduleHome, listAppSchedules, planAppScheduleChange, settledAppScheduleChange, watchAgentSchedules } };
}
export const runAppInstallForSession = async (sessionId: string, signal: AbortSignal | undefined, perform: (signal: AbortSignal) => Promise<unknown>) =>
  (await import('./asks/human-tool-wait')).runHumanToolAction(sessionId, 'app_install', signal, perform);
export const remoteMachines = async () => (await import('./sessions/session-family')).otherMachines;
export const persistedWorkspacePath = async (workspaceId: string) => (await import('./projects/utils')).persistedWorkspacePath(workspaceId);
export const resolveWorkspace = async (projectId: string, workspaceId: string) => (await import('./projects/utils')).resolveWorkspace(projectId, workspaceId);
export const appVersion = async () => (await import('./app/utils')).resolveAppVersion();
export const appSessionPane = () => import('./sessions/session-pane-open');
export const defaultAppGitHubCredential = async (site: string) =>
  (await import('./github/accounts/github-token-vault-instance')).githubDefaultCredential(site);
export const appForkGitHub = () => Promise.all([
  import('./github/accounts/github-account-service-instance'), import('./github/services/github-api-auth-service-instance'), import('./github/services/octokit-provider'),
]);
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
  const [{ db }] = await loadDatabase();
  const { accountSessions } = await import('./sessions/account-sessions');
  const s = accountSessions(await signedIn());
  return new Map((await db.with(s).select({ id: s.id, config: s.config }).from(s)).map((row) => [row.id, row.config?.model ?? null]));
}

export async function stopAppAgentSession(id: string, bySession?: string): Promise<boolean> {
  const { refuseItself } = await import('./sessions/utils');
  refuseItself('stop', id, bySession);
  (await import('./sessions/account-sessions')).requireAccountSession(await signedIn(), id);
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
  const [{ db }, { projectRemotes, projects }] = await loadDatabase();
  // An App is given the sessions the signed-in account is shown (account-sessions.ts).
  const s = (await import('./sessions/account-sessions')).accountSessions(await signedIn());
  return Promise.all([
    db.with(s).select({ projectId: s.projectId, projectPath: projects.path, projectName: projects.name,
      id: s.id, providerSessionId: s.providerSessionId, provider: s.provider, config: s.config })
      .from(s).innerJoin(projects, eq(projects.id, s.projectId)),
    db.select({ path: projects.path, url: projectRemotes.remoteUrl }).from(projects)
      .leftJoin(projectRemotes, and(eq(projectRemotes.projectId, projects.id), eq(projectRemotes.remoteName, 'origin'))),
  ]);
}

export const appPageProtocol = () => Promise.all([import('./browser/leased-page-protocol'), import('./browser/page-protocol-maintenance')]);

export async function desktopSessionPages() {
  const [{ browserWebContentsRegistry }, { acquireBrowserPage }, views, [{ leasePageProtocol }]] = await Promise.all([
    import('./browser/browser-webcontents-registry'), import('./browser/browser-page-runtime'),
    import('./browser/browser-page-views'), appPageProtocol(),
  ]);
  const find = (sessionId: string, browserId: string) => browserWebContentsRegistry.browsersOfSession(sessionId).find(page => page.browserId === browserId);
  const { browserPagePresentation, leaseBrowserPagePresentation, onBrowserPagePresentation } = views;
  return { find, acquireBrowserPage, browserPagePresentation, leaseBrowserPagePresentation, onBrowserPagePresentation, leasePageProtocol };
}

export const appEditableContext = async () => (await import('./context-menu/editable-context-menu')).captureEditableContext;
export const appContentMenu = async () => (await import('./context-menu/content-context-menu')).showContentContextMenu;
export const serverBrowserFactory = async () => (await import('./browser/server-session-browser')).createServerSessionBrowser;
export const nativeSessionPageForScreen = async (id: string) => (await import('./browser/native-session-app-page-screen')).nativeSessionAppPageForScreen(id);
export const nativeSessionScreenModule = () => import('./browser/session-app-page-screen');
export const nativeSessionScreen = async () => (await nativeSessionScreenModule()).connectSessionAppPageScreen;

export async function sessionActions() {
  const actions = await import('./sessions/session-orchestration');
  return {
    get messageSessionFrom() { return actions.messageSessionFrom; },
    get spawnSessionForApp() { return actions.spawnSessionForApp; },
    get openSessionAppPagesOfApp() { return actions.openSessionAppPagesOfApp; },
    get openSessionFileForApp() { return actions.openSessionFileForApp; },
    get revealAppTabInSession() { return actions.revealAppTabInSession; },
    get openSessionBrowserPane() { return actions.openSessionBrowserPane; },
    get closeSessionBrowserPane() { return actions.closeSessionBrowserPane; },
    get desktopSessionTabs() { return actions.desktopSessionTabs; },
    get showSessionAppPageOnDesktop() { return actions.showSessionAppPageOnDesktop; },
  };
}

export const readAcpSessionSummaries = async () => (await import('./acp/session-summary-reader')).readAcpSessionSummaries();
export const localAppAgentSessions = async () => (await (await import('./session-timeline/service')).listSessions(await signedIn())).sessions;
export async function consentTimeline() {
  const [{ ask }, { respond }] = await Promise.all([import('./asks'), import('./session-timeline/service')]);
  return { ask, respond };
}

export async function notificationPreferences() {
  const [{ appSettingsService }, { systemNotificationsUsable }] = await Promise.all([
    import('./settings/settings-service'), import('./agent-hooks/system-notifications'),
  ]);
  const notificationSettings = () => appSettingsService.get('notifications').then(({ enabled, sound }) => ({ enabled, sound }));
  return { notificationSettings, systemUsable: systemNotificationsUsable };
}

export const notificationFocus = async (): Promise<() => void> => (await import('./agent-hooks/notification')).focusAppFromNotification;
export const appAgentHistoryPage = async (sessionId: string, limit: number, beforeSeq?: number) =>
  (await import('./session-timeline/service')).recordHistoryPage({ conversationId: sessionId, limit, ...(beforeSeq === undefined ? {} : { beforeSeq }) });
export const appAgentAcpHistory = async (sessionId: string, limit: number, before?: number) =>
  (await (await import('./acp/controller')).getAcpRuntimeClient()).getHistory({ sessionId, limit, ...(before === undefined ? {} : { before }) });
