import { and, eq } from 'drizzle-orm';
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import type { PromptLibraryPrompt } from '@shared/prompt-library';
import { events, tapMainEvents } from '../lib/events';
import { log } from '../lib/logger';
import { sessionHostLocale } from './host-locale';

const loadDatabase = () => Promise.all([import('../db/client'), import('../db/schema')]);

export { events, log, tapMainEvents, sessionHostLocale as locale };
export { projectEvents } from './projects/project-events';
export { sessionEvents } from './sessions/session-events';
export { getLocalSessionSource } from './session-import/host-source';
export { createLocalGroupOf } from './session-history/local-session-group';
export { findRepoRoot } from './session-history/repo-root';
export { getMainWindow } from '../app/window';
export { loginShellEnv } from '../utils/userEnv';
export { activitySignal } from './activity/signals';
export { readExtensionSkills } from './agents/extension-skills';
export { isSupportedBrowserNavigationUrl } from './browser/browser-navigation';
export { type PageProtocol } from './browser/page-protocol';
export { pageProtocolMaintenance } from './browser/page-protocol-maintenance';
export { type ServerSessionBrowser, type SessionAppPageScreenTarget } from './browser/server-session-browser';
export { OwnedStdioTransport, lastStderrLine } from './mcp/owned-stdio-transport';
export { hostPasswordVault as appCredentialVault } from './password-vault/host-password-vault';
export { reviewGitEnv } from './runtime/review-git-env';
export { getGitExecutable } from './utils/exec';
export { removeTreeSync } from './utils/remove-tree';
export { claimBeforeRequest, releaseBeforeRequest } from './shared/before-request';
export { applyEmbeddedPagePermissions } from './shared/embedded-page-permissions';
export { registerExtensionSessionCall } from './sessions/extension-session-calls';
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
export const revealAppTab = async () => (await import('./sessions/session-pane-open')).revealExtensionTabInSession;
export const agentSummaries = async () => (await import('./acp/session-summary-reader')).readAcpSessionSummaries();
export const persistedWorkspacePath = async (workspaceId: string) => (await import('./projects/utils')).persistedWorkspacePath(workspaceId);
export const resolveWorkspace = async (projectId: string, workspaceId: string) => (await import('./projects/utils')).resolveWorkspace(projectId, workspaceId);
export const refuseAgentSelfStop = async (sessionId: string, caller?: string) => (await import('./sessions/utils')).refuseItself('stop', sessionId, caller);
export const appVersion = async () => (await import('./app/utils')).resolveAppVersion();
export const projectGroupBindings = async () => (await import('./projects/operations/device-project-records')).recordedProjectGroupBindings();
export const appPrompts = async () => (await import('./prompt-library/service')).promptLibraryService.getPrompts();
export const editAppPrompts = async (edit: (prompts: PromptLibraryPrompt[]) => PromptLibraryPrompt[]) => (await import('./prompt-library/service')).promptLibraryService.editPrompts(edit);
export const githubDefaultCredential = async (site: string) => (await import('./github/accounts/github-token-vault-instance')).githubDefaultCredential(site);
export const pageProtocolLease = async () => (await import('./browser/leased-page-protocol')).leasePageProtocol;
export const serverBrowserFactory = async () => (await import('./browser/server-session-browser')).createServerSessionBrowser;
export const nativeSessionPageForScreen = async (id: string) => (await import('./browser/native-session-app-page-screen')).nativeSessionAppPageForScreen(id);
export const nativeSessionScreen = async () => (await import('./browser/session-app-page-screen')).connectSessionAppPageScreen;

export async function appMenuActions() {
  const [{ captureEditableContext }, { showContentContextMenu }] = await Promise.all([
    import('./context-menu/editable-context-menu'), import('./context-menu/content-context-menu'),
  ]);
  return { captureEditableContext, showContentContextMenu };
}

