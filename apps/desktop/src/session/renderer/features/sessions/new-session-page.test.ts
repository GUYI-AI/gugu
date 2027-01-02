// @vitest-environment jsdom
import { runInAction } from 'mobx';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareProductTourTask, useProductTourTask, type ProductTourTask } from '@/lib/productTourTask';
import { resolveSessionProviderSelection } from '@shared/core/sessions/provider-selection';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation';
import { followRendererSession, queryClient } from '@/lib/replica';
import { resourceUsage } from '@/lib/usage/resources';
import '@/i18n/registerContactsCatalog';
import { setLocalePreference } from '@/i18n';
import type { SessionFailure } from '@renderer/features/sessions/stores/session-failure';
import { homeView } from '@renderer/app/home-view';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { NewSessionPage } from './new-session-page';
import { agentInstallationStatus } from '@renderer/lib/stores/agent-replicas';
import type { AgentInstallationStatus } from '@shared/core/agents/agent-payload';
import { NewSessionComposer } from './new-session-composer';
import { AgentCreationBlock } from './agent-creation-block';
import { ComposerFolderPicker } from './composer-device-folder-pickers';
import { openFolderProject } from './open-folder-project';
import { remoteInstallNote, useRemoteInstallBeforeCreate } from './remote-install-before-create';
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import type { RemoteHostsBridge } from '@shared/remote-hosts';
import { getSessionWorkspaceActionOrder, sessionWorkspaceActionBlocked } from './pane-empty-state';
import { registerWorkspaceBackend, type WorkspaceBackend } from './workspace-backend/workspace-backend';
import { ShellTitlebar } from '@renderer/lib/components/titlebar/shell-titlebar';
import { NEW_SESSION_DRAFT_KEY, composerDrafts } from './composer-drafts';
import { cancelComposerVerb } from './composer-verb-tag';
import { readComposerVerb, setComposerVerb, takeComposerCarry } from '@/lib/composerVerbBridge';

const mocks = vi.hoisted(() => ({
  agentLimit: null as number | null,
  realMenus: false,
  tourInstalled: null as null | string[],
  registered: vi.fn(),
  preferredProvider: undefined as string | undefined,
  rememberConfiguration: undefined as boolean | undefined,
  notify: vi.fn(),
  dismissNotice: vi.fn(),
  showAddProjectModal: vi.fn(),
  createSessionStateProjectId: undefined as string | undefined,
  createSessionStateOptions: undefined as
    | { requireGeneratedName?: boolean; runInProjectDir?: boolean }
    | undefined,
  hasPictureUpload: false,
  createSessionCallbackProjectId: undefined as string | undefined,
  createSessionStateWorkspaceId: undefined as string | null | undefined,
  projectType: 'local' as 'local' | 'ssh',
  projectId: 'project-1',
  setProjectView: vi.fn(),
  navigate: vi.fn(),
  currentView: 'project' as 'project' | 'task',
  sessionFieldProps: null as null | { showAutoApproveToggle?: boolean; canSubmit?: boolean; onSubmit?: () => void },
  deliveryError: null as SessionFailure | null,
  // null = 输入框里就是挂上时读到的那份(真 hook 的 useState(initialPrompt));字符串 = 用户打进去的。
  prompt: null as string | null,
  initialPrompt: undefined as string | undefined,
  onCreated: undefined as undefined | ((result: { projectId: string; sessionId: string }) => void),
  handleCreateSession: vi.fn(),
  sessionSettings: { state: 'value', value: { autoApproveByDefault: false }, stale: false, error: null } as
    | { state: 'value'; value: object; stale: boolean; error: null } | { state: 'error'; error: Error },
  reloadSettings: vi.fn(),
  sessionView: 'general' as 'general' | 'code',
  // The chosen agent's models are read (`InitialSessionState.modelKnown`).
  modelKnown: true,
  providerError: null as string | null
}));

vi.mock('@/lib/connection', () => import('../../../../../../../tests/support/quietConnection'));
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
  projectDisplayName: (store: { name?: string } | undefined) => store?.name,
  projectViewKind: () => 'ready',
  getProjectManagerStore: () => ({ projects: new Map() })
}));

vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getRegisteredSessionData: mocks.registered,
  getSessionPageStore: vi.fn()
}));

// 提示走全 app 唯一的出口(#137);这里只看「发了什么」,不挂提示条。
vi.mock('@/lib/notices', () => ({ notify: mocks.notify, dismissNotice: mocks.dismissNotice }));
vi.mock('@/lib/usage/useResourcePricing', () => ({ useResourcePricing: () => null }));

