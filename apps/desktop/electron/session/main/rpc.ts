import { createRPCNamespace, createRPCRouter } from '@shared/lib/ipc/rpc';
import { agentsController } from './core/agents/controller';
import { agentSessionController } from './core/sessions/agent-session-controller';
import { appController } from './core/app/controller';
import { automationsController } from './core/automations/controller';
import { browserController } from './core/browser/controller';
import { desktopBrowserProcedures, type BrowserDesktopProcedures } from './core/browser/desktop-browser-host';
import { sessionController } from './core/sessions/controller';
import { editorBufferController } from './core/editor/controller';
import { appLabel, appMcpServers, appMcpTools, appsController, enabledAppSkills } from './core/apps/library-contributions';
import { machineFilesController } from './core/files/controller';
import { machineController } from './core/machine/controller';
import { createWorkspaceFileSystemController } from './core/files/file-system/controller';
import { gitRepositoryController } from './core/git/repository/controller';
import { gitWorktreeController } from './core/git/worktree/controller';
import { githubController } from './core/github/controller';
import { integrationsController } from './core/integrations/controller';
import { issueController } from './core/issues/controller';
import { createMcpController } from './core/mcp/controller';
import { createMcpLibraryController } from './core/mcp-library/controller';
import { createSkillLibraryController } from './core/skill-library/controller';
import { previewServersController } from './core/preview-servers/controller';
import { projectController } from './core/projects/controller';
import { promptLibraryController } from './core/prompt-library/controller';
import { ptyController } from './core/pty/controller';
import { remotePortsController } from './core/pty/direct-terminal/port-forward-controller';
import { pullRequestController } from './core/pull-requests/controller';
import { resourceMonitorController } from './core/resource-monitor/controller';
import { searchController } from './core/search/controller';
import { imMessagesController } from './core/im-messages/controller';
import { sessionTimelineController } from './core/session-timeline/controller';
import { sessionHistoryController } from './core/session-history/controller';
import { sessionImportController } from './core/session-import/controller';
import { appSettingsController } from './core/settings/controller';
import { providerSettingsController } from './core/settings/provider-settings-controller';
import { sessionCreateController } from './core/sessions/create-controller';
import { terminalsController } from './core/terminals/controller';
import { usageController } from './core/usage/controller';
import { viewStateController } from './core/view-state/controller';

export const rpcRouter = createRPCRouter({
  agents: agentsController,
  // agent 的 session_* 跨机器动作:别的机器经 `taskhost.call` 交给这台执行。
  agentSession: agentSessionController,
  app: appController,
  automations: automationsController,
  appSettings: appSettingsController,
  providerSettings: providerSettingsController,
  browser: browserController,
  extensions: appsController,
  gitRepository: gitRepositoryController,
  pty: ptyController,
  // #6264 别的机器上的「编程」会话:经 SSH 直连那台机器的终端(只给用 SSH 装上的机器)。
  // #6264 会话右侧工作区的「浏览器」打开那台机器的 localhost:<端口>:经 SSH 转一个本机端口过去。
  remotePorts: remotePortsController,
  resourceMonitor: resourceMonitorController,
  files: machineFilesController,
  // #6264 问「这台机器」本身的事(端口、git 署名);别的电脑经 rpcOn(机器) 问。
  machine: machineController,
  github: githubController,
  integrations: integrationsController,
  issues: issueController,
  promptLibrary: promptLibraryController,
  projects: projectController,
  previewServers: previewServersController,
  sessionCreate: sessionCreateController,
  sessions: sessionController,
  terminals: terminalsController,
  mcp: createMcpController(appLabel),
  mcpLibrary: createMcpLibraryController({ servers: appMcpServers, tools: appMcpTools }),
  skillLibrary: createSkillLibraryController(enabledAppSkills),
  pullRequests: pullRequestController,
  viewState: viewStateController,
  search: searchController,
  imMessages: imMessagesController,
  sessionHistory: sessionHistoryController,
  sessionImport: sessionImportController,
  sessionTimeline: sessionTimelineController,
  usage: usageController,
  workspace: createRPCNamespace({
    gitWorktree: gitWorktreeController,
    files: createWorkspaceFileSystemController(() => import('./core/apps/app-files').then(({ documentPlace, besideDocument }) => ({ documentPlace, besideDocument }))),
    editor: editorBufferController,
  }),
});

/**
 * The router a host registers: `rpcRouter`, plus the desktop's browser procedures where this host's entry provided them
 * (desktop-browser-host.ts). The one place a host's capabilities shape its router.
 */
export function hostRpcRouter(): RpcRouter {
  const desktopBrowser = desktopBrowserProcedures();
  return desktopBrowser ? { ...rpcRouter, browser: { ...rpcRouter.browser, ...desktopBrowser } } : rpcRouter as RpcRouter;
}

type DesktopRequest<Handler> = Handler extends (event: never, ...args: infer Payload) => infer Result
  ? (...args: Payload) => Result : never;
type DesktopRequests = {
  'gugu:html-preview-annotation': DesktopRequest<typeof import('../../sessionpage/html-preview-annotation-ipc').handleHtmlPreviewAnnotation>;
  'content-context-menu:action': DesktopRequest<typeof import('./core/context-menu/content-context-menu').handleContentMenuAction>;
  'device-actions:connect': (group: string) => Promise<import('../../../shared/device-actions-ipc').DeviceActionsConnectResult>;
  'device-actions:open-system-settings': (url: string) => Promise<boolean>;
  'server-ssh-install:info': () => import('../../../shared/server-ssh-install').ServerSshInstallInfo;
};
export type RpcRouter<Runtime extends 'session' | 'desktop' = 'session'> = typeof rpcRouter & { browser: BrowserDesktopProcedures } & (Runtime extends 'desktop' ? DesktopRequests : unknown);