export async function desktopSessionPages() {
  const [{ browserWebContentsRegistry }, { acquireBrowserPage }, views] = await Promise.all([
    import('./browser/browser-webcontents-registry'), import('./browser/browser-page-runtime'), import('./browser/browser-page-views'),
  ]);
  return {
    find: (sessionId: string, browserId: string) => browserWebContentsRegistry.browsersOfSession(sessionId).find(page => page.browserId === browserId),
    acquire: acquireBrowserPage, presentation: views.browserPagePresentation,
    mount: views.leaseBrowserPagePresentation, onPresentation: views.onBrowserPagePresentation,
  };
}

export async function appForkAccess() {
  const [{ githubAccountService }, { githubApiAuthService }, { getOctokit }] = await Promise.all([
    import('./github/accounts/github-account-service-instance'), import('./github/services/github-api-auth-service-instance'), import('./github/services/octokit-provider'),
  ]);
  const account = (await githubAccountService.listAccounts()).find((entry) => entry.isDefault && entry.host === 'github.com');
  const auth = account ? await githubApiAuthService.getToken('github.com', { accountId: account.accountId }) : null;
  if (auth && !auth.success) throw new Error(`Reconnect GitHub in Settings before forking: ${auth.error.message}`);
  return { account, token: auth?.success ? auth.data : undefined, getOctokit };
}

export async function appInstallationWait(sessionId: string, signal: AbortSignal | undefined, perform: (signal?: AbortSignal) => Promise<unknown>) {
  const { runHumanTool, humanToolPending } = await import('./asks/human-tool-wait');
  return runHumanTool(sessionId, 'app_install', signal, perform, humanToolPending);
}

export async function sessionActions() {
  const actions = await import('./sessions/session-orchestration');
  return {
    get messageSessionFrom() { return actions.messageSessionFrom; },
    get openSessionBrowserPane() { return actions.openSessionBrowserPane; },
    get openSessionAppPagesOfApp() { return actions.openSessionAppPagesOfApp; },
    get openSessionFileForApp() { return actions.openSessionFileForApp; },
    get revealExtensionTabInSession() { return actions.revealExtensionTabInSession; },
    get showSessionAppPageOnDesktop() { return actions.showSessionAppPageOnDesktop; },
    get spawnSessionForApp() { return actions.spawnSessionForApp; },
  };
}
export const agentRoster = async () => (await import('./sessionpage/sessionpage-session-agent')).agentIdsBySession;
export async function agentConversation(sessionId: string) {
  const { sessionAgents } = await import('./sessionpage/sessionpage-session-agent');
  return (await sessionAgents(process.env)).get(sessionId)?.chatId ?? null;
}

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

type AgentRecord = NonNullable<Awaited<ReturnType<typeof agentRecord>>>;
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

export async function stopAgentSession({ id, projectId, runtime }: AgentRecord) {
  if (runtime === 'acp') {
    const { sessionLife } = await import('./sessions/session-life');
    await sessionLife().interrupt(id, { k: 'interrupt', reason: 'user-stop' });
    return;
  }
  const { resolveSession } = await import('./projects/utils');
  const session = resolveSession(projectId, id);
  if (!session) throw new Error('that agent\'s session workspace is not mounted');
  await session.sessions.stopSession(id);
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

export async function acpAgentHistory(sessionId: string, limit: number, before?: number) {
  const { getAcpRuntimeClient } = await import('./acp/controller');
  return (await getAcpRuntimeClient()).getHistory({ sessionId, limit, ...(before === undefined ? {} : { before }) });
}

export {
  bindings, configuredExtensionSessions, deliver, extensionIdForSession, extensionPagePresentation, extensionPresentation,
  recentExtensionErrors, reportBlockedNavigation, reportFrom, requireHost, sayAboutPage, setExtensionBridgeHost, watchExtensionSurfaceErrors,
  type ExtensionBridgeHost, type ExtensionBundle, type ExtensionCallerOrigin, type SurfaceBinding,
} from './extension-pages/bridge-host';
export { hardenExtensionWebviewPreferences, isAllowedExtensionNavigation, resolveExtensionBridgePreload } from './extension-pages/webview';
export type SessionExtensionServices = typeof import('./session-extension-services');