vi.mock('@renderer/features/sessions/create-session-modal/use-create-session-callback', () => ({
  useCreateSessionCallback: ({ selectedProjectId, onCreated, initialSession, savePicture }: {
    savePicture?: unknown;
    selectedProjectId?: string;
    initialSession?: { provider: string | null };
    onCreated?: typeof mocks.onCreated;
  }) => {
    mocks.hasPictureUpload = !!savePicture;
    mocks.createSessionCallbackProjectId = selectedProjectId;
    mocks.onCreated = onCreated;
    // As the real hook: no project (no folder chosen yet) means nothing to create in.
    return { handleCreateSession: mocks.handleCreateSession, canCreate: Boolean(mocks.createSessionCallbackProjectId) && (mocks.tourInstalled === null || !!initialSession?.provider), deliveryError: mocks.deliveryError };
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

vi.mock('@renderer/features/sessions/session-config/initial-session-field', () => ({
  InitialSessionField: (props: { showAutoApproveToggle?: boolean; canSubmit?: boolean; onSubmit?: () => void }) => {
    mocks.sessionFieldProps = props;
    return React.createElement('div', { 'data-testid': 'active-session-composer', 'data-region': 'composer' },
      React.createElement('textarea', { 'aria-label': 'Task words', defaultValue: mocks.prompt ?? mocks.initialPrompt ?? '' }));
  }
}));

vi.mock('@renderer/features/sessions/session-config/initial-session-section', () => ({
  useInitialSessionState: (...args: unknown[]) => {
    const options = args[3] as { remoteInstall?: { machine: Parameters<typeof useRemoteInstallBeforeCreate>[0] }; initialPrompt?: string; preferredProvider?: string; rememberConfiguration?: boolean; draft?: ReturnType<typeof composerDrafts.forKey> } | undefined;
    if (options?.draft && mocks.prompt !== null) options.draft.setPrompt(mocks.prompt);
    mocks.initialPrompt = options?.draft?.prompt ?? options?.initialPrompt;
    mocks.preferredProvider = options?.preferredProvider;
    mocks.rememberConfiguration = options?.rememberConfiguration;
    const provider = mocks.tourInstalled === null ? options?.preferredProvider ?? 'codex' : resolveSessionProviderSelection({
      defaultProviderId: null, providerOverride: null, knownProviderIds: ['codex', 'claude'],
      installedProviderIds: mocks.tourInstalled, availabilityKnown: true,
    }).providerId;
    return {
      provider,
      sessionView: mocks.sessionView,
      modelKnown: mocks.modelKnown,
      providerError: mocks.providerError,
      prompt: mocks.prompt ?? mocks.initialPrompt ?? '',
      remoteInstall: useRemoteInstallBeforeCreate(options?.remoteInstall?.machine ?? null, provider),
      // 「这一轮带了内容」把待发附件一并算上,所以这份替身也必须有附件。
      attachments: options?.draft?.attachments ?? [],
    };
  }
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

// This computer, as the local host knows it.
vi.mock('@/store/thisDevice', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/store/thisDevice')>()), useThisDeviceId: () => 'this-computer' }));

// The shared Menu opens its popups on demand; drawn flat here so a test can read and click every row.
vi.mock('@/components/ui/Menu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/Menu')>();
  type Props = { children?: React.ReactNode; [key: string]: unknown };
  const passthrough = ({ children }: Props) => React.createElement(React.Fragment, null, children);
  return {
    ...actual,
    DropdownMenu: {
      ...actual.DropdownMenu,
      Root: (props: Props) => mocks.realMenus ? React.createElement(actual.DropdownMenu.Root, props) : passthrough(props),
      Content: (props: Props) => mocks.realMenus ? React.createElement(actual.DropdownMenu.Content, props) : passthrough(props),
      Trigger: ({ children, ...props }: Props) => mocks.realMenus ? React.createElement(actual.DropdownMenu.Trigger, props, children) : React.createElement('button', { type: 'button', ...props }, children),
    },
    MenuItem: (props: Props) => {
      if (mocks.realMenus) return React.createElement(actual.MenuItem, props as React.ComponentProps<typeof actual.MenuItem>);
      const { children, shortcut, checked, onClick, disabled, title } = props;
      return React.createElement('button', {
        type: 'button', role: 'menuitem', title, disabled, className: props.className, 'data-testid': props['data-testid'], 'aria-checked': checked as boolean | undefined, onClick: disabled ? undefined : onClick,
      }, children as React.ReactNode, shortcut as React.ReactNode);
    },
    MenuSearch: (props: Props) => mocks.realMenus ? React.createElement(actual.MenuSearch, props as React.ComponentProps<typeof actual.MenuSearch>) : React.createElement('input', { placeholder: props.placeholder }),
    MenuSeparator: (props: Props) => mocks.realMenus ? React.createElement(actual.MenuSeparator, props) : null,
    MenuSubmenu: (props: Props) => mocks.realMenus ? React.createElement(actual.MenuSubmenu, props as React.ComponentProps<typeof actual.MenuSubmenu>)
      : React.createElement('div', { role: 'group', 'aria-label': props.label as string, 'data-testid': props['data-testid'] }, props.children),
  };
});

// The creation block remembers the last computer and folder in the account's own settings (no backend here).
const folderMemory = vi.hoisted(() => ({ remember: vi.fn(async () => ({})), value: undefined as undefined | { deviceId: string; path?: string }, error: null as Error | null }));
vi.mock('./open-folder-project', () => ({ openFolderProject: vi.fn() }));
// The folder dialog: the person cancels it unless a case answers otherwise.
const folderDialog = vi.hoisted(() => ({ open: vi.fn(async (): Promise<string | null> => null) }));
vi.mock('@renderer/lib/ipc', async (original) => {
  const real = await original<typeof import('@renderer/lib/ipc')>();
  return { ...real, rpc: new Proxy(real.rpc, { get: (target, key) => key === 'app'
    ? new Proxy((target as unknown as { app: object }).app, { get: (app, name) => name === 'openSelectDirectoryDialog' ? folderDialog.open : Reflect.get(app, name) })
    : Reflect.get(target, key) }) };
});
// The creation block reads my mounts in the group (groupMounts.ts): none unless a case mounts some, or the block mounts
// one (identity.mount_group_folder, recorded here); no cloud is here.
const myMountRows = vi.hoisted(() => ({ rows: [] as Record<string, string>[] }));
vi.mock('@/components/usage/AgentArchiveList', () => ({ AgentArchiveList: () => null }));
vi.mock('@/store/auth', async (original) => ({ ...await original<object>(), useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('@/lib/supabase', () => ({
  dataClient: {},
  getCurrentAuthUserId: () => null,
  identityDb: {
    rpc: async (fn: string, args?: { p_device_id: string; p_chat_id: string; p_path: string }) => {
      if (fn === 'mount_group_folder' && args) {
        myMountRows.rows.push({ chat_id: args.p_chat_id, device_id: args.p_device_id, path: args.p_path, created_at: '2026-12-04T10:00:00Z' });
        return { data: true, error: null };
      }
      return { data: fn === 'list_my_mounts' ? myMountRows.rows : [], error: null };
    },
  },
  chatDb: { rpc: async (fn: string) => ({ data: fn === 'resource_usage' ? {
    group_id: null, evaluated_at: '2033-02-03T12:00:00Z', expires_at: null,
    items: [{ key: 'agent_total', label: 'Agents', unit: 'count', used: 17, limit: mocks.agentLimit,
      reserved: 0, warning: false, shared: false, observe_only: false, overage: 0, resets_at: null, message: null }],
  } : [], error: null }) },
}));
vi.mock('./group-agent-folder', () => ({
  useGroupFolderMemory: () => ({ userId: 'tester', memory: folderMemory.error ? { state: 'error', error: folderMemory.error } : { state: 'value', value: folderMemory.value, error: null } }),
  rememberGroupFolder: folderMemory.remember,
  noteGroupAgentFolder: vi.fn(),
  retryGroupFolderMemory: vi.fn(),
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
    // The group page's folders are replica entries of the signed-in account.
    followRendererSession('SIGNED_IN', 'tester');
    mocks.showAddProjectModal.mockReset();
    mocks.notify.mockReset();
    mocks.dismissNotice.mockReset();
    mocks.createSessionStateProjectId = undefined;
    mocks.createSessionStateOptions = undefined;
    mocks.createSessionCallbackProjectId = undefined;
    mocks.projectType = 'local';
    mocks.projectId = 'project-1';
    mocks.setProjectView.mockReset();
    mocks.navigate.mockReset();
    mocks.currentView = 'project';
    mocks.sessionFieldProps = null;
    mocks.realMenus = false;
    mocks.prompt = null;
    mocks.agentLimit = null;
    mocks.sessionView = 'general';
    mocks.initialPrompt = undefined;
    mocks.onCreated = undefined;
    mocks.handleCreateSession.mockReset();
    mocks.sessionSettings = { state: 'value', value: { autoApproveByDefault: false }, stale: false, error: null };
    mocks.reloadSettings.mockReset();
    mocks.modelKnown = true;
    vi.mocked(openFolderProject).mockReset().mockImplementation(async (_machine, path) => {
      const projectId = path.split('/').pop()!;
      return { projectId, folder: { projectId, workspaceId: `ws-${projectId}`, path } } as Awaited<ReturnType<typeof openFolderProject>>;
    });
    // The draft now holds the folder picked too: each case starts from a fresh one.
    composerDrafts.discard(NEW_SESSION_DRAFT_KEY);
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost'
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    // 项目级动作(「在哪里打开项目」)里的 Select/Tooltip 会做 instanceof Element / Node 判断。
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('Node', dom.window.Node);
    vi.stubGlobal('Event', dom.window.Event);
    vi.stubGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
    vi.stubGlobal('MutationObserver', dom.window.MutationObserver);
    vi.stubGlobal('PointerEvent', dom.window.MouseEvent);
    vi.stubGlobal('navigator', dom.window.navigator);
    installOwnedAgentEntry({ open: () => false, owns: (peer) => peer === 'my-agent' });
    publishChatSummaries([
      { id: 'task-dm', kind: 'dm', peer_user_id: 'my-agent' },
      { id: 'other-dm', kind: 'dm', peer_user_id: 'other' },
      { id: 'group-1', kind: 'group' }, { id: 'group-2', kind: 'group' },
    ].map(chat => ({ ...chat, calls: 0, first_unread: null })));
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
    dom.window.requestAnimationFrame = globalThis.requestAnimationFrame;
    dom.window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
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

  afterEach(() => {
    act(() => root.unmount());
    myMountRows.rows = [];
    folderMemory.value = undefined;
    queryClient.clear();
    vi.unstubAllGlobals();
    dom.window.close();
  });

  it.each([
    [['claude', 'codex'], 'codex'],
    [['claude'], 'claude'],
    [[], undefined],
  ] as const)('tour prefill reuses this composer and the usable local preference (%s)', async (available, expected) => {
    agentInstallationStatus.set([null], ['codex', 'claude'].map(id => ({ id, reading: available.includes(id as never) ? 'installed' : 'not-detected' })) as AgentInstallationStatus[]);
    const key = 'guided-task';
    const draft = composerDrafts.forKey(key);
    const tourTask = { chatId: 'group-1', prompt: 'Read this folder and save README.md.' };
    try {
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key, tourTask }))));
      expect(draft.prompt).toBe(tourTask.prompt);
      expect(mocks.initialPrompt).toBe(tourTask.prompt);
      expect(mocks.preferredProvider).toBe(expected);
      expect(mocks.rememberConfiguration).toBe(false);
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
      // The guide does not replace later edits, including clearing the field on purpose.
      await act(async () => draft.setPrompt('my revised task'));
      expect(draft.prompt).toBe('my revised task');
      await act(async () => draft.setPrompt(''));
      expect(draft.prompt).toBe('');
    } finally { composerDrafts.discard(key); }
  });

  it('releases a remote wait on Skip and lets the same open composer take a new guide', async () => {
    agentInstallationStatus.set([null], []);
    const key = 'guided-remote-wait';
    const draft = composerDrafts.forKey(key);
    const task: ProductTourTask = { chatId: 'group-1', prompt: 'original', waitingForHost: {
      id: 'host', label: 'Remote', attempt: { projectId: 'project-1', sessionId: 'lost', cardId: 'card' },
    } };
    function GuidedComposer() {
      const tourTask = useProductTourTask(task.chatId);
      return React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key, tourTask });
    }
    let skip = prepareProductTourTask(task);
    try {
      await act(async () => root.render(localized(React.createElement(GuidedComposer))));
      await act(async () => draft.setPrompt('my next message'));
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      await act(async () => skip());
      expect(task.waitingForHost).toBeUndefined();
      expect(container.querySelector('[data-testid="active-session-composer"]')).not.toBeNull();
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
      expect(mocks.rememberConfiguration).toBe(true);
      expect(draft.prompt).toBe('my next message');
      await act(async () => draft.setPrompt(''));
      await act(async () => { skip = prepareProductTourTask({ chatId: task.chatId, prompt: 'new guide' }); });
      expect(draft.prompt).toBe('new guide');
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
    } finally { await act(async () => skip()); composerDrafts.discard(key); }
  });

  it('finishes the waiting draft once, only when the submitted session is registered', async () => {
    agentInstallationStatus.set([null], []);
    const key = 'guided-remote-confirm';
    const attempt = { projectId: 'project-1', sessionId: 'lost', cardId: 'card' };
    const confirm = vi.fn(), created = vi.fn();
    const task: ProductTourTask = { chatId: 'group-1', prompt: 'original', waitingForHost: {
      id: 'host', label: 'Remote', attempt, confirm,
    } };
    const skip = prepareProductTourTask(task);
    const render = (placeholder: string) => root.render(localized(React.createElement(NewSessionComposer, {
      projectId: 'project-1', draftKey: key, tourTask: task, onSessionCreated: created, placeholder,
    })));
    try {
      await act(async () => render('waiting'));
      expect(mocks.registered).toHaveBeenCalledWith(attempt.projectId, attempt.sessionId);
      expect(confirm).not.toHaveBeenCalled();
      expect(created).not.toHaveBeenCalled();
      mocks.registered.mockReturnValue({ id: attempt.sessionId });
      await act(async () => render('connected'));
      await act(async () => render('settled'));
      expect(confirm).toHaveBeenCalledOnce();
      expect(created).toHaveBeenCalledExactlyOnceWith(attempt);
      expect(task.waitingForHost).toBeUndefined();
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
    } finally { mocks.registered.mockReset(); skip(); composerDrafts.discard(key); }
  });

  it('reports pending installs before auto-selection and never flashes a name once an engine is usable', async () => {
    const installQuery = new QueryClient();
    const task: ProductTourTask = { chatId: 'group-1', prompt: 'Write a README in this folder.' };
    const key = 'guided-install';
    const cleanup = prepareProductTourTask(task);
    const observed: Array<string | undefined> = [];
    const notice = () => observed.push(task.creation?.installing);
    window.addEventListener('gugu:tour-task-changed', notice);
    const applyReading = (installed: readonly string[]) => agentInstallationStatus.set([null],
      ['codex', 'claude'].map((id) => ({ id, reading: installed.includes(id) ? 'installed' : 'not-detected' })) as AgentInstallationStatus[]);
    // Same TanStack mutation channel that useAgentInstallationStatuses uses for all install entry points.
    const finishes: Array<() => Promise<void>> = [];
    const install = (id: string, action = 'install') => {
      let complete!: () => void;
      const mutation = installQuery.getMutationCache().build(installQuery, {
        mutationKey: ['agents', action, 'local'],
        mutationFn: () => new Promise<void>((resolve) => { complete = resolve; }),
      });
      const done = mutation.execute({ id });
      const finish = async () => { complete(); await done; };
      finishes.push(finish);
      return finish;
    };
    const render = () => root.render(React.createElement(QueryClientProvider, { client: installQuery },
      React.createElement(SessionLocalizationProvider, null,
        React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key, tourTask: task, placeholder: mocks.tourInstalled?.join(',') }))));
    const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
    try {
      mocks.tourInstalled = [];
      mocks.prompt = task.prompt;
      applyReading([]);
      await act(async () => render());
      expect(mocks.preferredProvider).toBeUndefined();
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      expect(task.creation).toBeUndefined();

      await act(async () => { install('codex', 'update'); });
      await settle();
      expect(task.creation).toBeUndefined();

      let finishClaude!: () => Promise<void>;
      let finishCodex!: () => Promise<void>;
      await act(async () => { finishClaude = install('claude'); });
      await settle();
      expect(task.creation?.installing?.toLowerCase()).toBe('claude');
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      await act(async () => { finishCodex = install('codex'); });
      await settle();
      expect(task.creation?.installing?.toLowerCase()).toBe('codex');
      expect(mocks.preferredProvider).toBeUndefined();

      // The installed replica can arrive while the install call is still pending, and before the composer auto-selects.
      observed.length = 0;
      await act(async () => { applyReading(['codex']); render(); });
      await settle();
      expect(task.creation).toBeUndefined();
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      mocks.tourInstalled = ['codex'];
      await act(async () => render());
      expect(mocks.preferredProvider).toBe('codex');
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
      expect(task.creation).toBeUndefined();
      await act(async () => { await finishCodex(); await finishClaude(); });
      await settle();
      expect(observed).not.toHaveLength(0);
      expect(observed.every((value) => value === undefined)).toBe(true);
    } finally {
      mocks.tourInstalled = null;
      mocks.prompt = null;
      window.removeEventListener('gugu:tour-task-changed', notice);
      await act(async () => { await Promise.all(finishes.map((finish) => finish())); });
      cleanup();
      composerDrafts.discard(key);
      installQuery.clear();
    }
  });

  it('replay preserves an existing draft, attachments, and a failed first send instead of reseeding or auto-sending', async () => {
    agentInstallationStatus.set([null], []);
    const key = 'guided-existing';
    const draft = composerDrafts.forKey(key);
    draft.setPrompt('my own words');
    const file = new File(['image'], 'own.png');
    draft.setPending([{ chip: { id: 'own-image', name: 'own.png', kind: 'image' }, file }]);
    const tourTask = { chatId: 'group-1', prompt: 'The suggested first task.' };
    try {
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key, tourTask }))));
      expect(draft.prompt).toBe('my own words');
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
      expect(draft.pending[0]?.file).toBe(file);
      mocks.deliveryError = { kind: 'raw', detail: 'send rejected' };
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key, tourTask }))));
      expect(draft.prompt).toBe('my own words');
      expect(draft.pending[0]?.file).toBe(file);
      expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ key: 'session-create:guided-existing', tier: 'error' }));
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
    } finally { composerDrafts.discard(key); }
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
    draft.unsent.push({ projectId: 'project-1', sessionId: 'old-task' });
    draft.setDeliveryError({ kind: 'raw', detail: 'old failure' });
    setComposerVerb('chat-cancel', 'task');

    cancelComposerVerb('chat-cancel', key);

    expect(readComposerVerb('chat-cancel')).toBeNull();
    expect(takeComposerCarry('chat-cancel')).toBe('carry these words');
    const reopened = composerDrafts.forKey(key);
    expect(reopened).not.toBe(draft);
    expect(reopened.prompt).toBe('');
    expect(reopened.pending).toEqual([]);
    expect(reopened.unsent).toEqual([]);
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


  it('settings that could not be read say so with a retry where the composer goes (❌ a placeholder for ever)', async () => {
    mocks.sessionSettings = { state: 'error', error: new Error('settings unreadable') };
    await renderPage();
    const failed = container.querySelector('[data-read-failed]');
    expect(failed?.textContent).toContain('settings unreadable');
    await act(async () => { failed!.querySelector('button')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    expect(mocks.reloadSettings).toHaveBeenCalledTimes(1);
  });

  it('stays silent while nothing has failed', async () => {
    await renderPage();

    expect(container.querySelector('[data-testid="create-delivery-error"]')).toBeNull();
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


  // #2569 a first-screen card's words: pressing the card was pressing send.
  it('sends a handed-over draft once, as soon as the box can; not again, and not after the person edits it', async () => {
    const key = 'handoff-test';
    const draft = composerDrafts.forKey(key);
    const handoff = { sendWhenReady: true };
    try {
      draft.setPrompt('周六下雨怎么办');
      draft.setHandoff(handoff);
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key }))));
      expect(mocks.handleCreateSession).toHaveBeenCalledOnce();
      expect(draft.handoff).toMatchObject({ sendWhenReady: false });
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key, placeholder: 'again' }))));
      expect(mocks.handleCreateSession).toHaveBeenCalledOnce();

      draft.setHandoff({ ...handoff, sendWhenReady: true });
      draft.setPrompt('周日下雨怎么办');
      expect(draft.handoff?.sendWhenReady, 'the person took it over').toBe(false);
    } finally { composerDrafts.discard(key); }
  });

  it('a first-screen card whose words cannot be sent stops waiting and leaves them in the box', async () => {
    const key = 'stuck-card-test';
    const draft = composerDrafts.forKey(key);
    const show = () => act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: key }))));
    try {
      draft.setPrompt('chart this file');
      draft.setHandoff({ sendWhenReady: true, words: 'chart this file' });
      mocks.modelKnown = false;
      mocks.providerError = 'not available';
      await show();
      expect(draft.handoff?.sendWhenReady, 'still being read').toBe(true);
      mocks.modelKnown = true;
      await show();
      expect(draft.handoff?.sendWhenReady).toBe(false);
      expect(draft.prompt).toBe('chart this file');
      mocks.providerError = null;
      await show();
      expect(mocks.handleCreateSession, 'not sent later by itself').not.toHaveBeenCalled();
    } finally { composerDrafts.discard(key); mocks.modelKnown = true; mocks.providerError = null; }
  });

  it.each([true, false])('requires a first turn only for a terminal (folder selected: %s)', async selected => {
    const askFolder = vi.fn(async () => false);
    const show = () => act(async () => root.render(localized(React.createElement(NewSessionComposer, {
      projectId: selected ? 'project-1' : undefined, askFolder: selected ? undefined : askFolder, agentName: '小序',
    }))));
    mocks.prompt = '  ';
    mocks.sessionView = 'code';
    await show();
    expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
    if (!selected) {
      mocks.sessionFieldProps?.onSubmit?.();
      expect(askFolder).not.toHaveBeenCalled();
    }
    mocks.prompt = '开始';
    await show();
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    mocks.sessionView = 'general';
    mocks.prompt = '';
    await show();
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    await act(async () => mocks.sessionFieldProps?.onSubmit?.());
    expect(selected ? mocks.handleCreateSession : askFolder).toHaveBeenCalledOnce();
  });

  // Until the chosen agent's models are read the composer's model is null, and a send would ask for the agent's own
  // model, which nobody chose: a Claude agent then starts on its own sign-in and fails on a computer signed out of it.
  it('holds the send while the chosen agent\'s models are still being read, and lets it go once they are', async () => {
    const show = () => act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'project-1', draftKey: 'models-test' }))));
    mocks.prompt = '周六下雨怎么办';
    mocks.modelKnown = false;
    try {
      await show();
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      mocks.modelKnown = true;
      await show();
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    } finally { composerDrafts.discard('models-test'); mocks.modelKnown = true; }
  });

  // gugu-dev#2243: the New Agent page is the home view. With no folder it asks nothing until the person creates: no
  // dialog on launch, no red line; the folder button says what is needed and sending waits for a folder.
  it('with no folder anywhere: no dialog and no warning on the home page; creation waits for a folder', async () => {
    folderDialog.open.mockClear();
    await renderPage();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // One session is one Agent in the UI (2026-11-29), replacing the task naming of #563.
    expect(container.textContent).toContain('新建成员');
    expect(container.textContent).not.toContain('新建任务');
    expect(container.textContent).not.toContain('新建会话');
    expect(folderDialog.open).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('选择文件夹');
    expect(container.textContent).not.toContain('不用文件夹');
    expect(container.textContent).not.toContain('还没有文件夹');
    expect(container.querySelector('[data-testid="active-session-composer"]')).not.toBeNull();
    expect(mocks.createSessionStateProjectId).toBeUndefined();
    expect(container.querySelector('[data-testid="creation-identity"] input[type="file"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="creation-identity"] input:not([type="file"])')).not.toBeNull();
    expect(mocks.hasPictureUpload).toBe(true);
    expect(container.querySelector('[data-testid="creation-avatar"] img')?.getAttribute('src')).toMatch(/faces\/agent\/\d{3}\.webp$/);
    const creation = container.querySelector('[data-testid="creation-identity"]')!.closest('section')!;
    expect(creation.classList.contains('justify-center')).toBe(true);
    expect(creation.firstElementChild?.classList.contains('flex-1')).toBe(false);
    expect(creation.querySelector('[data-testid="active-session-composer"]')).not.toBeNull();
    // A click can now ask for a folder even without a message.
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    expect(container.querySelector('[data-testid="group-agent-other-folder"]')?.getAttribute('aria-label')).toBe('选择文件夹…');
    // The older project picker is gone from this page (11-30 design).
    expect(container.textContent).not.toContain('未选择项目');
    expect(container.textContent).not.toContain('不使用项目');
    expect(container.textContent).not.toContain('新建项目');
  });

  // #7341 群页点中的文件夹 = 新会话从哪开工:它的 workspaceId 必须交到建会话那一步,缺省才落回项目根目录。
  it('starts the new session in the folder the group page picked', async () => {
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

  // owner 12-06: the New Agent page and a group's Create Agent page are one component — one folder menu that names the
  // computer, each folder with its computer under it; a folder on a computer that cannot be used now cannot be picked,
  // as in a group, and the default is the first one that can.
  it('the New Agent page has the group page\'s one folder menu: folders on all my computers, each naming its computer, the offline ones last', async () => {
    myMountRows.rows = [
      { chat_id: 'task-dm', device_id: 'mac-off', path: '/srv/asleep', created_at: '2026-12-01T09:00:00Z' },
      { chat_id: 'task-dm', device_id: 'mac-b', path: '/srv/data', created_at: '2026-12-02T09:00:00Z' },
      { chat_id: 'task-dm', device_id: 'this-computer', path: '/work/gugu', created_at: '2026-12-03T09:00:00Z' },
    ];
    folderMemory.value = { deviceId: 'mac-off', path: '/srv/asleep' };
    const spies = [
      vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue(['mac-b', 'mac-off']),
      vi.spyOn(remoteHostsStore, 'device').mockImplementation((id) => (id === 'mac-b' ? { id, label: 'mac1 B', isOnline: true } as never
        : id === 'mac-off' ? { id, label: 'mac1 C', isOnline: false } as never : null)),
    ];
    // The other computers' folders wait for the device list to have been read once.
    const roster = remoteHostsStore as unknown as { rosterRead: boolean };
    runInAction(() => { roster.rosterRead = true; });
    try {
      await renderPage();
      expect(container.querySelector('[data-testid="group-agent-device-trigger"]')).toBeNull();
      const rows = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="group-agent-folder-option"]'));
      // Design review 12-06: the ones that can be used, then the offline one, dimmed, at the bottom (`usableFirst`).
      expect(rows).toHaveLength(3);
      expect(rows.map((row) => Array.from(row.children, (line) => line.textContent))).toEqual([
        ['gugu', '本机'], ['data', 'mac1 B'], ['asleep', 'mac1 C离线 · 上次用的'],
      ]);
      expect(rows.map((row) => row.getAttribute('aria-disabled') === 'true' || row.disabled)).toEqual([false, false, true]);
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('本机 · gugu');
      });
      expect(container.querySelector('[data-testid="group-agent-other-folder"]')?.getAttribute('aria-label')).toBe('选其他文件夹…');
    } finally {
      runInAction(() => { roster.rosterRead = false; });
      spies.forEach((spy) => spy.mockRestore());
      folderMemory.value = undefined;
    }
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
  it('the other-folder menu ends with adding a device: Settings → Devices at the add step, and the device added is picked once it can take work', async () => {
    const openAddMachine = vi.fn();
    const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue([]);
    let online = false;
    const device = vi.spyOn(remoteHostsStore, 'device').mockImplementation((id) => (id === 'device-9' ? { id, label: 'mac1 C', isOnline: online } as never : null));
    // The store hears bridge changes on the window it started under (an earlier test's): hand it this one directly.
    const store = remoteHostsStore as unknown as { attach(bridge: RemoteHostsBridge | null): void };
    store.attach({
      openSessionHost: () => () => new Promise(() => {}),
      listDevices: () => [],
      subscribeDevices: () => () => {},
      openAddMachine,
    } as unknown as RemoteHostsBridge);
    const trigger = () => container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent;
    try {
      await renderPage();
      const before = trigger();
      const add = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((item) => item.textContent === '添加新设备…');
      await act(async () => add!.click());
      expect(openAddMachine).toHaveBeenCalledOnce();
      // It shows up before it is online: not yet.
      pickable.mockReturnValue(['device-9']);
      await renderPage();
      expect(trigger()).toBe(before);
      // It can take work now: it is picked, with no folder yet.
      online = true;
      await renderPage();
      expect(trigger()).toBe('mac1 C · 选择文件夹');
    } finally {
      pickable.mockRestore();
      device.mockRestore();
      store.attach(null);
    }
  });

  it('a device added anywhere else leaves the choice alone', async () => {
    const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue([]);
    const device = vi.spyOn(remoteHostsStore, 'device').mockImplementation((id) => (id === 'device-9' ? { id, label: 'mac1 C', isOnline: true } as never : null));
    try {
      await renderPage();
      const before = container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent;
      pickable.mockReturnValue(['device-9']);
      await renderPage();
      expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe(before);
    } finally {
      pickable.mockRestore();
      device.mockRestore();
    }
  });

  // owner 12-03 (one menu): in a group the folder menu alone says where — each folder, its computer under it; another
  // folder is browsed on a computer picked inside it, and a computer is added there too. No computer picker beside it.
  // gugu-dev#2243 rework (design review 12-05): with no folder, words make send pressable; pressing it asks for the folder
  // in its existing menu; a chosen folder sends the turn, and a cancel sends nothing.
  it('no folder, words written: send is pressable; pressing it opens the folder menu, not the dialog', async () => {
    mocks.prompt = '帮我整理一下这周的会议记录';
    folderDialog.open.mockClear();
    await renderPage();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(folderDialog.open).not.toHaveBeenCalled();
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    await act(async () => { mocks.sessionFieldProps?.onSubmit?.(); });
    expect(folderDialog.open).not.toHaveBeenCalled();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(mocks.handleCreateSession).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('还没有文件夹');
    expect(container.textContent).not.toContain('无法打开');
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
  });

  it('blocks an agent at capacity above the composer, keeping the words for an explicit send after refresh', async () => {
    mocks.agentLimit = 17;
    composerDrafts.set(NEW_SESSION_DRAFT_KEY, 'Keep the draft');
    await renderPage();
    expect(container.querySelector('[data-testid="new-agent-creation-composer"] [data-testid="agent-capacity"]')?.textContent).toContain('17/17');
    expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
    await act(async () => { mocks.sessionFieldProps?.onSubmit?.(); });
    expect(mocks.handleCreateSession).not.toHaveBeenCalled();
    mocks.agentLimit = 19;
    await act(async () => {
      await resourceUsage.refresh(null);
      // Query observers notify React on the following turn.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector('[data-testid="agent-capacity"]')).toBeNull();
    expect(composerDrafts.get(NEW_SESSION_DRAFT_KEY)).toBe('Keep the draft');
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    expect(mocks.handleCreateSession).not.toHaveBeenCalled();
  });

  it('no folder, words written: browsing from the send-opened menu sends the turn, once', async () => {
    mocks.prompt = '帮我整理一下这周的会议记录';
    folderDialog.open.mockClear();
    folderDialog.open.mockResolvedValueOnce('/work/notes');
    vi.mocked(openFolderProject).mockResolvedValueOnce({ projectId: 'notes', folder: { projectId: 'notes', workspaceId: 'ws-notes', path: '/work/notes' } } as Awaited<ReturnType<typeof openFolderProject>>);
    await renderPage();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { mocks.sessionFieldProps?.onSubmit?.(); });
    const local = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(row => row.textContent === '本机')!;
    await act(async () => local.click());
    await act(async () => { await vi.waitFor(() => expect(mocks.handleCreateSession).toHaveBeenCalledOnce()); });
    expect(openFolderProject).toHaveBeenLastCalledWith(null, '/work/notes');
    expect(mocks.createSessionStateWorkspaceId).toBe('ws-notes');
    expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('本机 · notes');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(mocks.handleCreateSession).toHaveBeenCalledOnce();
  });

  // Design review 12-05: one rule for the New Agent page and a group's Create Agent page — nothing is asked on entry; a send
  // with no folder opens the same menu, even when the group has no folders.
  it('in a group with no folder: the Create Agent page asks nothing on entry; a send with words opens the folder menu', async () => {
    mocks.prompt = '帮我整理一下这周的会议记录';
    folderDialog.open.mockClear();
    await act(async () => {
      root.render(localized(React.createElement(AgentCreationBlock, {
        memoryKey: 'group-1', chatId: 'group-1', draftKey: 'group-1-draft', title: 'New Agent', lastUsedLabel: '上次在这个群用的', testId: 'group-agent',
      })));
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(folderDialog.open).not.toHaveBeenCalled();
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    await act(async () => { mocks.sessionFieldProps?.onSubmit?.(); });
    expect(folderDialog.open).not.toHaveBeenCalled();
    expect(mocks.handleCreateSession).not.toHaveBeenCalled();
  });

  it('in a group: one folder menu names the computer; another folder and a new device are inside it, no computer picker', async () => {
    myMountRows.rows = [{ chat_id: 'group-1', device_id: 'this-computer', path: '/work/gugu', created_at: '2026-12-03T10:00:00Z' }];
    const openAddMachine = vi.fn();
    const store = remoteHostsStore as unknown as { attach(bridge: RemoteHostsBridge | null): void };
    store.attach({
      openSessionHost: () => () => new Promise(() => {}),
      listDevices: () => [],
      subscribeDevices: () => () => {},
      openAddMachine,
    } as unknown as RemoteHostsBridge);
    const spies = [
      vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue(['mac-b']),
      vi.spyOn(remoteHostsStore, 'device').mockImplementation((id) => (id === 'mac-b' ? { id, label: 'mac1 B', isOnline: true } as never : null)),
      vi.spyOn(remoteHostsStore, 'connectionState').mockReturnValue('connected'),
    ];
    const pickFolder = vi.spyOn(remoteHostsStore, 'pickFolder').mockResolvedValue('/srv/data');
    try {
      await act(async () => {
        root.render(localized(React.createElement(AgentCreationBlock, {
          memoryKey: 'group-1', chatId: 'group-1', draftKey: 'group-1-draft', title: 'New Agent', lastUsedLabel: '上次在这个群用的', testId: 'group-agent',
        })));
      });
      const trigger = () => container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent;
      await act(async () => { await vi.waitFor(() => expect(trigger()).toBe('本机 · gugu')); });
      expect(container.querySelector('[data-testid="group-agent-device-trigger"]')).toBeNull();
      // The group's folder: its name, then its computer under it.
      const folder = container.querySelector<HTMLButtonElement>('[data-testid="group-agent-folder-option"]')!;
      expect(Array.from(folder.children, (line) => line.textContent)).toEqual(['gugu', '本机']);
      const other = container.querySelector<HTMLElement>('[data-testid="group-agent-other-folder"]')!;
      expect(other.getAttribute('aria-label')).toBe('选其他文件夹…');
      const rows = Array.from(other.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      expect(rows.map((row) => row.textContent)).toEqual(['本机', 'mac1 B', '添加新设备…']);
      // Another folder, on the computer picked: browsed there, mounted on the group before it is chosen, opened, and the
      // menu names both.
      await act(async () => rows[1]!.click());
      await act(async () => { await vi.waitFor(() => expect(trigger()).toBe('mac1 B · data')); });
      expect(myMountRows.rows).toContainEqual(expect.objectContaining({ chat_id: 'group-1', device_id: 'mac-b', path: '/srv/data' }));
      expect(pickFolder).toHaveBeenCalledWith('mac-b', '~');
      expect(vi.mocked(openFolderProject)).toHaveBeenLastCalledWith('mac-b', '/srv/data');
      await act(async () => rows[2]!.click());
      expect(openAddMachine).toHaveBeenCalledOnce();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      pickFolder.mockRestore();
      store.attach(null);
    }
  });

  it('offers standalone task mounts, even when a path also has a group mount', async () => {
    myMountRows.rows = [
      { chat_id: 'group-2', device_id: 'this-computer', path: '/work/group-only', created_at: '2026-12-01T09:00:00Z' },
      { chat_id: 'other-dm', device_id: 'this-computer', path: '/work/other-dm', created_at: '2026-12-01T09:00:00Z' },
      { chat_id: 'group-1', device_id: 'this-computer', path: '/work/first', created_at: '2026-12-01T09:00:00Z' },
      { chat_id: 'task-dm', device_id: 'this-computer', path: '/work/second', created_at: '2026-12-04T09:00:00Z' },
      { chat_id: 'task-dm', device_id: 'this-computer', path: '/work/first', created_at: '2026-12-03T09:00:00Z' },
    ];
    folderMemory.value = { deviceId: 'this-computer', path: '/work/group-only' };
    mocks.prompt = 'Explain the folder';
    vi.mocked(openFolderProject).mockResolvedValueOnce({ projectId: 'first', folder: { projectId: 'first', workspaceId: 'ws-first', path: '/work/first' } } as Awaited<ReturnType<typeof openFolderProject>>);
    await renderPage();
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    });
    expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('本机 · first');
    expect(openFolderProject).toHaveBeenLastCalledWith(null, '/work/first');
    const rows = Array.from(container.querySelectorAll('[data-testid="group-agent-folder-option"]')).map(row => row.firstElementChild?.textContent);
    expect(rows).toEqual(['first', 'second']);
    expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
  });

  it('the remembered folder is opened before it is selected; sending waits until it succeeds', async () => {
    myMountRows.rows = [{ chat_id: 'task-dm', device_id: 'this-computer', path: '/work/project-1', created_at: '2026-12-03T09:00:00Z' }];
    folderMemory.value = { deviceId: 'this-computer', path: '/work/project-1' };
    mocks.prompt = 'Explain the folder';
    let finish!: (result: Awaited<ReturnType<typeof openFolderProject>>) => void;
    vi.mocked(openFolderProject).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    try {
      await renderPage();
      expect(openFolderProject).toHaveBeenCalledExactlyOnceWith(null, '/work/project-1');
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      // The trigger names the folder while it opens (another computer takes seconds): only the send waits.
      expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('本机 · project-1');
      await act(async () => finish({ projectId: 'project-1', folder: { projectId: 'project-1', workspaceId: 'ws-project-1', path: '/work/project-1' } } as Awaited<ReturnType<typeof openFolderProject>>));
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(mocks.createSessionCallbackProjectId).toBe('project-1');
      });
      expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('本机 · project-1');
      expect(mocks.createSessionStateWorkspaceId).toBe('ws-project-1');
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    } finally {
      folderMemory.value = undefined;
    }
  });

  it('a folder on this computer opens with the backend link down', async () => {
    myMountRows.rows = [{ chat_id: 'task-dm', device_id: 'this-computer', path: '/work/project-1', created_at: '2026-12-03T09:00:00Z' }];
    folderMemory.value = { deviceId: 'this-computer', path: '/work/project-1' };
    mocks.prompt = 'Explain the folder';
    try {
      // The mounts are read first: with the link down they would wait for it (a real window keeps them across restarts).
      await renderPage();
      await act(async () => root.unmount());
      root = createRoot(container);
      vi.mocked(openFolderProject).mockClear();
      onlineManager.setOnline(false);
      await renderPage();
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
      });
      expect(openFolderProject).toHaveBeenCalledExactlyOnceWith(null, '/work/project-1');
    } finally {
      onlineManager.setOnline(true);
      folderMemory.value = undefined;
    }
  });

  // The group page's rule (one component, owner 12-06): a folder that cannot be opened is passed over for the next one that
  // can; with none, nothing is selected and a send asks for a folder.
  it('a remembered folder that cannot be opened stays unselected; with no other, a send asks for a folder', async () => {
    myMountRows.rows = [{ chat_id: 'task-dm', device_id: 'this-computer', path: '/work/project-1', created_at: '2026-12-03T09:00:00Z' }];
    folderMemory.value = { deviceId: 'this-computer', path: '/work/project-1' };
    mocks.prompt = 'Explain the folder';
    vi.mocked(openFolderProject).mockRejectedValueOnce(new Error('Folder unavailable'));
    try {
      await renderPage();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('选择文件夹');
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    } finally {
      folderMemory.value = undefined;
    }
  });

  // Review 12-18, one answer for both pages (useAgentPlaces().waiting): a remembered folder that could not be read is said
  // with its retry and gives no default, but a folder picked by hand, and its send, do not wait for it.
  it('a remembered folder that could not be read is said, chooses nothing, and does not hold the send', async () => {
    myMountRows.rows = [{ chat_id: 'task-dm', device_id: 'this-computer', path: '/work/project-1', created_at: '2026-12-03T09:00:00Z' }];
    folderMemory.error = new Error('settings down');
    mocks.prompt = 'Explain the folder';
    try {
      await renderPage();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(container.querySelector('[data-testid="place-read-failed"]')?.textContent).toBe('无法读取上次使用的文件夹，请重试。');
      expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('选择文件夹');
      expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
    } finally {
      folderMemory.error = null;
    }
  });

  it('the folder used last is listed first and says so; a send remembers the one picked', async () => {
    myMountRows.rows = [{ chat_id: 'task-dm', device_id: 'this-computer', path: '/work/project-2', created_at: '2026-12-03T09:00:00Z' }];
    folderMemory.value = { deviceId: 'this-computer', path: '/work/project-2' };
    folderMemory.remember.mockClear();
    mocks.prompt = 'Explain the folder';
    let finish!: (result: Awaited<ReturnType<typeof openFolderProject>>) => void;
    vi.mocked(openFolderProject).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    try {
      await renderPage();
      const rows = Array.from(container.querySelectorAll('[data-testid="group-agent-folder-option"]'));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toBe('project-2本机 · 上次用的');
      // The trigger names the folder before it is open. Nothing can be created until then, so nothing is there to remember.
      expect(container.querySelector('[data-testid="group-agent-folder-trigger"]')?.textContent).toBe('本机 · project-2');
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      await act(async () => finish({ projectId: 'project-2', folder: { projectId: 'project-2', workspaceId: 'ws-project-2', path: '/work/project-2' } } as Awaited<ReturnType<typeof openFolderProject>>));
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(mocks.sessionFieldProps?.canSubmit).toBe(true);
      });
      await act(async () => mocks.onCreated?.({ projectId: 'project-2', sessionId: 's-1' }));
      expect(folderMemory.remember).toHaveBeenCalledWith('tester', NEW_SESSION_DRAFT_KEY, { deviceId: 'this-computer', path: '/work/project-2' });
    } finally {
      folderMemory.value = undefined;
    }
  });

  it('every device on the account is listed; one offline reads dimmed and says 离线', async () => {
    const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue(['device-9']);
    const device = vi.spyOn(remoteHostsStore, 'device').mockImplementation((id) => (id === 'device-9' ? { id, label: 'd9', isOnline: false } as never : null));
    const state = vi.spyOn(remoteHostsStore, 'connectionState').mockImplementation(id => id === 'device-9' ? 'offline' : null);
    try {
      await renderPage();
      const row = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((item) => item.textContent?.startsWith('d9'));
      expect(row?.textContent).toBe('d9离线');
      expect(row?.disabled).toBe(true);
      expect(row?.className).toContain('text-(--em-foreground-muted)');
    } finally {
      pickable.mockRestore();
      device.mockRestore();
      state.mockRestore();
    }
  });

  it('the pickers sit on the page with no strip behind them', async () => {
    await renderPage();
    const tray = container.querySelector('[data-testid="group-agent-folder-trigger"]')!.parentElement as HTMLElement;
    expect(tray.style.backgroundColor).toBe('');
  });
  describe('send without a folder: existing menu and send pipeline', () => {
    beforeEach(() => {
      mocks.realMenus = true;
      mocks.prompt = 'keep these words';
      folderDialog.open.mockReset().mockResolvedValue(null);
    });
    afterEach(async () => {
      await act(async () => {
        vi.restoreAllMocks();
        runInAction(() => { (remoteHostsStore as unknown as { rosterRead: boolean }).rosterRead = false; });
        (remoteHostsStore as unknown as { attach(bridge: RemoteHostsBridge | null): void }).attach(null);
      });
    });
    const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="group-agent-folder-trigger"]')!;
    const menu = () => document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]');
    const folderRow = () => document.querySelector<HTMLElement>('[data-testid="group-agent-folder-option"]');
    const click = async (element: HTMLElement) => { await act(async () => element.click()); };
    const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
    const pressSend = async () => { await act(async () => mocks.sessionFieldProps?.onSubmit?.()); await settle(); };
    const escape = async () => {
      await act(async () => document.activeElement?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await settle();
    };
    async function usableButUnchosen() {
      myMountRows.rows = [{ chat_id: 'task-dm', device_id: 'this-computer', path: '/work/notes', created_at: '2026-12-01T00:00:00Z' }];
      // A failed remembered/default open leaves the list available for an explicit retry, but no current choice.
      vi.mocked(openFolderProject).mockRejectedValueOnce(new Error('fixture default open failed'));
      await renderPage();
      await vi.waitFor(async () => { await settle(); expect(mocks.sessionFieldProps?.canSubmit).toBe(true); });
    }
    async function browseLocal() {
      const other = document.querySelector<HTMLElement>('[data-testid="group-agent-other-folder"]');
      expect(other).not.toBeNull();
      if (!other) return;
      await click(other);
      await settle();
      const local = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(row => row.textContent === '本机');
      expect(local).toBeDefined();
      if (local) await click(local);
      await settle();
    }

    it('zero folders: send opens the menu and never the native dialog', async () => {
      await renderPage(); await pressSend();
      expect.soft(menu()).not.toBeNull();
      expect.soft(folderDialog.open).not.toHaveBeenCalled();
      expect.soft(mocks.handleCreateSession).not.toHaveBeenCalled();
      expect.soft(composerDrafts.get(NEW_SESSION_DRAFT_KEY)).toBe('keep these words');
    });
    it('only offline folders: send opens the menu, with disabled dim rows marked offline', async () => {
      myMountRows.rows = [{ chat_id: 'task-dm', device_id: 'offline', path: '/work/offline', created_at: '2026-12-01T00:00:00Z' }];
      vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue(['offline']);
      vi.spyOn(remoteHostsStore, 'device').mockReturnValue({ id: 'offline', label: 'Offline computer', isOnline: false } as never);
      runInAction(() => { (remoteHostsStore as unknown as { rosterRead: boolean }).rosterRead = true; });
      await renderPage(); await pressSend();
      expect.soft(menu()).not.toBeNull();
      expect.soft(folderDialog.open).not.toHaveBeenCalled();
      // Also inspect manually, so the row assertions run on the old direct-dialog path.
      if (!menu()) await click(trigger());
      expect.soft(folderRow()?.getAttribute('aria-disabled')).toBe('true');
      expect.soft(folderRow()?.textContent).toContain('离线');
    });
    it('a usable folder: send opens the menu; picking it sends exactly once', async () => {
      await usableButUnchosen(); await pressSend();
      expect.soft(menu()).not.toBeNull();
      expect.soft(folderDialog.open).not.toHaveBeenCalled();
      await click(folderRow()!); await settle();
      expect(mocks.handleCreateSession).toHaveBeenCalledOnce();
      await settle();
      expect(mocks.handleCreateSession).toHaveBeenCalledOnce();
    });
    it('a newly added computer without a folder still opens the menu on send', async () => {
      const pickable = vi.spyOn(remoteHostsStore, 'pickableMachineIds').mockReturnValue([]);
      vi.spyOn(remoteHostsStore, 'device').mockReturnValue({ id: 'new-machine', label: 'New computer', isOnline: true } as never);
      (remoteHostsStore as unknown as { attach(bridge: RemoteHostsBridge | null): void }).attach({
        openSessionHost: () => () => new Promise(() => {}), listDevices: () => [], subscribeDevices: () => () => {}, openAddMachine: () => {},
      } as unknown as RemoteHostsBridge);
      vi.spyOn(remoteHostsStore, 'connectionState').mockReturnValue('connected');
      vi.spyOn(remoteHostsStore, 'ensureSessionWorkspace').mockResolvedValue('new-machine-project');
      const remoteDialog = vi.spyOn(remoteHostsStore, 'pickFolder').mockResolvedValue(null);
      vi.spyOn(remoteHostsStore, 'openAddMachine').mockImplementation(() => {});
      await renderPage(); await click(trigger());
      await click(document.querySelector<HTMLElement>('[data-testid="group-agent-other-folder"]')!); await settle();
      await click(document.querySelector<HTMLElement>('[data-testid="machine-picker-add"]')!);
      pickable.mockReturnValue(['new-machine']);
      await renderPage(); await settle();
      expect(trigger().textContent).toBe('New computer · 选择文件夹');
      await vi.waitFor(async () => { await settle(); expect(mocks.sessionFieldProps?.canSubmit).toBe(true); });
      await pressSend();
      expect.soft(menu()).not.toBeNull();
      expect.soft(folderDialog.open).not.toHaveBeenCalled();
      expect.soft(remoteDialog).not.toHaveBeenCalled();
    });
    it('manually opening the menu and picking a folder does not send', async () => {
      await usableButUnchosen(); await click(trigger()); await click(folderRow()!); await settle();
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
      expect(trigger().textContent).toBe('本机 · notes');
    });
    it.each(['Escape', 'outside press'])('%s cancels a pending send, restores composer focus and keeps text; manual selection then does not send', async dismiss => {
      await usableButUnchosen(); await pressSend();
      if (dismiss === 'Escape') await escape();
      else {
        await act(async () => document.body.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 })));
        await act(async () => document.body.click()); await settle();
      }
      expect.soft(menu()).toBeNull();
      expect.soft(document.activeElement).toBe(container.querySelector('textarea[aria-label="Task words"]'));
      expect.soft(composerDrafts.get(NEW_SESSION_DRAFT_KEY)).toBe('keep these words');
      expect.soft(mocks.handleCreateSession).not.toHaveBeenCalled();
      await click(trigger()); await click(folderRow()!); await settle();
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
    });
    it('cancelling the native picker from a send-opened menu keeps the words and sends nothing', async () => {
      await usableButUnchosen(); await pressSend(); await browseLocal();
      expect(folderDialog.open).toHaveBeenCalledOnce();
      expect(mocks.handleCreateSession).not.toHaveBeenCalled();
      expect(composerDrafts.get(NEW_SESSION_DRAFT_KEY)).toBe('keep these words');
    });
    it('choosing another folder from a send-opened menu sends exactly once', async () => {
      folderDialog.open.mockResolvedValueOnce('/work/other');
      await usableButUnchosen(); await pressSend(); await browseLocal(); await settle();
      expect(mocks.handleCreateSession).toHaveBeenCalledOnce();
      expect(trigger().textContent).toBe('本机 · other');
    });
    it.each([0, 1, 10, 11])('%i folders: search is shown only above the shared threshold; empty menu has one iconless row', async count => {
      await act(async () => root.render(localized(React.createElement(ComposerFolderPicker, {
        folders: Array.from({ length: count }, (_, i) => ({ deviceId: 'this-computer', path: `/work/folder-${i}` })),
        choice: null, available: () => true, onPick: vi.fn(), onBrowse: vi.fn(), canBrowse: () => true, open: true,
      }))));
      await settle();
      expect.soft(menu()?.querySelector('input') !== null).toBe(count > 10);
      const footer = document.querySelector('[data-testid="group-agent-other-folder"]')!;
      expect.soft(footer.textContent).toBe(count ? '选其他文件夹…' : '选择文件夹…');
      expect.soft(footer.querySelector('.gg-menu-item-icon svg')).toBeNull();
      if (!count) {
        expect.soft(menu()?.querySelectorAll('[role^="menuitem"]').length).toBe(1);
        expect.soft(menu()?.querySelector('[data-slot="menu-separator"]')).toBeNull();
      }
    });
    it('empty menu uses the English Choose a folder… copy too', async () => {
      setLocalePreference('en-US');
      await renderPage(); await click(trigger());
      expect(document.querySelector('[data-testid="group-agent-other-folder"]')?.textContent).toBe('Choose a folder…');
    });
    it.each(['text', 'attachment'])('%s makes an unchosen closed folder trigger use its existing hover background', async content => {
      if (content === 'attachment') {
        mocks.prompt = '';
        composerDrafts.forKey(NEW_SESSION_DRAFT_KEY).setPending([{ chip: { id: 'file', name: 'notes.txt', kind: 'file' }, file: new File(['notes'], 'notes.txt') }]);
      }
      await renderPage();
      expect.soft(trigger().className.split(' ')).toContain('bg-[color-mix(in_srgb,var(--em-foreground)_5%,transparent)]');
      await click(trigger());
      expect.soft(trigger().className.split(' ')).not.toContain('bg-[color-mix(in_srgb,var(--em-foreground)_5%,transparent)]');
      await act(async () => composerDrafts.forKey(NEW_SESSION_DRAFT_KEY).setPending([]));
    });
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
    expect(remoteInstallNote(gemini, 'd22', false, null, translate)?.text).toBe('Gemini CLI 还没装在 d22 上 —— 发送后会先在那台机器上装好,再开会话。');
  });

  it('那边装着的:什么都不说', () => {
    expect(remoteInstallNote({ ...gemini, reading: 'installed' }, 'd22', false, null, translate)).toBeNull();
  });

  it('发送后在装:先说在装,有读数就接上真实进度与比例', () => {
    expect(remoteInstallNote(gemini, 'd22', true, null, translate)).toEqual({
      text: '正在 d22 上安装 Gemini CLI…',
      ratio: null,
    });
    const note = remoteInstallNote(
      gemini,
      'd22',
      true,
      { providerId: 'gemini', phase: 'downloading', bytesDone: 1024 * 1024, bytesTotal: 4 * 1024 * 1024, elapsedMs: 800 },
      translate
    );
    expect(note?.text).toContain('正在 d22 上安装 Gemini CLI，下载中');
    expect(note?.ratio).toBeCloseTo(0.25);
    expect(remoteInstallNote(gemini, 'd22', true,
      { providerId: 'codex', phase: 'downloading', bytesDone: 1, bytesTotal: 4, elapsedMs: 800 }, translate)?.ratio).toBeNull();
  });

});
