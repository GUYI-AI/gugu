import { browserControlsRegistry } from '@renderer/features/browser/browser-controls-registry';
import type { BrowserTabResource } from '@renderer/features/browser/browser-tab-resource';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { getGitRepositoryStore } from '@renderer/features/projects/stores/project-selectors';
import type { ResolvedTab } from '@renderer/features/tabs/core/tab-provider';
import {
  getSessionGitWorktreeStore,
  getSessionPageStore,
  getSessionView,
} from '@renderer/features/sessions/stores/session-selectors';
import type { AppCommand, CommandProvider } from '@renderer/lib/commands/types';
import { copyExternalLink } from '@renderer/lib/open-web-link';
import { rpc } from '@renderer/lib/ipc';
import { normalizeBrowserUrl } from '@shared/browser';
import { COMMANDS } from '@shared/commands';
import { runGitFetch, runGitPublishBranch, runGitPull, runGitPush } from './git-action-handlers';
import { WORKSPACE_APP_KIND } from '@renderer/features/chats/chat-tabs/chat-panel-item';
import { canStartSideSession, startSideSession } from './start-side-session';
import { terminalEnabledSnapshot } from '@renderer/features/settings/use-terminal-enabled';

type SessionView = ReturnType<typeof getSessionView>;
type SessionPage = NonNullable<ReturnType<typeof getSessionPageStore>>;
type GitWorktree = ReturnType<typeof getSessionGitWorktreeStore>;
type GitRepository = ReturnType<typeof getGitRepositoryStore> | undefined;

function focusedBrowser(activePane: NonNullable<SessionView>['activePane'] | undefined) {
  // 两个网页并排(spec session-page「并排」):后退、刷新落在点着的那一边,❌ 总是左边那个。
  const shownBrowserTabs = activePane?.resolvedTabs.filter((tab) => tab.isActive && tab.kind === 'browser') ?? [];
  const tab = (shownBrowserTabs.find((tab) => tab.isFocused) ?? shownBrowserTabs.at(0)) as ResolvedTab<BrowserTabResource> | undefined;
  return tab?.resource;
}

function workspaceCommands(projectId: string, sessionId: string, sessionView: SessionView): AppCommand[] {
  return [
    // ── Conversations ──────────────────────────────────────────────────
    {
      ...COMMANDS['session.sideSession'],
      enabled: canStartSideSession(projectId, sessionId),
      // spec session-resume:任务内没有「新建会话」这个动作了 —— 新建必须带首轮,
      // 而那个只填标题的弹窗给不出首轮。这里给的是从当前会话分一支临时的侧边任务;
      // 真正的新建走 app.newSession(⌘N),它带着第一句话。
      execute() {
        startSideSession(projectId, sessionId);
      },
    },
    {
      ...COMMANDS['session.sidebarChanges'],
      // #6780 旧侧栏的两个页签由会话里的 review 页签和文件夹 App 接班(旧的 setSidebarTab 已无处挂载)。
      // 开页签与空态、「+」菜单点按钮是同一个动作;两种都是 single 挂载,已开着就只激活、❌ 开第二个。
      execute() {
        sessionView?.paneLayout.openBeside('review', {});
      },
    },
    {
      ...COMMANDS['session.sidebarFiles'],
      execute() {
        sessionView?.paneLayout.openBeside(WORKSPACE_APP_KIND, {});
      },
    },
    // ── Terminals ─────────────────────────────────────────────────────
    // 「终端」开关关着:命令面板和快捷键里都没有终端(设置 → 通用)。
    // spec 会话页: 查看和新建终端都打开工作区页签，取代旧抽屉。
    ...(terminalEnabledSnapshot()
      ? [{
          ...COMMANDS['session.newTerminal'],
          execute() { void sessionView?.openTerminalAsTab(); },
        }]
      : []),
    {
      ...COMMANDS['session.openBrowser'],
      execute() {
        sessionView?.paneLayout.openBeside('browser', {});
        sessionView?.setFocusedRegion('main');
      },
    },
  ];
}

