import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followRendererSession, queryClient } from '@/lib/replica';
import { setLocalePreference } from '@/i18n';
import type { SessionFailure } from '@renderer/features/sessions/stores/session-failure';
import { homeView } from '@renderer/app/home-view';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { NewSessionComposer, NewSessionPage } from './new-session-page';
import { remoteInstallNote } from './remote-install-before-create';
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { getSessionWorkspaceActionOrder, sessionWorkspaceActionBlocked } from './pane-empty-state';
import { registerWorkspaceBackend, type WorkspaceBackend } from './workspace-backend/workspace-backend';
import { ShellTitlebar } from '@renderer/lib/components/titlebar/shell-titlebar';
import { NEW_SESSION_DRAFT_KEY, composerDrafts, projectDraftKey } from './composer-drafts';
import { cancelComposerVerb } from './composer-verb-tag';
import { readComposerVerb, setComposerVerb, takeComposerCarry } from '@/lib/composerVerbBridge';

// Readings deliver at once: none is left queued to reach a component after its window closes.
notifyManager.setScheduler((notify) => notify());

const mocks = vi.hoisted(() => ({
  preferredProvider: undefined as string | undefined,
  notify: vi.fn(),
  dismissNotice: vi.fn(),
  showAddProjectModal: vi.fn(),
  createSessionStateProjectId: undefined as string | undefined,
  createSessionStateOptions: undefined as
    | { requireGeneratedName?: boolean; runInProjectDir?: boolean }
    | undefined,
  createSessionCallbackProjectId: undefined as string | undefined,
  createSessionStateWorkspaceId: undefined as string | null | undefined,
  // 文件夹选择器的「最近使用」读侧栏里我的会话(sidebarStore.placement):这里一条都没有。
  placement: { entries: [], nodeById: new Map() },
  remoteSession: () => null,
  projectType: 'local' as 'local' | 'ssh',
  projectId: 'project-1',
  setProjectView: vi.fn(),
  navigate: vi.fn(),
  currentView: 'task',
  sessionFieldProps: null as null | { showAutoApproveToggle?: boolean; canSubmit?: boolean; onSubmit?: () => void },
  deliveryError: null as SessionFailure | null,
  // null = 输入框里就是挂上时读到的那份(真 hook 的 useState(initialPrompt));字符串 = 用户打进去的。
  prompt: null as string | null,
  initialPrompt: undefined as string | undefined,
  onCreated: undefined as undefined | ((result: { projectId: string; sessionId: string }) => void),
  handleCreateSession: vi.fn(),
  sessionSettings: { state: 'value', value: { autoApproveByDefault: false, includeIssueContextByDefault: false }, stale: false, error: null } as
    | { state: 'value'; value: object; stale: boolean; error: null } | { state: 'error'; error: Error },
  reloadSettings: vi.fn(),
  /** Projects listed here but not mounted (another machine's, until used), and why one could not open. */
  unmounted: new Set<string>(),
  projectError: undefined as string | undefined,
  ensureMounted: vi.fn(async (_projectId: string) => {}),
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
      error: mocks.projectError,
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
  getProjectManagerStore: () => ({ projects: new Map(), ensureMounted: mocks.ensureMounted })
}));

vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionPageStore: vi.fn(),
  getSessionManagerStore: (projectId: string) => (mocks.unmounted.has(projectId) ? undefined : {}),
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
  SessionField: (props: { showAutoApproveToggle?: boolean; canSubmit?: boolean; onSubmit?: () => void }) => {
    mocks.sessionFieldProps = props;
    return React.createElement('div', { 'data-testid': 'active-task-composer' });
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
    // The task workspace and a picked folder's folders are replica entries of the signed-in account.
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
    mocks.currentView = 'task';
    mocks.sessionFieldProps = null;
    mocks.prompt = null;
    mocks.initialPrompt = undefined;
    mocks.onCreated = undefined;
    mocks.handleCreateSession.mockReset();
    mocks.sessionSettings = { state: 'value', value: { autoApproveByDefault: false, includeIssueContextByDefault: false }, stale: false, error: null };
    mocks.reloadSettings.mockReset();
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

  // C1 migration check C8: a folder chosen on another machine is a project listed there, not mounted here; nothing else
  // mounts it now that there is no project page, and the send stayed grey with no reason.
  it('mounts the chosen folder\'s project when it is not mounted here; one that cannot open says why and holds the send', async () => {
    mocks.prompt = '在这个目录里跑一下';
    mocks.unmounted.add('remote-project');
    try {
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'remote-project' }))));
      expect(mocks.ensureMounted).toHaveBeenCalledWith('remote-project');
      mocks.projectError = 'Folder not found on Windows 1';
      await act(async () => root.render(localized(React.createElement(NewSessionComposer, { projectId: 'remote-project', placeholder: 'again' }))));
      expect(mocks.sessionFieldProps?.canSubmit).toBe(false);
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('Folder not found on Windows 1');
    } finally {
      mocks.unmounted.clear();
      mocks.projectError = undefined;
    }
  });

  it('keeps an editable composer with no folder chosen', async () => {
    await renderPage();

    // One session is one Agent in the UI (2026-11-29), replacing the task naming of #563.
    expect(container.textContent).toContain('新建 Agent');
    expect(container.textContent).not.toContain('新建任务');
    expect(container.textContent).not.toContain('新建会话');
    expect(container.textContent).toContain('未选择文件夹');
    expect(container.querySelector('[data-testid="active-task-composer"]')).not.toBeNull();
    expect(mocks.createSessionStateProjectId).toBe('implicit-task-home');
    expect(mocks.createSessionCallbackProjectId).toBe('implicit-task-home');
    expect(container.textContent).not.toContain('Open project');
    expect(container.textContent).not.toContain('Create repository');
  });

  // 选中的文件夹 = 新会话从哪开工:它的 workspaceId 必须交到建会话那一步,缺省才落回项目根目录。
  it('starts the new session in the folder that was picked', async () => {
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

  it('draws the shared machine picker (compact size) in the composer tray', async () => {
    await renderPage();
    const picker = container.querySelector('[data-testid="composer-device-picker"]');
    expect(picker).not.toBeNull();
    expect(picker?.getAttribute('data-size')).toBe('compact');
    // 默认这台电脑:电脑图标 + 名字「本机」(托盘里各处同一个叫法)。
    expect(picker?.getAttribute('data-selected-id')).toBe('local');
    expect(picker?.textContent).toContain('本机');
    expect(picker?.querySelector('[data-kind="computer"]')).not.toBeNull();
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
