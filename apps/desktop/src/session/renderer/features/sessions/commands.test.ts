import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browserControlsRegistry } from '@renderer/features/browser/browser-controls-registry';
import { COMMANDS } from '@shared/commands';
import { createSessionCommandProvider } from './commands';

// ACP imports chat-ui which calls document.createElement at module load time.
// Stub out the entire chat-store chain to avoid the DOM dependency in node tests.
vi.mock('@renderer/features/sessions/acp/acp-chat-store', () => ({
  AcpChatStore: class {
    sessionId = '';
    dispose() {}
    bootstrap() {}
  },
}));
vi.mock('@renderer/features/sessions/acp/acp-chat-panel', () => ({
  AcpChatPanel: () => null,
}));
vi.mock('@renderer/features/browser/browser-tab-item', () => ({
  BrowserTabBarItem: () => null,
  BrowserTabBarItemDragPreview: () => null,
}));
vi.mock('@renderer/features/sessions/editor/file-tab-item', () => ({
  FileTabBarItem: () => null,
  FileTabBarItemDragPreview: () => null,
}));
vi.mock('@renderer/features/sessions/session-tab-item', () => ({
  SessionTabBarItem: () => null,
  SessionTabBarItemDragPreview: () => null,
}));
vi.mock('@renderer/features/sessions/diff-view/diff-tab-item', () => ({
  DiffTabBarItem: () => null,
  DiffTabBarItemDragPreview: () => null,
  diffGroupSuffix: (group: string) => `(${group})`,
}));


const mocks = vi.hoisted(() => ({
  focusUrl: vi.fn(),
  getGitRepositoryStore: vi.fn(),
  getRegisteredSessionData: vi.fn(),
  getSessionGitWorktreeStore: vi.fn(),
  getSessionManagerStore: vi.fn(),
  getSessionPageStore: vi.fn(),
  getSessionView: vi.fn(),
  sessionRegistryGet: vi.fn(),
  focusedSessionId: vi.fn(),
  goBack: vi.fn(),
  goForward: vi.fn(),
  navigate: vi.fn(),
  openExternal: vi.fn(),
  reload: vi.fn(),
  getAppSettingValueSnapshot: vi.fn(),
  showModal: vi.fn(),
  startSideSession: vi.fn(),
  toast: vi.fn(),
  visibleSessionEntries: [
    { projectId: 'project-1', sessionId: 'conversation-1' },
    { projectId: 'project-1', sessionId: 'conversation-2' },
  ],
  clipboardWriteText: vi.fn(() => Promise.resolve({ success: true })),
  terminalEnabled: true,
}));

vi.mock('@renderer/features/browser/browser-controls-registry', () => ({
  browserControlsRegistry: {
    get: vi.fn(() => ({
      adapter: {
        canGoBack: () => true,
        canGoForward: () => true,
        goBack: mocks.goBack,
        goForward: mocks.goForward,
        reload: mocks.reload,
      },
      focusUrl: mocks.focusUrl,
    })),
  },
}));

vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getRegisteredSessionData: mocks.getRegisteredSessionData,
  getSessionGitWorktreeStore: mocks.getSessionGitWorktreeStore,
  getSessionManagerStore: mocks.getSessionManagerStore,
  getSessionPageStore: mocks.getSessionPageStore,
  getSessionView: mocks.getSessionView,
}));

vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  getGitRepositoryStore: mocks.getGitRepositoryStore,
}));

// 归档命令自 #5413 起点名**当前打开的那条会话**(spec session-graph:标签说「归档会话」,动的是这条
// conversation),所以它读的是 registry 与 pane 那个「谁在前台」的判定,❌ 不再是 sessionManager.archiveSession。
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({
  sessionRegistry: {
    get: mocks.sessionRegistryGet,
    // #5665 名下子会话跨 task 数:这份替身里「整个项目」就是 get 登记过的那几张表合起来。
    allSessions: () => {
      const merged = new Map<string, unknown>();
      for (const { sessionId } of mocks.visibleSessionEntries) {
        const manager = mocks.sessionRegistryGet(sessionId) as
          | { sessions: Map<string, unknown> }
          | undefined;
        for (const [id, session] of manager?.sessions ?? []) merged.set(id, session);
      }
      return merged;
    },
  },
}));
vi.mock('@renderer/features/sessions/pane-selectors', () => ({
  focusedSessionId: mocks.focusedSessionId,
  activeSessionId: vi.fn(),
}));

vi.mock('./start-side-session', () => ({
  startSideSession: mocks.startSideSession,
  canStartSideSession: () => true,
}));
vi.mock('@renderer/lib/modal/modal-provider', () => ({
  showModal: mocks.showModal,
}));

vi.mock('@renderer/lib/ipc', () => ({
  rpc: {
    app: {
      openExternal: mocks.openExternal,
      clipboardWriteText: mocks.clipboardWriteText,
    },
  },
}));

vi.mock('@renderer/lib/hooks/use-toast', () => ({
  toast: mocks.toast,
}));

