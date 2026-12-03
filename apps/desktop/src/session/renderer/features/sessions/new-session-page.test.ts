import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followRendererSession, queryClient } from '@/lib/replica';
import { setLocalePreference } from '@/i18n';
import type { SessionFailure } from '@renderer/features/sessions/stores/session-failure';
import type { AccountProject } from '@gugu/core/cloud/deviceProjects';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from './session-home-project-constants';
import { homeView } from '@renderer/app/home-view';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { ProjectHome } from '@renderer/features/projects/components/main-panel/project-home';
import { NewSessionPage } from './new-session-page';
import { NewSessionComposer } from './new-session-composer';
import { openFolderProject } from './open-folder-project';
import { remoteInstallNote } from './remote-install-before-create';
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { installRemoteHostsBridge, type RemoteHostsBridge } from '@shared/remote-hosts';
import { ComposerProjectPicker } from './composer-context-tray';
import { getSessionWorkspaceActionOrder, sessionWorkspaceActionBlocked } from './pane-empty-state';
import { registerWorkspaceBackend, type WorkspaceBackend } from './workspace-backend/workspace-backend';
import { ShellTitlebar } from '@renderer/lib/components/titlebar/shell-titlebar';
import { NEW_SESSION_DRAFT_KEY, composerDrafts, projectDraftKey } from './composer-drafts';
import { cancelComposerVerb } from './composer-verb-tag';
import { readComposerVerb, setComposerVerb, takeComposerCarry } from '@/lib/composerVerbBridge';

const mocks = vi.hoisted(() => ({
  preferredProvider: undefined as string | undefined,
  notify: vi.fn(),
  dismissNotice: vi.fn(),
  showAddProjectModal: vi.fn(),
  orderedProjects: [] as Array<{ id: string; state: 'mounted' }>,
  createSessionStateProjectId: undefined as string | undefined,
  createSessionStateOptions: undefined as
    | { requireGeneratedName?: boolean; runInProjectDir?: boolean }
    | undefined,
  createSessionCallbackProjectId: undefined as string | undefined,
  createSessionStateWorkspaceId: undefined as string | null | undefined,
  // 项目首页的文件夹卡读侧栏的会话分布(sidebarStore.placement)。
  placement: { entries: new Map<string, Array<{ projectId: string; sessionId: string; group: 'working' | 'needs-you' | null; time: number; title: string }>>() },
  // #7341 第二步:项目首页按侧栏那一行看这个项目在各台机器上的本地项目(这里没合并:就是它自己)。
  rowProjectIdOf: (projectId: string) => projectId,
  projectMembersOf: (projectId: string) => [projectId],
  projectType: 'local' as 'local' | 'ssh',
  projectId: 'project-1',
  setProjectView: vi.fn(),
  navigate: vi.fn(),
  currentView: 'project' as 'project' | 'task',
  sessionFieldProps: null as null | { showAgentCardGroupHint?: boolean; showAutoApproveToggle?: boolean; canSubmit?: boolean; onSubmit?: () => void },
  deliveryError: null as SessionFailure | null,
  // null = 输入框里就是挂上时读到的那份(真 hook 的 useState(initialPrompt));字符串 = 用户打进去的。
  prompt: null as string | null,
  initialPrompt: undefined as string | undefined,
  onCreated: undefined as undefined | ((result: { projectId: string; sessionId: string }) => void),
  handleCreateSession: vi.fn(),
  sessionSettings: { state: 'value', value: { autoApproveByDefault: false, includeIssueContextByDefault: false }, stale: false, error: null } as
    | { state: 'value'; value: object; stale: boolean; error: null } | { state: 'error'; error: Error },
  reloadSettings: vi.fn()
}));

vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  getGitRepositoryStore: vi.fn(),
  getProjectStore: (projectId: string) => {
    const data = {
      type: mocks.projectType,
      id: projectId,
      name: projectId,
      path: `/tmp/${projectId}`,
      repositoryWorkspaceId: projectId
    };
    return {
      id: projectId,
      name: projectId,
      data,
      mountedProject: {
        data,
        view: { activeView: 'tasks', setProjectView: mocks.setProjectView }
      }
    };
  },
  asMounted: (store: { mountedProject?: unknown } | undefined) => store?.mountedProject,
  mountedProjectData: (store: { mountedProject?: { data?: unknown } } | undefined) =>
    store?.mountedProject?.data ?? null,
  projectDisplayName: (store: { name?: string } | undefined) => store?.name,
  projectViewKind: () => 'ready',
  getProjectManagerStore: () => ({ projects: new Map() })
}));

vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionPageStore: vi.fn()
}));

// 提示走全 app 唯一的出口(#137);这里只看「发了什么」,不挂提示条。
vi.mock('@/lib/notices', () => ({ notify: mocks.notify, dismissNotice: mocks.dismissNotice }));

vi.mock('@renderer/features/sessions/create-session-modal/use-create-session-callback', () => ({
  useCreateSessionCallback: ({ selectedProjectId, onCreated }: {
    selectedProjectId?: string;
    onCreated?: typeof mocks.onCreated;
  }) => {
    mocks.createSessionCallbackProjectId = selectedProjectId;
    mocks.onCreated = onCreated;
    return { handleCreateSession: mocks.handleCreateSession, canCreate: true, deliveryError: mocks.deliveryError };
  }
}));

vi.mock('@renderer/features/sessions/create-session-modal/use-create-session-state', () => ({
  useCreateSessionState: (
    projectId?: string,
    ...args: unknown[]
  ) => {
    mocks.createSessionStateProjectId = projectId;
    // (projectId, workspaceId, …, options)
    mocks.createSessionStateWorkspaceId = args[0] as string | null | undefined;
    mocks.createSessionStateOptions = args.at(-1) as typeof mocks.createSessionStateOptions;
    return {
      isValid: false,
      workspaceConfig: {},
      sessionName: { effectiveSessionName: '', isPending: false }
    };
  }
}));

vi.mock('@renderer/features/sessions/hooks/useSessionSettings', () => ({
  useSessionSettings: () => ({ settings: mocks.sessionSettings, reload: mocks.reloadSettings })
}));

vi.mock('@renderer/features/sessions/session-config/session-field', () => ({
  SessionField: (props: { showAgentCardGroupHint?: boolean; showAutoApproveToggle?: boolean; canSubmit?: boolean; onSubmit?: () => void }) => {
    mocks.sessionFieldProps = props;
    return React.createElement('div', { 'data-testid': 'active-session-composer' });
  }
}));

vi.mock('./implicit-session-home-project', async () => {
  const { replica } = await import('@/lib/replica');
  return {
    implicitSessionHome: replica({ name: 'implicitSessionHome', scope: 'account', read: async () => 'implicit-task-home', fresh: Infinity }),
  };
});