function browserCommands(resource: BrowserTabResource | undefined): AppCommand[] {
  const session = resource?.session;
  const controls = () => resource && browserControlsRegistry.get(resource.browserId);
  return [
    {
      ...COMMANDS['session.browserGoBack'],
      enabled: session?.canGoBack ?? false,
      execute() {
        const adapter = controls()?.adapter;
        if (adapter?.canGoBack()) adapter.goBack();
      },
    },
    {
      ...COMMANDS['session.browserGoForward'],
      enabled: session?.canGoForward ?? false,
      execute() {
        const adapter = controls()?.adapter;
        if (adapter?.canGoForward()) adapter.goForward();
      },
    },
    {
      ...COMMANDS['session.browserReload'],
      enabled: resource != null,
      execute() {
        controls()?.adapter?.reload();
      },
    },
    {
      ...COMMANDS['session.browserFocusUrl'],
      enabled: resource != null,
      execute() {
        controls()?.focusUrl();
      },
    },
    {
      ...COMMANDS['session.browserOpenExternal'],
      enabled: resource != null,
      execute() {
        if (!session) return;
        const normalized = normalizeBrowserUrl(session.currentUrl);
        if (normalized.ok && (normalized.protocol === 'http:' || normalized.protocol === 'https:')) {
          void rpc.app.openExternal(normalized.url);
        }
      },
    },
    ...(session
      ? [
          {
            ...COMMANDS['session.browserCopyUrl'],
            execute() {
              const normalized = normalizeBrowserUrl(session.currentUrl, {
                allowSearchQueries: false,
              });
              if (!normalized.ok) return;
              void copyExternalLink(normalized.url, 'Browser URL copied');
            },
          },
        ]
      : []),
  ];
}

function gitCommands(git: GitWorktree, repository: GitRepository, sessionPageStore: SessionPage): AppCommand[] {
  const gitPushDef = COMMANDS['session.gitPush'];
  return [
    // ── Git ────────────────────────────────────────────────────────────
    {
      ...COMMANDS['session.gitFetch'],
      enabled: repository != null,
      execute() {
        if (repository) void runGitFetch(repository);
      },
    },
    {
      ...COMMANDS['session.gitPull'],
      enabled: git != null,
      execute() {
        if (git) void runGitPull(git);
      },
    },
    {
      ...gitPushDef,
      // Dynamic label: push vs publish branch
      label: git?.isBranchPublished ? gitPushDef.label : translateSessionMessage('git.publishBranch'),
      description: git?.isBranchPublished ? gitPushDef.description : '',
      enabled: git != null,
      execute() {
        if (!git) return;
        if (git.isBranchPublished) {
          void runGitPush(git);
        } else {
          if (!repository) return;
          void runGitPublishBranch({
            repository,
            branchName: git.branchName,
            workspaceId: sessionPageStore.workspaceId ?? undefined,
          });
        }
      },
    },
  ];
}

/**
 * Returns a CommandProvider for the task scope.
 *
 * getCommands() reads MobX observables so the command registry's
 * @computed activeCommands reacts to state changes automatically.
 */
export function createSessionCommandProvider(projectId: string, sessionId: string): CommandProvider {
  return {
    scopeId: 'session',

    getCommands() {
      const sessionPageStore = getSessionPageStore(projectId, sessionId);
      // Guard: only expose commands when the task is fully provisioned.
      if (sessionPageStore?.state !== 'provisioned') return [];

      const sessionView = getSessionView(projectId, sessionId);
      const activePane = sessionView?.activePane;

      const git = getSessionGitWorktreeStore(projectId, sessionId);
      const repository = git ? getGitRepositoryStore(projectId) : undefined;
      const browser = focusedBrowser(activePane);

      return [
        ...workspaceCommands(projectId, sessionId, sessionView),
        ...browserCommands(browser),
        ...gitCommands(git, repository, sessionPageStore),
        {
          ...COMMANDS['session.stageAll'],
          enabled: git != null,
          execute() {
            if (git) void git.stageAllFiles();
          },
        },
      ];
    },
  };
}