// 归档命令走 archive-session-flow(与侧栏那一行、会话页 ⋯ 菜单同一条),它读设置、发文案、打日志。
vi.mock('@renderer/features/settings/app-settings-client', async (original) => ({
  ...await original<object>(),
  getAppSettingValueSnapshot: mocks.getAppSettingValueSnapshot,
  setAppSettingsValueInCache: vi.fn(),
  updateAppSettingsRequest: vi.fn(() => Promise.resolve()),
  invalidateAppSettingsKey: vi.fn(),
}));
vi.mock('@renderer/features/settings/use-terminal-enabled', () => ({
  terminalEnabledSnapshot: () => mocks.terminalEnabled,
}));
vi.mock('@renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string) => key,
}));
vi.mock('@renderer/utils/logger', () => ({
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// 归档后离开视图的判据读的是「此刻正站在哪个 view / 哪条会话」(leave-session-view.ts):侧栏归档别人
// 那一行时不该把人踢走。所以这份替身必须把导航状态摆成真的 —— 只给一个 navigate 桩,判据会当场早退,
// 于是这条命令看起来「不导航」,而真机上它导航。
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: {
    navigation: {
      navigate: mocks.navigate,
      currentViewId: 'session',
      viewParamsStore: { session: { projectId: 'project-1', sessionId: 'conversation-1' } },
    },
  },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }));

function activeBrowserTab() {
  const session = {
    browserId: 'browser-1',
    projectId: 'project-1',
    workspaceId: 'workspace-1',
    sessionId: 'conversation-1',
    profileId: 'default',
    partition: 'persist:gugu-browser-profile',
    currentUrl: 'example.com',
    title: 'Example',
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    createdAt: 1,
    updatedAt: 1,
  };
  return {
    kind: 'browser',
    tabId: 'browser-tab-1',
    isActive: true,
    isPreview: false,
    state: { initialUrl: 'example.com', session },
    resource: { session },
  };
}