vi.mock('@renderer/features/sessions/session-config/initial-session-section', () => ({
  useInitialSessionState: (...args: unknown[]) => {
    const options = args[3] as { initialPrompt?: string; preferredProvider?: string; draft?: ReturnType<typeof composerDrafts.forKey> } | undefined;
    if (options?.draft && mocks.prompt !== null) options.draft.setPrompt(mocks.prompt);
    mocks.initialPrompt = options?.draft?.prompt ?? options?.initialPrompt;
    mocks.preferredProvider = options?.preferredProvider;
    return {
      provider: options?.preferredProvider ?? 'codex',
      prompt: mocks.prompt ?? mocks.initialPrompt ?? '',
      issueContextEditorOpen: false,
      // 「这一轮带了内容」把待发附件一并算上,所以这份替身也必须有附件。
      attachments: [],
    };
  }
}));

vi.mock('@renderer/features/sessions/session-config/session-state-context', () => ({
  SessionStateProvider: ({ children }: { children: React.ReactNode }) => children
}));

vi.mock('@renderer/lib/layout/navigation-provider', () => ({
  useNavigate: () => ({ navigate: mocks.navigate }),
  useParams: () => ({ params: { projectId: mocks.projectId } }),
  // 项目级动作组要知道自己长在哪个视图上:设置齿轮只长在项目页那一排(主页/设置页),
  // 会话页只留「在哪里打开项目」。
  useWorkspaceSlots: () => ({ currentView: mocks.currentView })
}));

vi.mock('@renderer/lib/layout/layout-provider', () => ({
  useWorkspaceLayoutContext: () => ({
    isLeftOpen: true,
    setCollapsed: vi.fn(),
  })
}));

vi.mock('@renderer/lib/modal/modal-provider', () => ({
  useShowModal: () => mocks.showAddProjectModal
}));

vi.mock('@renderer/lib/stores/app-state', () => ({
  sidebarStore: mocks,
  appState: {
    navigation: {
      currentViewId: 'home',
      viewParamsStore: {},
      revalidate: vi.fn()
    }
  }
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state');
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} };
});

// 项目选择器只列账号上的项目(accountProjectsStore):每个 mocks.orderedProjects 是一个项目(名字 = id),
// 绑在它所在的机器上;`extra` 是另给的(没有文件夹的等)。
vi.mock('@renderer/features/projects/stores/account-projects-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/features/projects/stores/account-projects-store')>();
  const { machineRegistry } = await import('@renderer/lib/machine-routing');
  const { runInAction } = await import('mobx');
  class TestAccounts extends actual.AccountProjectsStore {
    extra: AccountProject[] = [];
    override get localDeviceId(): string | null {
      return 'this-computer';
    }
    override get projects(): readonly AccountProject[] {
      return [
        ...mocks.orderedProjects.map((project) => ({
          chatId: `chat-${project.id}`, name: project.id, archived: false, activeAt: '2026-01-01T00:00:00.000Z',
          bindings: [{ deviceId: machineRegistry.machineOf(project.id) ?? 'this-computer', localProjectId: project.id }],
        })),
        ...this.extra,
      ];
    }
  }
  const accountProjectsStore = new TestAccounts();
  accountProjectsStore.attach({
    projects: { get: (id: string) => (mocks.orderedProjects.some((project) => project.id === id) ? { createdAt: null } : undefined) } as never,
    machineOf: (id) => machineRegistry.machineOf(id),
    connected: () => true,
  });
  runInAction(() => {
    accountProjectsStore.status = 'ready';
  });
  return { ...actual, accountProjectsStore };
});

// 项目选择器 › 里列的文件夹来自 useProjectPickerFolders(要问各台机器):这里给每个项目一个它所在设备上的根文件夹,
// `mocks.folderListFor` 想换成别的(没有文件夹 / 只在离线设备上)时覆盖。
vi.mock('@renderer/features/projects/components/project-picker-folders', async () => {
  const { machineRegistry } = await import('@renderer/lib/machine-routing');
  return {
    useProjectPickerFolders: (rowId: string) => {
      const folders = (mocks as unknown as { folderListFor?: (id: string) => unknown[] }).folderListFor?.(rowId)
        ?? [{ workspaceId: `ws-${rowId}`, projectId: rowId, kind: 'root', path: `/work/${rowId}`, branch: null, sessionIds: [], attachedAt: null,
          offline: false, deviceId: machineRegistry.machineOf(rowId) ?? null }];
      return { folders, readFailed: false, reading: false };
    },
  };
});

// The New Agent page lists folders (useProjectFolders, which asks each machine): each project here has its root folder on
// the machine it is registered to. The project home keeps the real reader.
vi.mock('@renderer/features/projects/components/main-panel/project-folders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/features/projects/components/main-panel/project-folders')>();
  const { machineRegistry } = await import('@renderer/lib/machine-routing');
  const { NEW_SESSION_DRAFT_KEY } = await import('./composer-drafts');
  return {
    ...actual,
    useProjectFolders: (rowId: string, memberIds?: readonly string[]) => rowId === NEW_SESSION_DRAFT_KEY
      ? {
        folders: [...new Set(memberIds ?? [])].map((id) => ({ workspaceId: `ws-${id}`, projectId: id, kind: 'root', path: `/work/${id}`, branch: null, sessionIds: [], attachedAt: null, offline: false, deviceId: machineRegistry.machineOf(id) ?? null })),
        loadError: null, unanswered: [], chosen: undefined, fresh: undefined, choose: () => {}, reload: () => {}, attach: async () => ({ ok: false }), detach: async () => false,
      }
      : actual.useProjectFolders(rowId, memberIds),
  };
});

// The shared Menu opens its popups on demand; drawn flat here so a test can read and click every row.
vi.mock('@/components/ui/Menu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/Menu')>();
  type Props = { children?: React.ReactNode; [key: string]: unknown };
  const passthrough = ({ children }: Props) => React.createElement(React.Fragment, null, children);
  return {
    ...actual,
    DropdownMenu: {
      ...actual.DropdownMenu,
      Root: passthrough,
      Content: passthrough,
      Trigger: ({ children, className: _className, ...props }: Props) => React.createElement('button', { type: 'button', ...props }, children),
    },
    MenuItem: ({ children, icon: _icon, shortcut, checked, onClick, disabled, title, className: _className }: Props) => React.createElement('button', {
      type: 'button', role: 'menuitem', title, disabled, 'aria-checked': checked as boolean | undefined, onClick: disabled ? undefined : onClick,
    }, children as React.ReactNode, shortcut as React.ReactNode),
    MenuSearch: ({ placeholder }: Props) => React.createElement('input', { placeholder }),
    MenuSeparator: () => null,
  };
});

// The creation block remembers the last computer and folder in the account's own settings (no backend here).
const folderMemory = vi.hoisted(() => ({ remember: vi.fn(async () => ({})), value: undefined as undefined | { deviceId: string; projectId?: string; workspaceId?: string } }));
vi.mock('./open-folder-project', () => ({ openFolderProject: vi.fn() }));
vi.mock('./group-agent-folder', () => ({
  useGroupFolderMemory: () => ({ userId: 'tester', memory: { state: 'value', value: folderMemory.value, error: null } }),
  rememberGroupFolder: folderMemory.remember,
  retryGroupFolderMemory: vi.fn(),
  takeGroupCreationFolder: () => undefined,
  openGroupFolder: vi.fn(),
}));

const runMachineCloud = vi.hoisted(() => ({ remember: vi.fn(async () => ({})) }));
vi.mock('@/lib/agentCreateDefaults', () => ({
  readAgentCreateDefaults: async () => ({ deviceId: null, projectByDevice: {}, projectByChat: {}, machineByProject: {} }),
  rememberAgentCreateRunMachine: runMachineCloud.remember,
}));
vi.mock('@renderer/lib/ui/dropdown-menu', () => ({
  DropdownMenuGroup: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuCheckboxItem: ({ children, checked, disabled, onCheckedChange }: { children: React.ReactNode; checked: boolean; disabled?: boolean; onCheckedChange: (checked: boolean) => void }) => React.createElement('button', { role: 'menuitemcheckbox', 'aria-checked': checked, disabled, onClick: () => onCheckedChange(!checked) }, children),
  DropdownMenu: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuSeparator: () => null,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuItem: ({
    children,
    disabled,
    onClick,
    ...props
  }: {
    children: React.ReactNode;
    disabled?: boolean;
    onClick?: () => void;
    'data-device-id'?: string;
  }) =>
    React.createElement(
      'button',
      { type: 'button', role: 'menuitem', ...props, disabled, onClick: disabled ? undefined : onClick },
      children
    ),
  DropdownMenuSub: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuSubContent: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuSubTrigger: ({ children, ...props }: { children: React.ReactNode }) =>
    React.createElement('button', { type: 'button', role: 'menuitem', ...props }, children),
  DropdownMenuTrigger: ({
    children,
    render,
    ...props
  }: {
    children?: React.ReactNode;
    render?: React.ReactNode;
  }) => render ?? React.createElement('button', props, children)
}));