describe('createSessionCommandProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Provide a minimal document global for DOM-querying commands.
    // The node test environment does not have a DOM; we stub querySelector
    // to return null by default (commands gracefully no-op).
    vi.stubGlobal('document', {
      querySelector: vi.fn(() => null),
    });
    mocks.getGitRepositoryStore.mockReturnValue(undefined);
    mocks.getSessionPageStore.mockReturnValue({
      state: 'provisioned',
      setPinned: vi.fn(),
    });
    mocks.getSessionManagerStore.mockReturnValue({
      archiveSession: vi.fn(),
    });
    mocks.focusedSessionId.mockReturnValue('conversation-1');
    mocks.sessionRegistryGet.mockReturnValue({
      archiveSession: vi.fn(() => Promise.resolve({ archived: [], unreached: [] })),
      sessions: new Map([['conversation-1', { data: {} }]]),
    });
    mocks.getSessionView.mockReturnValue({
      isSidebarCollapsed: false,
      setFocusedRegion: vi.fn(),
      setSidebarCollapsed: vi.fn(),
      setSidebarTab: vi.fn(),
      paneLayout: {
        openBeside: vi.fn(),
        focusedPane: { id: 'pane-1' },
      },
      activePane: {
        resolvedTabs: [{ id: 'tab-1' }],
        setNextTabActive: vi.fn(),
        setPreviousTabActive: vi.fn(),
        setTabActiveIndex: vi.fn(),
      },
    });
    mocks.visibleSessionEntries = [
      { projectId: 'project-1', sessionId: 'conversation-1' },
      { projectId: 'project-1', sessionId: 'conversation-2' },
    ];
    mocks.getSessionGitWorktreeStore.mockReturnValue(undefined);
    mocks.getRegisteredSessionData.mockReturnValue({
      id: 'conversation-1',
      isPinned: false,
    });

  });

  it('does not read task context or expose commands before provisioning', () => {
    mocks.getSessionPageStore.mockReturnValue({ state: 'pending' });

    expect(createSessionCommandProvider('project-1', 'conversation-1').getCommands()).toEqual([]);
    expect(mocks.getSessionView).not.toHaveBeenCalled();
    expect(mocks.getSessionGitWorktreeStore).not.toHaveBeenCalled();
  });

  it('uses the focused active browser across split panes', () => {
    const tab = activeBrowserTab();
    const browser = (browserId: string, isFocused: boolean, isActive: boolean) => ({
      ...tab,
      isFocused,
      isActive,
      resource: {
        browserId,
        session: { ...tab.resource.session, browserId, canGoBack: true, currentUrl: `https://${browserId}.example.test/` },
      },
    });
    mocks.getSessionView.mockReturnValue({
      paneLayout: { focusedPane: null },
      activePane: { resolvedTabs: [
        browser('left', false, true),
        browser('inactive', true, false),
        browser('right', true, true),
      ] },
    });
    const commands = createSessionCommandProvider('project-1', 'conversation-1').getCommands();
    const back = commands.find(command => command.id === 'session.browserGoBack');
    const external = commands.find(command => command.id === 'session.browserOpenExternal');

    expect(back?.enabled).toBe(true);
    back?.execute();
    external?.execute();

    expect(browserControlsRegistry.get).toHaveBeenCalledExactlyOnceWith('right');
    expect(mocks.goBack).toHaveBeenCalledTimes(1);
    expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith('https://right.example.test/');
  });

  it('keeps local browser URLs inside the app', () => {
    const tab = activeBrowserTab();
    tab.resource.session.currentUrl = 'file:///tmp/preview.txt';
    mocks.getSessionView.mockReturnValue({ paneLayout: { focusedPane: null }, activePane: { resolvedTabs: [tab] } });

    const external = createSessionCommandProvider('project-1', 'conversation-1').getCommands()
      .find(command => command.id === 'session.browserOpenExternal');
    expect(external?.enabled).toBe(true);
    external?.execute();

    expect(mocks.openExternal).not.toHaveBeenCalled();
  });

  it('only exposes catalogued command ids', () => {
    for (const command of createSessionCommandProvider('project-1', 'conversation-1').getCommands()) {
      expect(command.id in COMMANDS).toBe(true);
    }
  });

  // #7052 会话页没有右边那块面板了(对话与工具页签同排):任务里不再有「右侧栏」这条命令。
  it('会话里没有「右侧栏」命令', () => {
    const ids = createSessionCommandProvider('project-1', 'conversation-1').getCommands().map((c) => c.id);
    expect(ids).not.toContain('session.toggleRightSidebar');
  });

  // #6780 旧侧栏两个页签的接班人:走空态 /「+」菜单同一个开页签入口,开在这个会话自己的页签条里。
  it.each([
    ['session.sidebarChanges', 'sidebarChanges', ['review', {}]],
    ['session.sidebarFiles', 'sidebarFiles', ['workspace.main', {}]],
  ] as const)('%s 打开对应页签', (id, _shortcutKey, openArgs) => {
    const view = {
      ...mocks.getSessionView(),
      paneLayout: { openBeside: vi.fn() },
    };
    mocks.getSessionView.mockReturnValue(view);
    const command = createSessionCommandProvider('project-1', 'conversation-1')
      .getCommands()
      .find((candidate) => candidate.id === id);

    command?.execute();

    expect(view.paneLayout.openBeside).toHaveBeenCalledWith(...openArgs);
    expect(view.setSidebarTab).not.toHaveBeenCalled();
    expect(view.setSidebarCollapsed).not.toHaveBeenCalled();
  });

  // 阳控:那条命令(和它开的弹窗)真的没了 —— 只断言「没被调用」时,一个拼错的 id
  // 也能让上面那条绿,所以这里同时钉「找不到旧命令」。
  it('[阳控] 旧的「新建会话」命令与右分屏变体都已不存在', () => {
    const ids = createSessionCommandProvider('project-1', 'conversation-1')
      .getCommands()
      .map((command) => command.id);

    expect(ids).not.toContain('task.newConversation');
    expect(ids).not.toContain('task.newConversationSplitRight');
    expect(ids).toContain('session.sideSession');
  });

  it.each([
    [true, true],
    [false, false],
  ])('reflects browser history availability in the command state', (canGoBack, canGoForward) => {
    const sessionView = mocks.getSessionView();
    const tab = activeBrowserTab();
    tab.resource.session.canGoBack = canGoBack;
    tab.resource.session.canGoForward = canGoForward;
    sessionView.activePane.resolvedTabs = [tab];
    mocks.getSessionView.mockReturnValue(sessionView);
    const provider = createSessionCommandProvider('project-1', 'conversation-1');

    const commands = provider.getCommands();
    const goBack = commands.find((candidate) => candidate.id === 'session.browserGoBack');
    const goForward = commands.find((candidate) => candidate.id === 'session.browserGoForward');

    expect(goBack?.enabled).toBe(canGoBack);
    expect(goForward?.enabled).toBe(canGoForward);
    if (canGoBack && canGoForward) {
      goBack?.execute();
      goForward?.execute();
      expect(mocks.goBack).toHaveBeenCalledWith();
      expect(mocks.goForward).toHaveBeenCalledWith();
    }
  });

  it('offers no terminal commands while the terminal setting is off', () => {
    mocks.terminalEnabled = false;
    const ids = createSessionCommandProvider('project-1', 'conversation-1').getCommands().map((command) => command.id);

    expect(ids).not.toContain('session.newTerminal');
  });

  describe('git commands', () => {
    it('disables stageAll when git store is unavailable', () => {
      mocks.getSessionGitWorktreeStore.mockReturnValue(undefined);

      const provider = createSessionCommandProvider('project-1', 'conversation-1');
      const command = provider
        .getCommands()
        .find((candidate) => candidate.id === 'session.stageAll');

      expect(command?.enabled).toBe(false);
    });

  });
});