describe('NewSessionPage', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    // The project home's folders are replica entries of the signed-in account.
    followRendererSession('SIGNED_IN', 'tester');
    mocks.showAddProjectModal.mockReset();
    mocks.notify.mockReset();
    mocks.dismissNotice.mockReset();
    mocks.orderedProjects = [];
    mocks.createSessionStateProjectId = undefined;
    mocks.createSessionStateOptions = undefined;
    mocks.createSessionCallbackProjectId = undefined;
    mocks.projectType = 'local';
    mocks.projectId = 'project-1';
    mocks.setProjectView.mockReset();
    mocks.navigate.mockReset();
    mocks.currentView = 'project';
    mocks.sessionFieldProps = null;
    mocks.prompt = null;
    mocks.initialPrompt = undefined;
    mocks.onCreated = undefined;
    mocks.handleCreateSession.mockReset();
    mocks.sessionSettings = { state: 'value', value: { autoApproveByDefault: false, includeIssueContextByDefault: false }, stale: false, error: null };
    mocks.reloadSettings.mockReset();
    vi.mocked(openFolderProject).mockReset().mockImplementation(async (_machine, path) => {
      const projectId = path.split('/').pop()!;
      return { projectId, folder: { projectId, workspaceId: `ws-${projectId}`, path } } as Awaited<ReturnType<typeof openFolderProject>>;
    });
    composerDrafts.set(NEW_SESSION_DRAFT_KEY, '');
    composerDrafts.set(projectDraftKey('project-1'), '');
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost'
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    // 项目级动作(「在哪里打开项目」)里的 Select/Tooltip 会做 instanceof Element / Node 判断。
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('Node', dom.window.Node);
    vi.stubGlobal('Event', dom.window.Event);
    // setLocalePreference 会往 window 派发 CustomEvent；用 Node 全局那个会被 jsdom 的 EventTarget 拒收。
    vi.stubGlobal('CustomEvent', dom.window.CustomEvent);
    // 新建会话页的分栏:量分栏区宽度要 `ResizeObserver`、
    // 存宽度要 `localStorage`、弹簧要 rAF;面板里还要
    // `DOMRect`。少一个不是断言失败,
    // 是渲染期抛异常、整棵树起不来(实撞:14 条一起红在 `localStorage is not defined`,
    // 修掉又露出 `ResizeObserver is not defined`、库内 `new DOMRect` 的 `n is not a constructor`)。
    // jsdom 除 ResizeObserver 外都有,那一个自己搭。
    vi.stubGlobal('DOMRect', dom.window.DOMRect);
    // 分栏收起/展开走 framer-motion 的弹簧,它在起动画时判 `instanceof SVGElement`。
    vi.stubGlobal('SVGElement', dom.window.SVGElement);
    vi.stubGlobal('localStorage', dom.window.localStorage);
    // jsdom 默认不给 rAF(要开 pretendToBeVisual,那会常驻一条 16ms 定时器循环)。这里只要一个
    // 确定性的 shim:合帧那段逻辑本身不是判据,别为它引进真定时器。
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      setTimeout(() => cb(Date.now()), 0) as unknown as number
    );
    vi.stubGlobal('cancelAnimationFrame', (handle: number) =>
      clearTimeout(handle as unknown as ReturnType<typeof setTimeout>)
    );
    class ResizeObserverStub {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    container = dom.window.document.querySelector('#root') as HTMLDivElement;
    root = createRoot(container);
    // 语言必须显式钉住：默认偏好是 `system`，会随宿主的 navigator 语言解析，
    // 下面那些中文断言就会随运行环境时红时绿。
    setLocalePreference('zh-CN');
    mocks.deliveryError = null;
  });

  /** 产品里会话页始终活在 task locale provider 下面，测试也走同一条渲染路径。 */
  // 与生产一样使用共享查询上下文;这个壳只渲染局部子树。
  function localized(...children: React.ReactNode[]) {
    return React.createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      React.createElement(
        SessionLocalizationProvider,
        null,
        ...children
      )
    );
  }

  async function renderPage() {
    await act(async () => {
      root.render(localized(React.createElement(ShellTitlebar), React.createElement(NewSessionPage)));
    });
    // The hidden task-home project is a replica reading: let its answer land (react-query notifies on the next task).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  // 项目块画的窗口 chrome 与项目首页(app/project-block.tsx)。
  async function renderProjectHome() {
    const projectId = mocks.projectId;
    await act(async () => {
      root.render(
        localized(
          React.createElement(ShellTitlebar),
          React.createElement(
            React.Fragment,
            null,
            React.createElement(ProjectHome, { projectId })
          )
        )
      );
    });
  }

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    vi.unstubAllGlobals();
    dom.window.close();
  });

  it('uses the task composer as the Home view', () => {
    expect(homeView.MainPanel).toBe(NewSessionPage);
    expect(homeView.TitlebarSlot).toBe(ShellTitlebar);
  });

  it('cancelling the task verb carries text back and discards attachments and the old task retry', () => {
    const key = 'cancel-task-draft';
    const draft = composerDrafts.forKey(key);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    draft.setPrompt('carry these words');
    draft.setPending([{ chip: { id: 'image', name: 'image.png', kind: 'image', previewUrl: 'blob:cancel-task' }, file: new File(['image'], 'image.png') }]);
    draft.setPendingMessage({ projectId: 'project-1', sessionId: 'old-task', clientMessageId: 'old-message', prompt: 'old words', text: 'old words' });
    draft.setDeliveryError({ kind: 'raw', detail: 'old failure' });
    setComposerVerb('chat-cancel', 'task');

    cancelComposerVerb('chat-cancel', key);

    expect(readComposerVerb('chat-cancel')).toBeNull();
    expect(takeComposerCarry('chat-cancel')).toBe('carry these words');
    const reopened = composerDrafts.forKey(key);
    expect(reopened).not.toBe(draft);
    expect(reopened.prompt).toBe('');
    expect(reopened.pending).toEqual([]);
    expect(reopened.pendingMessage).toBeNull();
    expect(reopened.deliveryError).toBeNull();
    expect(revoke.mock.calls.filter(([url]) => url === 'blob:cancel-task')).toHaveLength(1);
    revoke.mockRestore();
  });

  it('keeps the full zero-height shell titlebar available for moving the window', async () => {
    await renderPage();

    const dragRegion = container.querySelector('[data-session-titlebar-drag-region]');
    expect(dragRegion).not.toBeNull();
    expect(dragRegion?.className).toContain('h-10');
    expect(dragRegion?.className).toContain('[-webkit-app-region:drag]');
    expect(dragRegion?.parentElement?.className).toContain('h-0');

    expect(container.querySelector('[data-titlebar-actions]')).toBeNull();
  });

  it.each(['mac', 'win', 'linux'])('keeps new-task tools in the task itself on %s', async (platform) => {
    dom.window.document.documentElement.dataset.platform = platform;
    await renderPage();
    expect(container.querySelector('[data-titlebar-actions]')).toBeNull();
    expect(container.querySelector('[data-testid="new-session-right-panel"]')).toBeNull();
    expect(container.querySelector('[data-panel-resize-handle]')).toBeNull();
  });

  it('uses the shared pre-session shell on the project home', async () => {
    await renderProjectHome();

    // #7341 首页上面是这个项目的文件夹卡(项目名在卡面上);那句「我们应该在…」挪进了输入框当提示。
    const card = container.querySelector('[data-testid="project-folder-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('project-1');
    expect(container.querySelector('h1.gg-type-page-title')).toBeNull();
    // 这里没有宿主通道:读不到文件夹就照实说读不到,❌ 拿根目录冒充、❌ 整页崩掉。
    expect(card?.textContent).toContain('无法读取此项目的文件夹');
    expect(mocks.createSessionStateOptions).toEqual({
      requireGeneratedName: true,
      runInProjectDir: true
    });
    // 项目是一块之后(gugu-dev#181):项目级动作在项目块的页签条上,首页自己不再浮一排顶栏;
    // 「+」只列群文件夹和 App,终端、浏览器归会话 ⇒ 首页没有发第一句之前的草稿工作区。
    expect(container.querySelector('[data-page-title-actions]')).toBeNull();
    expect(container.querySelector('[data-testid="new-session-right-panel"]')).toBeNull();
  });

  const deliveryFailure: SessionFailure = { kind: 'provision-timeout', timeoutMs: 30000 };

  it('reports a delivery failure through the shared notice outlet on the session composer', async () => {
    mocks.deliveryError = deliveryFailure;
    await renderPage();
    expect(container.querySelector('[data-testid="create-delivery-error"]')).toBeNull();
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      key: expect.stringMatching(/^session-create:/), tier: 'error', ongoing: true,
      title: expect.not.stringContaining('taskError.'),
    }));
  });

  it('uses the original failed Codex target to share its catalog notice key', async () => {
    mocks.deliveryError = { kind: 'raw', detail: 'local Codex app-server exited (code=1 signal=null)', target: { machineId: 'original-machine', leg: 'acp' } };
    await renderPage();
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ key: 'session-catalog:original-machine:codex:acp' }));
    expect(JSON.stringify(mocks.notify.mock.calls)).not.toMatch(/app-server|code=1|signal=null/);
  });

  it('reports a delivery failure through the same outlet on the project composer', async () => {
    mocks.deliveryError = deliveryFailure;
    await renderProjectHome();
    expect(container.querySelector('[data-testid="create-delivery-error"]')).toBeNull();
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      key: expect.stringMatching(/^session-create:/), tier: 'error', ongoing: true,
      title: expect.not.stringContaining('taskError.'),
    }));
  });

  it('settings that could not be read say so with a retry where the composer goes (❌ a placeholder for ever)', async () => {
    mocks.sessionSettings = { state: 'error', error: new Error('settings unreadable') };
    await renderPage();
    const failed = container.querySelector('[data-read-failed]');
    expect(failed?.textContent).toContain('settings unreadable');
    await act(async () => { failed!.querySelector('button')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    expect(mocks.reloadSettings).toHaveBeenCalledTimes(1);
  });

  it('stays silent while nothing has failed', async () => {
    await renderProjectHome();

    expect(container.querySelector('[data-testid="create-delivery-error"]')).toBeNull();
  });

  it('keeps the window drag region for a session with no user project', async () => {
    mocks.projectId = IMPLICIT_SESSION_HOME_PROJECT_ID;
    await renderProjectHome();

    expect(container.querySelector('button[aria-label="项目设置"]')).toBeNull();
    // The shared window drag region remains available without project actions.
    expect(container.querySelector('[data-session-titlebar-drag-region]')).not.toBeNull();
  });

  it('keeps concrete-session empty states and tab menus on the same contextual order', () => {
    // owner 2026-08-21:未绑项目(隐式 task-home)不再削清单 —— 两种上下文给同一张单子。
    expect(getSessionWorkspaceActionOrder()).toEqual([
      'side-session',
      'review',
      'terminal',
      'browser'
    ]);
  });

  it('别的机器上的会话:清单与本机同序同项(外加端口);远程隧道的机器终端 / 浏览器 / 端口灰着,❌ 从清单里删', () => {
    // owner 2026-09-25:「完整能力披露懂不懂」。
    const remote = (direct: boolean) =>
      ({
        machine: { kind: 'remote', deviceId: direct ? 'ssh-box' : 'tunnel-box', label: () => 'box' },
        terminal: { available: direct },
        browser: { available: direct }
      }) as unknown as WorkspaceBackend;
    const off = registerWorkspaceBackend((projectId) =>
      projectId === 'on-tunnel' ? remote(false) : projectId === 'on-ssh' ? remote(true) : null
    );
    try {
      const full = ['side-session', 'review', 'terminal', 'browser', 'ports'];
      expect(getSessionWorkspaceActionOrder('on-tunnel')).toEqual(full);
      expect(getSessionWorkspaceActionOrder('on-ssh')).toEqual(full);
      expect(full.filter((id) => sessionWorkspaceActionBlocked('on-tunnel', id as never))).toEqual([
        'terminal',
        'browser',
        'ports'
      ]);
      expect(full.filter((id) => sessionWorkspaceActionBlocked('on-ssh', id as never))).toEqual([]);
      expect(sessionWorkspaceActionBlocked(undefined, 'terminal')).toBeNull();
    } finally {
      off();
    }
  });

  it('asks the composer for a join hint only when the Agent card is sent to its new group', async () => {
    const draft = { projectId: 'project-1', agentCardChatId: 'target' };
    await act(async () => root.render(localized(React.createElement(NewSessionComposer, draft))));
    expect(mocks.sessionFieldProps?.showAgentCardGroupHint).toBe(false);
    await act(async () => root.render(localized(React.createElement(NewSessionComposer, { ...draft, birthChatId: 'target' }))));
    expect(mocks.sessionFieldProps?.showAgentCardGroupHint).toBe(true);
  });

  // #2569 the sample's first message, handed to the project it became: the person already pressed send in the sample.
  it('sends a handed-over draft once, as soon as the box can; not again, and not after the person edits it', async () => {
    const key = projectDraftKey('project-1');
    const draft = composerDrafts.forKey(key);
    const handoff = {
      hiddenContext: 'the sample context',
      picked: { provider: 'codex' as const, model: null, platformModel: null, effort: null, permissionMode: 'full-access' as const, sessionView: 'general' as const },
      sendWhenReady: true,
    };
    try {
      draft.setPrompt('周六下雨怎么办');
      draft.setHandoff(handoff);
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key }))));
      expect(mocks.handleCreateSession).toHaveBeenCalledOnce();
      expect(draft.handoff).toMatchObject({ hiddenContext: 'the sample context', sendWhenReady: false });
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key, placeholder: 'again' }))));
      expect(mocks.handleCreateSession).toHaveBeenCalledOnce();

      draft.setHandoff({ ...handoff, sendWhenReady: true });
      draft.setPrompt('周日下雨怎么办');
      expect(draft.handoff?.sendWhenReady, 'the person took it over').toBe(false);
    } finally { composerDrafts.discard(key); }
  });

  // #2589 review 3: the sample's box can still be mounted for a render after its draft moved to the project; it must not take
  // the hand-off (it has no project to create the task in) — the project's box sends it.
  it('a box with no project never auto-sends a handed-over draft: the project box it was handed to does', async () => {
    const send = vi.fn();
    const draft = composerDrafts.forKey('sample-test');
    try {
      draft.setPrompt('周六下雨怎么办');
      draft.setHandoff({
        hiddenContext: 'the sample context',
        picked: { provider: 'codex', model: null, platformModel: null, effort: null, permissionMode: 'full-access', sessionView: 'general' },
        sendWhenReady: true,
      });
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: undefined, draftKey: 'sample-test', sendWithoutProject: send }))));
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(draft.handoff?.sendWhenReady, 'left for the project box').toBe(true);
    } finally { composerDrafts.discard('sample-test'); }
  });

  it('with no project yet, sending goes to sendWithoutProject (an agent picked, words written); blocked holds it', async () => {
    const send = vi.fn();
    mocks.prompt = '周六下雨怎么办';
    try {
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: undefined, draftKey: 'sample-test', sendWithoutProject: send }))));
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
      act(() => mocks.sessionFieldProps?.onSubmit?.());
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ provider: 'codex', prompt: '周六下雨怎么办' }));
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: undefined, draftKey: 'sample-test', sendWithoutProject: send, blocked: true }))));
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
    } finally { composerDrafts.discard('sample-test'); }
  });

  it('keeps an editable composer with no folder when no project exists', async () => {
    await renderPage();

    // One session is one Agent in the UI (2026-11-29), replacing the task naming of #563.
    expect(container.textContent).toContain('新建 Agent');
    expect(container.textContent).not.toContain('新建任务');
    expect(container.textContent).not.toContain('新建会话');
    expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('不用文件夹');
    expect(container.querySelector('[data-testid="active-session-composer"]')).not.toBeNull();
    expect(mocks.createSessionStateProjectId).toBe('implicit-task-home');
    expect(mocks.createSessionCallbackProjectId).toBe('implicit-task-home');
    expect(container.textContent).toContain('选其他文件夹…');
    // The older project picker is gone from this page (11-30 design).
    expect(container.textContent).not.toContain('未选择项目');
    expect(container.textContent).not.toContain('不使用项目');
    expect(container.textContent).not.toContain('新建项目');
  });

  // #7341 项目首页点中的文件夹 = 新会话从哪开工:它的 workspaceId 必须交到建会话那一步,缺省才落回项目根目录。
  it('starts the new session in the folder the project home picked', async () => {
    await act(async () => {
      root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', workspaceId: 'ws-attached' })));
    });
    expect(mocks.createSessionStateWorkspaceId).toBe('ws-attached');

    await act(async () => {
      root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1' })));
    });
    // 没选 = 项目根目录(这里的项目桩给的根目录是项目自己的 id)。
    expect(mocks.createSessionStateWorkspaceId).toBe('project-1');
  });

  it('puts the computer first and the folder second, the group page\'s pickers', async () => {
    await renderPage();
    const device = container.querySelector('[data-testid="group-agent-device-trigger"]');
    const folder = container.querySelector('[data-testid="group-agent-folder-trigger"]');
    expect(device?.textContent).toBe('本机');
    expect(device!.compareDocumentPosition(folder!) & 4).toBe(4);
    // 「在哪台电脑上干活」: this computer is checked and says so.
    const local = Array.from(container.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent === '本机这台电脑');
    expect(local?.getAttribute('aria-checked')).toBe('true');
  });

  it('keeps offline task composer device rows visible but disabled', async () => {
    const onSelect = vi.fn();
    await act(async () => {
      root.render(localized(React.createElement(MachinePicker, {
        size: 'compact',
        machines: [
          { id: 'device-online', label: 'Mac Studio', isLocal: false, isOnline: true },
          { id: 'device-offline', label: 'MacBook', isLocal: false, isOnline: false },
        ],
        selectedId: 'device-online',
        onSelect,
      })));
    });

    const online = container.querySelector('[data-device-id="device-online"]') as HTMLButtonElement;
    const offline = container.querySelector('[data-device-id="device-offline"]') as HTMLButtonElement;
    expect(online).not.toBeNull();
    expect(offline).not.toBeNull();
    expect(offline.disabled).toBe(true);
    await act(async () => offline.click());
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => online.click());
    expect(onSelect).toHaveBeenCalledWith('device-online');
  });

  it('新建页写了一半:切去某条会话(整页卸载)再点新建,写好的话还在;发送成功后不留', async () => {
    mocks.prompt = '写了一半的首句';
    await renderPage();
    await act(async () => root.render(localized()));

    mocks.prompt = null;
    await renderPage();
    expect(mocks.initialPrompt).toBe('写了一半的首句');

    await act(async () => composerDrafts.forKey(NEW_SESSION_DRAFT_KEY).take());
    await act(async () => mocks.onCreated?.({ projectId: 'implicit-task-home', sessionId: 'session-1' }));
    await act(async () => root.render(localized()));
    await renderPage();
    expect(mocks.initialPrompt).toBe('');
  });

  it('新建页与项目页各暂存各的:新建页的草稿不出现在项目页', async () => {
    mocks.prompt = '新建页的草稿';
    await renderPage();
    await act(async () => root.render(localized()));

    mocks.prompt = null;
    await renderProjectHome();
    expect(mocks.initialPrompt).toBe('');
    await act(async () => root.render(localized()));
    await renderPage();
    expect(mocks.initialPrompt).toBe('新建页的草稿');
  });

  it('keeps the folder optional when a project has one here', async () => {
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }];

    await renderPage();

    expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('不用文件夹');
    expect(container.querySelector('[data-testid="active-session-composer"]')).not.toBeNull();
    expect(mocks.createSessionStateProjectId).toBe('implicit-task-home');
    expect(mocks.createSessionCallbackProjectId).toBe('implicit-task-home');
    expect(container.querySelector('[role="menuitem"][title="/work/project-1"]')?.textContent).toBe('project-1');
  });

  it('a picked folder starts the agent there, in its project, on this page with the words kept', async () => {
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }];
    composerDrafts.set(NEW_SESSION_DRAFT_KEY, '继续实现这一段');
    await renderPage();

    const folder = container.querySelector<HTMLButtonElement>('[role="menuitem"][title="/work/project-1"]');
    await act(async () => folder!.click());

    expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('project-1');
    expect(mocks.createSessionStateProjectId).toBe('project-1');
    expect(mocks.createSessionStateWorkspaceId).toBe('ws-project-1');
    expect(mocks.createSessionCallbackProjectId).toBe('project-1');
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(composerDrafts.get(NEW_SESSION_DRAFT_KEY)).toBe('继续实现这一段');

    // 「不用文件夹」 goes back to the computer's task workspace.
    const none = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((item) => item.textContent === '不用文件夹');
    await act(async () => none!.click());
    expect(mocks.createSessionStateProjectId).toBe('implicit-task-home');
  });


  // #2412 review ①: picking a folder on a machine without one selects that machine only once the folder is attached.
  it('keeps the current machine when attaching a folder on another machine fails', async () => {
    const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue(['device-9']);
    const pickFolder = vi.spyOn(remoteHostsStore, 'pickFolder').mockResolvedValue('/srv/someone-elses-project');
    const device = vi.spyOn(remoteHostsStore, 'device').mockImplementation((id) => (id === 'device-9' ? { id, label: 'd9', hostKind: 'server', isOnline: true, lastSeenAt: null } as never : null));
    const connection = vi.spyOn(remoteHostsStore, 'connectionState').mockImplementation((id) => (id === 'device-9' ? 'connected' : 'offline') as never);
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }];
    try {
      runMachineCloud.remember.mockClear();
      await renderProjectHome();
      const picker = () => container.querySelector('[data-testid="composer-device-picker"]');
      expect(picker()?.getAttribute('data-selected-id')).toBe('local');
      const elsewhere = container.querySelector('[data-testid="composer-device-picker-elsewhere"] [data-device-id="device-9"]') as HTMLButtonElement;
      expect(elsewhere).not.toBeNull();
      // That machine cannot say what the folder is (no connection here): the attach plan fails, nothing is attached.
      await act(async () => { elsewhere.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(pickFolder).toHaveBeenCalledWith('device-9', '~');
      expect(picker()?.getAttribute('data-selected-id')).toBe('local');
      expect(runMachineCloud.remember).not.toHaveBeenCalled();
    } finally {
      pickable.mockRestore();
      pickFolder.mockRestore();
      device.mockRestore();
      connection.mockRestore();
    }
  });

  it('uses the agent and device chosen in Apps for the new task composer', async () => {
    remoteHostsStore.requestNewSession('a-previous-device');
    await act(async () => {
      root.render(localized(React.createElement(NewSessionPage, { agentSelection: { agentId: 'claude' } })));
    });
    expect(mocks.preferredProvider).toBe('claude');
  });

  // #2412 review ②: a machine picked on New task goes with the project only when it holds that project's folder.
  // Architecture review ④: it is handed to the project block that opens next, not written to the account settings —
  // those are written when a task is actually created on it.
  it('the computer menu ends with adding a device: Settings → Devices at the add step, and the device added is picked', async () => {
    const openAddMachine = vi.fn();
    const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue([]);
    // The store hears bridge changes on the window it started under (an earlier test's): hand it this one directly.
    const store = remoteHostsStore as unknown as { attach(bridge: RemoteHostsBridge | null): void };
    store.attach({
      openSessionHost: () => () => new Promise(() => {}),
      listDevices: () => [],
      subscribeDevices: () => () => {},
      openAddMachine,
    } as unknown as RemoteHostsBridge);
    try {
      await renderPage();
      const add = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((item) => item.textContent === '添加新设备…');
      await act(async () => add!.click());
      expect(openAddMachine).toHaveBeenCalledOnce();
      // The device added from here shows up: it is picked.
      pickable.mockReturnValue(['device-9']);
      await renderPage();
      expect(container.querySelector('[data-testid="group-agent-device-trigger"]')?.textContent).toBe('device-9');
    } finally {
      pickable.mockRestore();
      store.attach(null);
    }
  });

  it('a device added anywhere else leaves the picked computer alone', async () => {
    const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue([]);
    try {
      await renderPage();
      pickable.mockReturnValue(['device-9']);
      await renderPage();
      expect(container.querySelector('[data-testid="group-agent-device-trigger"]')?.textContent).toBe('本机');
    } finally {
      pickable.mockRestore();
    }
  });

  it('with no folder the starters need no file; a picked folder brings the folder ones (11-30 design)', async () => {
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }];
    await renderPage();
    expect(container.textContent).toContain('查个资料');
    expect(container.textContent).not.toContain('讲讲这个文件夹');
    await act(async () => container.querySelector<HTMLButtonElement>('[role="menuitem"][title="/work/project-1"]')!.click());
    expect(container.textContent).toContain('讲讲这个文件夹');
    expect(container.textContent).not.toContain('查个资料');
    await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((item) => item.textContent === '不用文件夹')!.click());
    for (const label of ['查个资料', '写一段发布说明', '想几个名字']) expect(container.textContent).toContain(label);
    expect(container.textContent).not.toContain('讲讲这个文件夹');
  });

  it('waits for a listed folder to open before selecting it and blocks submission until it succeeds', async () => {
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }];
    mocks.prompt = 'Explain the folder';
    let finish!: (result: Awaited<ReturnType<typeof openFolderProject>>) => void;
    vi.mocked(openFolderProject).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await renderPage();
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    const previousProject = mocks.createSessionCallbackProjectId;
    await act(async () => container.querySelector<HTMLButtonElement>('[role="menuitem"][title="/work/project-1"]')!.click());
    expect(openFolderProject).toHaveBeenCalledExactlyOnceWith(null, '/work/project-1');
    expect(mocks.createSessionCallbackProjectId).toBe(previousProject);
    expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
    expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('不用文件夹');
    await act(async () => finish({ projectId: 'project-1', folder: { projectId: 'project-1', workspaceId: 'ws-project-1', path: '/work/project-1' } } as Awaited<ReturnType<typeof openFolderProject>>));
    expect(mocks.createSessionCallbackProjectId).toBe('project-1');
    expect(mocks.createSessionStateWorkspaceId).toBe('ws-project-1');
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
  });

  it('keeps a listed folder unselected and blocks submission when opening or binding it fails', async () => {
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }];
    mocks.prompt = 'Explain the folder';
    vi.mocked(openFolderProject).mockRejectedValueOnce(new Error('Folder unavailable'));
    await renderPage();
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    const previousProject = mocks.createSessionCallbackProjectId;
    await act(async () => container.querySelector<HTMLButtonElement>('[role="menuitem"][title="/work/project-1"]')!.click());
    expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('不用文件夹');
    expect(mocks.createSessionCallbackProjectId).toBe(previousProject);
    expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
  });

  it('the folder used last comes first and says so; a send remembers the one picked', async () => {
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }, { id: 'project-2', state: 'mounted' }];
    folderMemory.value = { deviceId: 'this-computer', projectId: 'project-2', workspaceId: 'ws-project-2' };
    folderMemory.remember.mockClear();
    try {
      await renderPage();
      const rows = Array.from(container.querySelectorAll('[role="menuitem"][title]'));
      expect(rows.map((row) => row.getAttribute('title'))).toEqual(['/work/project-2', '/work/project-1']);
      expect(rows[0]?.textContent).toBe('project-2上次用的');
      expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('project-2');
      await act(async () => mocks.onCreated?.({ projectId: 'project-2', sessionId: 's-1' }));
      expect(folderMemory.remember).toHaveBeenCalledWith('tester', NEW_SESSION_DRAFT_KEY, { deviceId: 'this-computer', projectId: 'project-2', workspaceId: 'ws-project-2' });
    } finally {
      folderMemory.value = undefined;
    }
  });

  it('every device on the account is listed; one offline reads dimmed and says 离线', async () => {
    const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue(['device-9']);
    const device = vi.spyOn(remoteHostsStore, 'device').mockImplementation((id) => (id === 'device-9' ? { id, label: 'd9', isOnline: false } as never : null));
    try {
      await renderPage();
      const row = Array.from(container.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent?.startsWith('d9'));
      expect(row?.textContent).toBe('d9离线');
    } finally {
      pickable.mockRestore();
      device.mockRestore();
    }
  });

  it('the pickers sit on the page with no strip behind them', async () => {
    await renderPage();
    const tray = container.querySelector('[data-testid="group-agent-device-trigger"]')!.parentElement as HTMLElement;
    expect(tray.style.backgroundColor).toBe('');
  });

  it('lists only the folders on the chosen computer', async () => {
    machineRegistry.register('device-9', ['project-remote']);
    const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue(['device-9']);
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }, { id: 'project-remote', state: 'mounted' }];
    try {
      await renderPage();
      const listed = () => Array.from(container.querySelectorAll('[role="menuitem"][title]')).map((item) => item.getAttribute('title'));
      expect(listed()).toEqual(['/work/project-1']);
      const elsewhere = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((item) => item.textContent === 'device-9');
      await act(async () => elsewhere!.click());
      expect(listed()).toEqual(['/work/project-remote']);
      expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('不用文件夹');
    } finally {
      pickable.mockRestore();
      machineRegistry.forgetMachine('device-9');
    }
  });

  // 项目与机器解耦:账号上一个文件夹都没有的项目也列出来(identity.list_my_projects)。每个项目都有 ›:有文件夹的列「设备 · 路径」,
  // 没有能用文件夹的给「在某台设备上选择文件夹」;绑在这一端没加载的设备上的,列成灰的「暂不可用」,而不是当成没有文件夹。


  it('从项目页切回不使用项目,带上该项目首句', async () => {
    mocks.prompt = '暂时脱离项目处理';
    await renderProjectHome();
    const skip = Array.from(container.querySelectorAll('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === '不使用项目'
    ) as HTMLButtonElement;
    expect(skip).toBeDefined();
    await act(async () => skip.click());
    expect(mocks.navigate).toHaveBeenCalledWith('new-session');
    await act(async () => root.render(localized()));
    mocks.prompt = null;
    await renderPage();
    expect(mocks.initialPrompt).toBe('暂时脱离项目处理');
    expect(mocks.createSessionCallbackProjectId).toBe('implicit-task-home');
  });

  // owner 2026-10-19:项目跨设备,设备选择圈定范围;具体执行设备跟随所选文件夹。
  it('项目页共用新建托盘,机器是「在哪台跑」的单选,默认本机(有文件夹)', async () => {
    mocks.orderedProjects = [
      { id: 'project-1', state: 'mounted' },
      { id: 'project-2', state: 'mounted' }
    ];
    await renderProjectHome();
    expect(container.querySelector('[data-testid="composer-device-picker"]')?.getAttribute('data-selected-id')).toBe('local');
    expect(container.querySelector('[data-testid="composer-device-picker"]')?.textContent).toContain('本机');
    // 项目预选这一个;这一页就是它的,没有「未选择项目」。
    expect(container.textContent).not.toContain('未选择项目');
    expect(mocks.createSessionCallbackProjectId).toBe('project-1');
    expect(container.querySelector('[data-testid="active-session-composer"]')).not.toBeNull();

    // 换一个项目 = 去那个项目的页面。
    const other = container.querySelector<HTMLButtonElement>('[data-workspace-id="ws-project-2"]')!;
    await act(async () => other.click());
    expect(mocks.navigate).toHaveBeenCalledWith('project', { projectId: 'project-2' });
  });

  it('项目页可切换只有远端文件夹的项目,在哪台跑如实标离线', async () => {
    // 产品里别的机器的项目只经远程主机那座桥登记进来;桥在、那台机器连不上(开线一直不回)= 离线。
    const removeBridge = installRemoteHostsBridge({
      openSessionHost: () => () => new Promise(() => {}),
      listDevices: () => [],
      subscribeDevices: () => () => {},
    } as unknown as RemoteHostsBridge);
    machineRegistry.register('device-9', ['project-remote']);
    mocks.projectId = 'project-remote';
    mocks.orderedProjects = [{ id: 'project-remote', state: 'mounted' }, { id: 'project-1', state: 'mounted' }];
    try {
      await renderProjectHome();
      // 项目与机器解耦:托盘上是「在哪台跑」的选择器,默认选有这个项目文件夹的那台(只有 device-9 有)。
      expect(container.querySelector('[data-testid="composer-device-picker"]')?.getAttribute('data-selected-id')).toBe('device-9');
      expect(container.textContent).toContain('离线');
      // 那台机器用不了:输入框下面没有行内字(它一变输入框就动),原因在统一提示条里说,发送照样挡住。
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ key: 'machine:device-9', tier: 'error', ongoing: true }));
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      const projects = Array.from(container.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim());
      expect(projects).toContain('project-remote');
      expect(projects).toContain('project-1');
    } finally {
      machineRegistry.forgetMachine('device-9');
      removeBridge();
    }
  });

  it('本机的项目选择器保留已有项目，也可以不用项目', async () => {
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }];
    await act(async () => {
      root.render(localized(React.createElement(ComposerProjectPicker, { selectedId: undefined, onSelect: vi.fn() })));
    });
    expect(container.querySelector('[data-testid="project-create-blank"]')).toBeNull();
    expect(container.textContent).toContain('不使用项目');
    expect(container.querySelector('[data-testid="project-picker-item"]')).not.toBeNull();
    expect(mocks.showAddProjectModal).not.toHaveBeenCalled();
  });

  // 项目与机器解耦:选择器只列 accountProjectsStore 里的项目 —— 本机有文件夹的、哪台上都没有文件夹的、文件夹只在一台离线机器上的。
  it('lists exactly the account projects: a folder here, no folder anywhere, a folder only on an offline machine', async () => {
    const { accountProjectsStore } = await import('@renderer/features/projects/stores/account-projects-store');
    const onSelect = vi.fn();
    machineRegistry.register('device-off', ['project-offline']);
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }, { id: 'project-offline', state: 'mounted' }];
    (accountProjectsStore as unknown as { extra: AccountProject[] }).extra = [{ chatId: 'chat-empty', name: 'paper', archived: false, activeAt: '2026-01-01T00:00:00.000Z', bindings: [] }];
    try {
      await act(async () => {
        root.render(localized(React.createElement(ComposerProjectPicker, { selectedId: undefined, onSelect })));
      });
      const listed = Array.from(container.querySelectorAll('[data-chat-id]'));
      expect(listed.map((item) => [item.getAttribute('data-chat-id'), item.textContent?.trim()])).toEqual([
        ['chat-project-1', 'project-1'],
        ['chat-project-offline', 'project-offline'],
        ['chat-empty', 'paper暂无文件夹'],
      ]);
      expect(listed.map((item) => item.getAttribute('data-testid'))).toEqual(['project-picker-item', 'project-picker-item', 'project-picker-item']);
      // Picking a folder in › selects the project (the folder's device and path are what the row says).
      const folder = container.querySelector<HTMLButtonElement>('[data-workspace-id="ws-project-offline"]')!;
      expect(folder.getAttribute('data-device-id')).toBe('device-off');
      await act(async () => folder.click());
      expect(onSelect).toHaveBeenCalledWith('project-offline');
    } finally {
      act(() => {
        machineRegistry.forgetMachine('device-off');
        (accountProjectsStore as unknown as { extra: AccountProject[] }).extra = [];
      });
    }
  });

  it('shows the read error with a retry above the last list when the account projects cannot be read', async () => {
    const { accountProjectsStore } = await import('@renderer/features/projects/stores/account-projects-store');
    mocks.orderedProjects = [{ id: 'project-1', state: 'mounted' }];
    const { runInAction } = await import('mobx');
    runInAction(() => { accountProjectsStore.status = 'error'; });
    try {
      await act(async () => {
        root.render(localized(React.createElement(ComposerProjectPicker, { selectedId: undefined, onSelect: vi.fn() })));
      });
      expect(container.querySelector('[data-testid="account-projects-error"]')).not.toBeNull();
      // The list is the same source's last read (as in the sidebar), not a local stitch: it stays under the error line.
      expect([...container.querySelectorAll('[data-chat-id]')].map((row) => row.getAttribute('data-chat-id'))).toEqual(['chat-project-1']);
    } finally {
      act(() => runInAction(() => { accountProjectsStore.status = 'ready'; }));
    }
  });


});

describe('remoteInstallNote(#6264 别的机器上没装的家:建会话时那边当场装)', () => {
  const translate = ((key: string, values?: Record<string, unknown>) => {
    const table: Record<string, string> = {
      'remoteHost.installOnCreate': '{agent} 还没装在 {device} 上 —— 发送后会先在那台机器上装好,再开会话。',
      'remoteHost.installing': '正在 {device} 上安装 {agent}…',
      'remoteHost.installingDetail': '正在 {device} 上安装 {agent}，{progress}',
      'agentsPage.phaseDownloading': '下载中',
    };
    return (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ''));
  }) as never;
  const gemini = { id: 'gemini', name: 'Gemini CLI', reading: 'not-detected' };

  it('选了那边没装的:说发送后会先在那台机器上装', () => {
    expect(remoteInstallNote(gemini, 'd22', null, translate)?.text).toBe('Gemini CLI 还没装在 d22 上 —— 发送后会先在那台机器上装好,再开会话。');
  });

  it('那边装着的:什么都不说', () => {
    expect(remoteInstallNote({ ...gemini, reading: 'installed' }, 'd22', null, translate)).toBeNull();
  });

  it('发送后在装:先说在装,有读数就接上真实进度与比例', () => {
    expect(remoteInstallNote(gemini, 'd22', { harness: 'gemini', progress: null }, translate)).toEqual({
      text: '正在 d22 上安装 Gemini CLI…',
      ratio: null,
    });
    const note = remoteInstallNote(
      gemini,
      'd22',
      { harness: 'gemini', progress: { providerId: 'gemini', phase: 'downloading', bytesDone: 1024 * 1024, bytesTotal: 4 * 1024 * 1024, elapsedMs: 800 } },
      translate
    );
    expect(note?.text).toContain('正在 d22 上安装 Gemini CLI，下载中');
    expect(note?.ratio).toBeCloseTo(0.25);
  });
});
