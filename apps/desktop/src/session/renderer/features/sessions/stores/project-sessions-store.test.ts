import { notify } from '@/lib/notices';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { events } from '@renderer/lib/ipc';
import { prSyncProgressChannel } from '@shared/core/pull-requests/prEvents';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import type { Session } from '@shared/core/sessions/sessions';
import { sessionProvisionedChannel, sessionReclaimedChannel } from '@shared/core/sessions/provisionEvents';
import { ProjectSessionsStore } from './project-sessions-store';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { createUnprovisionedSession } from './session-store';
import { TerminalManagerStore } from '../terminals/terminal-manager';

type MockViewModel = {
  initialize: ReturnType<typeof vi.fn>;
  suspend: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  restoreSnapshot: ReturnType<typeof vi.fn>;
  restoreTabs: ReturnType<typeof vi.fn>;
};

const mocks = vi.hoisted(() => ({
  createAndProvisionSession: vi.fn(),
  leaveSessionView: vi.fn(),
  sessionAcquire: vi.fn(),
  sessionRelease: vi.fn(),
  getSessionsForProject: vi.fn(),
  getProjectWorkspaces: vi.fn(),
  getProjectManagerStore: vi.fn(),
  getPullRequestsForSession: vi.fn(),
  getSessionGitWorktreeStore: vi.fn(),
  mountProject: vi.fn(),
  provisionWorkspace: vi.fn(),
  terminalAcquire: vi.fn(),
  getTerminalsForSession: vi.fn(),
  terminalRelease: vi.fn(),
  viewModels: [] as MockViewModel[],
  workspaceRead: vi.fn(),
  workspaceActivate: vi.fn(),
  workspaceAcquire: vi.fn(),
  workspaceRelease: vi.fn(),
  workspaceSetBootstrapState: vi.fn(),
}));

vi.mock('@renderer/lib/ipc', () => {
  const ipc = {
  events: {
    on: vi.fn(() => () => {}),
  },
  rpc: {
    sessions: {
      getSessionsForProject: mocks.getSessionsForProject,
    },
    terminals: { getTerminalsForSession: mocks.getTerminalsForSession },
    pullRequests: {
      getPullRequestsForSession: mocks.getPullRequestsForSession,
    },
    sessionCreate: {
      createAndProvisionSession: mocks.createAndProvisionSession,
      provisionWorkspace: mocks.provisionWorkspace,
      getProjectWorkspaces: mocks.getProjectWorkspaces,
    },
  },
};
  // 本机(null)那条线就是 events.on;测试里的项目都在本机。
  return { ...ipc, onMachineEvent: (_machine: unknown, event: never, cb: never) => (ipc.events.on as (...args: unknown[]) => () => void)(event, cb) };
});

// project-sessions-store 建任务时读 agent 名单拿 hooks kind(#6206 状态源判据的输入)。
vi.mock('@renderer/lib/stores/agent-replicas', () => ({
  agentsMetadata: {
    fetch: vi.fn(async () => [{ id: 'claude', capabilities: { hooks: { kind: 'config' } } }]),
    peek: vi.fn(() => ({ state: 'unknown' })),
  },
}));

vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  getProjectManagerStore: mocks.getProjectManagerStore,
}));

vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionGitWorktreeStore: mocks.getSessionGitWorktreeStore,
}));

vi.mock('@/lib/workspace/workspace', () => ({
  readWorkspace: mocks.workspaceRead,
}));

vi.mock('@renderer/lib/pty/pty-session', () => ({ PtySession: class {} }));

vi.mock('@/lib/notices', () => ({ notify: vi.fn() }));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
  },
}));

vi.mock('@renderer/features/sessions/leave-session-view', () => ({ leaveSessionView: mocks.leaveSessionView }));

vi.mock('./workspace-view-model', () => ({
  WorkspaceViewModel: class {
    initialize = vi.fn();
    suspend = vi.fn();
    dispose = vi.fn();
    restoreSnapshot = vi.fn();
    restoreTabs = vi.fn();

    constructor() {
      mocks.viewModels.push(this);
    }
  },
}));

vi.mock('./workspace-registry', () => ({
  workspaceRegistry: {
    activate: mocks.workspaceActivate,
    acquire: mocks.workspaceAcquire,
    release: mocks.workspaceRelease,
    setBootstrapState: mocks.workspaceSetBootstrapState,
  },
}));

vi.mock('@renderer/features/sessions/stores/session-registry', () => ({
  sessionRegistry: {
    acquire: mocks.sessionAcquire,
    get: vi.fn(),
    release: mocks.sessionRelease,
  },
}));

vi.mock('./terminal-registry', () => ({
  terminalRegistry: {
    acquire: mocks.terminalAcquire,
    get: vi.fn(),
    release: mocks.terminalRelease,
  },
}));

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 'session-1',
    projectId: 'project-1',
    providerId: 'claude',
    title: 'Session 1',
    lastInteractedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    isPinned: false,
    workspaceId: 'workspace-1',
    ...overrides,
  };
}

const preparedWorkspace = { path: '/workspace/project-1', workspaceId: 'workspace-1' };

function makeSessionManager(pullRequestRepositoryUrl: string | null = null): ProjectSessionsStore {
  return new ProjectSessionsStore(
    'project-1',
    { pullRequestRepositoryUrl } as never,
    { pageData: { invalidate: vi.fn() } } as never
  );
}

describe('ProjectSessionsStore session lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.viewModels.length = 0;
    mocks.terminalAcquire.mockReset();
    mocks.getTerminalsForSession.mockResolvedValue([]);
    mocks.getSessionsForProject.mockResolvedValue([]);
    mocks.getProjectWorkspaces.mockResolvedValue([]);
    mocks.getProjectManagerStore.mockReturnValue({ mountProject: mocks.mountProject });
    mocks.getPullRequestsForSession.mockResolvedValue({ success: true, data: { prs: [] } });
    mocks.mountProject.mockResolvedValue(undefined);
    mocks.provisionWorkspace.mockResolvedValue({
      success: true,
      data: preparedWorkspace,
    });
    mocks.createAndProvisionSession.mockResolvedValue({ stage: 'provision', result: {
      success: true, data: preparedWorkspace,
    } });
    mocks.workspaceRead.mockReturnValue(undefined);
  });

  it('reloads only provisioned sessions when the project’s pull-request sync finishes', async () => {
    const repo = 'https://example.test/owner/project';
    const manager = makeSessionManager(repo);
    const first = makeSession({ id: 'provisioned-session' });
    const second = makeSession({ id: 'unprovisioned-session' });
    manager.acceptCreatedSession(first);
    manager.acceptCreatedSession(second);

    try {
      await manager.provisionSession(first.id);
      expect(manager.sessions.get(first.id)?.state).toBe('provisioned');
      expect(manager.sessions.get(second.id)?.state).toBe('unprovisioned');
      mocks.getPullRequestsForSession.mockClear();

      const progress = vi.mocked(events.on).mock.calls.find(([event]) => event === prSyncProgressChannel)?.[1];
      if (!progress) throw new Error('Pull request sync listener was not registered');

      progress({ kind: 'full', status: 'running', remoteUrl: repo });
      progress({ kind: 'full', status: 'done', remoteUrl: 'https://example.test/owner/other' });
      expect(mocks.getPullRequestsForSession).not.toHaveBeenCalled();

      progress({ kind: 'full', status: 'done', remoteUrl: repo });
      expect(mocks.getPullRequestsForSession).toHaveBeenCalledExactlyOnceWith('project-1', first.id);
      await Promise.resolve();
    } finally {
      manager.dispose();
    }
  });

  // @@@5173 引擎此刻起不来 ⇒ 这一轮**什么都没落库**(闸在事务之前就返回了)。于是这条失败
  // The composer owns the notice; the typed failure must not leave an optimistic row.
  it('takes the hooks kind from the agent list in hand (❌ read again, which can fail the creation)', async () => {
    const { agentsMetadata } = await import('@renderer/lib/stores/agent-replicas');
    vi.mocked(agentsMetadata.peek).mockReturnValueOnce({ state: 'value', value: [{ id: 'claude', capabilities: { hooks: { kind: 'config' } } }], stale: true, error: null } as never);
    const manager = makeSessionManager();
    mocks.createAndProvisionSession.mockResolvedValue({ stage: 'create', result: {
      success: false, error: { type: 'harness-unavailable', reason: 'updating', providerId: 'claude', harnessName: 'claude', detail: 'x' },
    } });
    await expect(manager.createSession({
      projectId: 'project-1',
      sessionConfig: { version: '1', name: 'held', initialSession: { id: 'session-held', provider: 'claude' } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never)).rejects.toThrow(/harness-unavailable/);
    expect(agentsMetadata.fetch).not.toHaveBeenCalled();
    manager.dispose();
  });

  it('returns a typed engine failure to the composer without a second toast or a session row', async () => {
    const manager = makeSessionManager();
    mocks.createAndProvisionSession.mockResolvedValue({ stage: 'create', result: {
      success: false,
      error: {
        type: 'harness-unavailable',
        reason: 'updating',
        providerId: 'claude',
        harnessName: 'claude',
        detail: 'harness "claude" is being replaced',
      },
    } });

    await expect(
      manager.createSession({
        projectId: 'project-1',
        sessionConfig: {
          version: '1',
          name: 'blocked',
          initialSession: { id: 'session-blocked', provider: 'claude' },
        },
        workspaceConfig: { workspace: { kind: 'worktree' } },
      } as never)
    ).rejects.toThrow(/harness-unavailable/);

    expect(toast.error).not.toHaveBeenCalled();
    // 侧栏那条乐观行必须被收回 —— 留着它就是本 issue 要消灭的「还得用户自己去删的东西」。
    expect(manager.sessions.has('session-blocked')).toBe(false);

    manager.dispose();
  });

  it('says why terminals could not be read back and reads them again on retry', async () => {
    mocks.getTerminalsForSession.mockRejectedValueOnce(new Error('暂时无法连接「Linux 2」。')).mockResolvedValueOnce([]);
    const terminals = new TerminalManagerStore('project-1', 'session-0');
    await vi.waitFor(() => expect(terminals.failure('terminal-1')).toBe('暂时无法连接「Linux 2」。'));

    terminals.retry('terminal-1');
    await vi.waitFor(() => expect(terminals.isLoaded).toBe(true));
    expect(terminals.failure('terminal-1')).toBeNull();
    expect(mocks.getTerminalsForSession).toHaveBeenCalledTimes(2);
    terminals.dispose();
  });

  it('lists many sessions without terminal reads and acquires terminals when one is opened', async () => {
    const manager = makeSessionManager();
    const terminalManagers: TerminalManagerStore[] = [];
    mocks.terminalAcquire.mockImplementation((sessionId: string, projectId: string) => {
      const terminals = new TerminalManagerStore(projectId, sessionId);
      terminalManagers.push(terminals);
      return terminals;
    });
    const sessions = Array.from({ length: 12 }, (_, i) => makeSession({ id: `session-${i}` }));
    mocks.getSessionsForProject.mockResolvedValue(sessions);
    mocks.getProjectWorkspaces.mockResolvedValue([{ id: 'workspace-1', linesAdded: 3, linesDeleted: 1 }]);

    await manager.loadSessions();
    await manager.loadSessions();

    expect(manager.listState).toBe('read');
    expect(manager.sessions.size).toBe(12);
    expect(manager.sessions.get('session-0')?.workspaceGit).toEqual({ linesAdded: 3, linesDeleted: 1 });
    expect(mocks.getSessionsForProject).toHaveBeenCalledTimes(1);
    expect(mocks.getProjectWorkspaces).toHaveBeenCalledTimes(1);
    expect(mocks.getTerminalsForSession).not.toHaveBeenCalled();

    await manager.provisionSession('session-0');
    expect(manager.sessions.get('session-0')?.state).toBe('provisioned');
    expect(mocks.getTerminalsForSession).toHaveBeenCalledExactlyOnceWith('session-0', 'project-1');

    for (const terminals of terminalManagers) terminals.dispose();
    manager.dispose();
  });

  it('accepts a main-process session creation exactly once', () => {
    const manager = makeSessionManager();
    const session = makeSession();

    manager.acceptCreatedSession(session);
    manager.acceptCreatedSession(session);

    expect(manager.sessions.get(session.id)?.data).toEqual(session);
    expect(mocks.sessionAcquire).toHaveBeenCalledTimes(1);
    expect(mocks.sessionAcquire).toHaveBeenCalledWith(session.id, session.projectId, [session]);
    expect(mocks.terminalAcquire).toHaveBeenCalledTimes(1);

    manager.dispose();
  });

  it('keeps the composer effort and custom model on the optimistic conversation used to start ACP', async () => {
    const manager = makeSessionManager();

    await manager.createSession({
      projectId: 'project-1',
      sessionConfig: {
        version: '1',
        name: 'Effort session',
        initialSession: {
          id: 'conversation-effort',
          provider: 'claude',
          type: 'acp',
          model: 'custom:012da538-be83-4996-8d26-752cde08a093:family:model',
          effort: 'high',
          initialQueue: [{ text: 'Keep this setting' }],
        },
      },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never);

    const optimistic = mocks.sessionAcquire.mock.calls[0]?.[2]?.[0];
    expect(optimistic).toMatchObject({
      effort: 'high',
      model: 'family:model',
      customModel: { kind: 'custom', connectionId: '012da538-be83-4996-8d26-752cde08a093', modelId: 'family:model' },
    });

    manager.dispose();
  });

  // #2599 the optimistic object stays the session's data (the host's later session:created is ignored), so it must
  // already say where the agent lives — else an agent just created in a group shows in no group until a restart.
  it('says where an agent created in a group lives before the host answers, and keeps it', async () => {
    const manager = makeSessionManager();
    const create = (id: string, extra: object) =>
      manager.createSession({
        projectId: 'project-1',
        sessionConfig: { version: '1', name: id, initialSession: { id, provider: 'claude', type: 'acp', initialQueue: [{ text: 'hi' }] } },
        workspaceConfig: { workspace: { kind: 'worktree' } },
        ...extra,
      } as never);

    await create('born-in-group', { birthGroup: { chatId: 'group-1', asTask: true } });
    await create('from-nowhere', {});

    expect(manager.sessions.get('born-in-group')?.data.bornInChatId).toBe('group-1');
    expect(manager.sessions.get('from-nowhere')?.data.bornInChatId).toBeNull();
    manager.acceptCreatedSession(makeSession({ id: 'born-in-group', projectId: 'project-1', bornInChatId: 'group-1' }));
    expect(manager.sessions.get('born-in-group')?.data.bornInChatId).toBe('group-1');

    manager.dispose();
  });

  // Its page opens before the machine answers the creation: what the page reads then (history, running) goes to that machine.
  it('puts a session created in another machine\'s project on that machine before its page opens', async () => {
    machineRegistry.register('machine-remote-1', ['project-remote-1']);
    const manager = new ProjectSessionsStore('project-remote-1', { pullRequestRepositoryUrl: null } as never, { pageData: { invalidate: vi.fn() } } as never);
    const onOptimistic = vi.fn(() => expect(machineRegistry.machineOf('session-remote-1')).toBe('machine-remote-1'));
    await manager.createSession({
      projectId: 'project-remote-1',
      sessionConfig: { version: '1', name: 'remote', initialSession: { id: 'session-remote-1', provider: 'claude', type: 'acp', initialQueue: [{ text: 'hi' }] } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never, { onOptimistic });
    expect(onOptimistic).toHaveBeenCalledOnce();
    machineRegistry.forgetMachine('machine-remote-1');
    manager.dispose();
  });

  // Its sidebar row reads "Generating name…" from its first frame (agentNamingUntil needs the creation time).
  it('gives the optimistic session its creation time, the moment of the send', async () => {
    const manager = makeSessionManager();
    const before = Date.now();
    await manager.createSession({
      projectId: 'project-1',
      sessionConfig: { version: '1', name: 'unnamed', initialSession: { id: 'unnamed', provider: 'claude', type: 'acp', initialQueue: [{ text: 'hi' }] } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never);
    const data = manager.sessions.get('unnamed')?.data;
    expect(data?.title).toBe('');
    expect(Date.parse(data?.createdAt ?? '')).toBeGreaterThanOrEqual(before);
    expect(data?.createdAt).toBe(data?.lastInteractedAt);
    manager.dispose();
  });

  // 归档 = 这条会话离开列表:收起它在会话页的那一份,❌ 另走一条「软拆」。人先离开它的视图,再拆:
  // 拆掉的视图模型在同一个事件里退订,它自己的监听轮不到(那时屏上只剩一块空白)。
  it('takes the person off an archived session, then drops it from the page, when the archive arrives', () => {
    const manager = makeSessionManager();
    const session = makeSession();
    const store = createUnprovisionedSession(session);
    store.transitionToProvisioned(preparedWorkspace.path, preparedWorkspace.workspaceId, {} as never);
    const viewModel = mocks.viewModels[0];
    manager.sessions.set(session.id, store);
    const subscriptions = vi.mocked(events.on).mock.calls as unknown as Array<
      [unknown, (payload: { sessionId: string; projectId: string; changes: { archivedAt?: string | null; restoreRefusal?: string } }) => void]
    >;
    const onChanged = subscriptions.find(([channel]) => channel === sessionChangedChannel)?.[1];
    expect(onChanged).toBeDefined();

    // 对照:别的字段变了不算归档。
    onChanged!({ sessionId: 'session-1', projectId: 'project-1', changes: {} });
    expect(manager.sessions.has('session-1')).toBe(true);
    expect(mocks.leaveSessionView).not.toHaveBeenCalled();

    const restoreRefusal = '智能体已到上限（17/17）。归档不用的就能再建。';
    onChanged!({ sessionId: 'session-1', projectId: 'project-1', changes: { archivedAt: '2026-01-02 00:00:00', restoreRefusal } });
    expect(notify).toHaveBeenCalledWith({ tier: 'error', title: restoreRefusal });

    expect(manager.sessions.has('session-1')).toBe(false);
    expect(mocks.sessionRelease).toHaveBeenCalledWith('session-1');
    expect(mocks.terminalRelease).toHaveBeenCalledWith('session-1');
    expect(viewModel.dispose).toHaveBeenCalledOnce();
    expect(mocks.leaveSessionView).toHaveBeenCalledExactlyOnceWith('session-1', 'screen');
    expect(mocks.leaveSessionView.mock.invocationCallOrder[0]).toBeLessThan(viewModel.dispose.mock.invocationCallOrder[0]);

    manager.dispose();
  });

  it('takes a creation the host withdraws back to the new-session page, not to an empty screen', async () => {
    const manager = makeSessionManager();
    const onChanged = (vi.mocked(events.on).mock.calls as unknown as Array<[unknown, (payload: unknown) => void]>)
      .find(([channel]) => channel === sessionChangedChannel)![1];
    // The host archives what its chat refused, then answers the creation with the reason.
    mocks.createAndProvisionSession.mockImplementation(async () => {
      onChanged({ sessionId: 'session-refused', projectId: 'project-1', changes: { archivedAt: '2026-01-02 00:00:00' } });
      throw new Error('refused');
    });

    await expect(manager.createSession({
      projectId: 'project-1',
      sessionConfig: { version: '1', name: 'refused', initialSession: { id: 'session-refused', provider: 'claude' } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never)).rejects.toThrow('refused');

    expect(mocks.leaveSessionView).toHaveBeenCalledExactlyOnceWith('session-refused', 'new-session');
    manager.dispose();
  });

  // spec idle-reclaim:回收停的是进程 ⇒ 会话挂起成「没准备」,视图模型原样留着(#6950:从前 dispose 掉换新的,
  // 切回去贴底、多出页签);下次 provision 还是这一个视图模型。
  // ❌ 释放会话表 / 终端表:没准备的会话也靠它们给侧栏出行,表不计引用,一放就整张没了。
  it('suspends a reclaimed session, keeps its view model and registries, and provisions the same view model again', async () => {
    const manager = makeSessionManager();
    const session = makeSession();
    const store = createUnprovisionedSession(session);
    store.transitionToProvisioned(preparedWorkspace.path, preparedWorkspace.workspaceId, {} as never);
    const viewModel = mocks.viewModels[0];
    manager.sessions.set(session.id, store);
    const subscriptions = vi.mocked(events.on).mock.calls as unknown as Array<
      [unknown, (payload: { projectId: string; sessionId: string }) => void]
    >;
    const onReclaimed = subscriptions.find(([channel]) => channel === sessionReclaimedChannel)?.[1];
    expect(onReclaimed).toBeDefined();

    // 对照:别的项目的回收不动这条会话。
    onReclaimed!({ projectId: 'project-2', sessionId: 'session-1' });
    expect(store.state).toBe('provisioned');

    onReclaimed!({ projectId: 'project-1', sessionId: 'session-1' });

    expect(viewModel.suspend).toHaveBeenCalledOnce();
    expect(viewModel.dispose).not.toHaveBeenCalled();
    expect(mocks.sessionRelease).not.toHaveBeenCalled();
    expect(mocks.terminalRelease).not.toHaveBeenCalled();
    expect(store.state).toBe('unprovisioned');
    expect(store.phase).toBe('idle');
    expect(store.workspaceId).toBeNull();
    expect(store.viewModel).toBe(viewModel);
    expect(mocks.viewModels).toHaveLength(1);

    // shown again: provisioned through the very same view model
    await manager.provisionSession(session.id);
    expect(store.state).toBe('provisioned');
    expect(store.viewModel).toBe(viewModel);
    expect(mocks.viewModels).toHaveLength(1);
    expect(viewModel.initialize).toHaveBeenCalledTimes(2);

    manager.dispose();
  });

  it('reacquires frontend managers before provisioning a restored session', async () => {
    const manager = makeSessionManager();
    const session = makeSession();
    const store = createUnprovisionedSession(session);
    manager.sessions.set(session.id, store);
    const snapshot = { sidebarTab: 'conversations' };
    mocks.workspaceRead.mockReturnValue(snapshot);

    await manager.provisionSession(session.id);

    expect(mocks.sessionAcquire).toHaveBeenCalledWith('session-1', 'project-1');
    expect(mocks.terminalAcquire).toHaveBeenCalledWith('session-1', 'project-1');
    expect(store.state).toBe('provisioned');
    expect(store.viewModel).toBe(mocks.viewModels[0]);
    expect(mocks.viewModels[0].restoreSnapshot).toHaveBeenCalledWith(snapshot);
    expect(mocks.viewModels[0].restoreTabs).not.toHaveBeenCalled();
    expect(mocks.viewModels[0].initialize).toHaveBeenCalledOnce();

    manager.dispose();
  });

  // #6799 会话节点的 view 从没写过时,页签布局(会话节点的 tabs)照样要恢复;有 view 时只走 restoreSnapshot,
  // ❌ 两条都走(会恢复两遍)。
  it('restores the tab layout on provision even when no aggregate snapshot was ever saved', async () => {
    const manager = makeSessionManager();
    const session = makeSession();
    const store = createUnprovisionedSession(session);
    manager.sessions.set(session.id, store);
    mocks.workspaceRead.mockReturnValue(undefined);

    await manager.provisionSession(session.id);

    expect(store.state).toBe('provisioned');
    // 页签布局(会话节点的 tabs)一直在渲染侧缓存里(首帧就有,挂起也不清),由 restoreTabs 同步读。
    const viewModel = mocks.viewModels[0];
    expect(viewModel.restoreTabs).toHaveBeenCalledOnce();
    expect(viewModel.restoreSnapshot).not.toHaveBeenCalled();
    expect(viewModel.restoreTabs.mock.invocationCallOrder[0]).toBeLessThan(
      viewModel.initialize.mock.invocationCallOrder[0]
    );

    manager.dispose();
  });

  // #6264 别的机器上的会话:打开时连接正好断着,准备那一问没答回来。❌ 停在「正在准备文件…」一直转
  // (会话视图的自动准备吞掉异常,没人再试)—— 落成可重试的失败态,话是连接那一层给的人话。
  it('turns an unanswered provision into a retryable failure instead of spinning forever', async () => {
    const manager = makeSessionManager();
    const session = makeSession();
    const store = createUnprovisionedSession(session);
    store.transitionToUnprovisioned();
    manager.sessions.set(session.id, store);
    mocks.provisionWorkspace.mockRejectedValueOnce(new Error('此刻连不上 Linux 2'));

    await manager.provisionSession(session.id);

    expect(store.phase).toBe('provision-error');
    expect(store.failure).toEqual({ kind: 'raw', detail: '此刻连不上 Linux 2' });

    // A successful mount broadcasts before the retry response that resumes the held start.
    const provisioned = vi.mocked(events.on).mock.calls.find(([channel]) => channel === sessionProvisionedChannel)?.[1] as
      (payload: { sessionId: string; projectId: string; path: string; workspaceId: string }) => void;
    mocks.provisionWorkspace.mockImplementationOnce(async () => {
      provisioned({ ...preparedWorkspace, sessionId: session.id, projectId: 'project-1' });
      expect(store.state).toBe('unprovisioned');
      expect(store.failure).toBeDefined();
      return { success: true, data: preparedWorkspace };
    });
    await manager.provisionSession(session.id);
    expect(store.state).toBe('provisioned');
    manager.dispose();
  });

  // The pane and the view ask in the same moment on opening a session; over a device link each extra ask is a round trip.
  it('provisions once for opens in the same moment (three on a released build), and fetches its pull requests once', async () => {
    const manager = makeSessionManager();
    const session = makeSession();
    const store = createUnprovisionedSession(session);
    store.transitionToUnprovisioned();
    manager.sessions.set(session.id, store);

    await Promise.all([manager.provisionSession(session.id), manager.provisionSession(session.id), manager.provisionSession(session.id)]);
    // The host also broadcasts the provision it just answered.
    const provisioned = vi.mocked(events.on).mock.calls.find(([channel]) => channel === sessionProvisionedChannel)?.[1] as
      ((payload: { sessionId: string; projectId: string; path: string; workspaceId: string }) => void) | undefined;
    provisioned?.({ sessionId: session.id, projectId: 'project-1', ...preparedWorkspace });
    await vi.waitFor(() => expect(store.state).toBe('provisioned'));

    expect(provisioned).toBeDefined();
    expect(mocks.provisionWorkspace).toHaveBeenCalledOnce();
    expect(mocks.getPullRequestsForSession).toHaveBeenCalledOnce();
    manager.dispose();
  });

  it('marks the session failed when the project cannot be mounted (the machine is unreachable)', async () => {
    const manager = makeSessionManager();
    const session = makeSession();
    const store = createUnprovisionedSession(session);
    store.transitionToUnprovisioned();
    manager.sessions.set(session.id, store);
    mocks.mountProject.mockRejectedValueOnce(new Error('此刻连不上 Linux 2'));

    await expect(manager.provisionSession(session.id)).rejects.toThrow('此刻连不上 Linux 2');
    expect(store.phase).toBe('provision-error');
    manager.dispose();
  });

  // gugu-dev#2565: a chat seen full is asked first; a refusal draws nothing at any moment, an admission draws the host's row.
  it('draws nothing for a chat seen full until it admits the agent', async () => {
    const manager = makeSessionManager();
    const params = { projectId: 'project-1',
      sessionConfig: { version: '1', name: 'New task', initialSession: { id: 'full-task', provider: 'claude', initialPrompt: 'Start this task' } },
      workspaceConfig: { workspace: { kind: 'worktree', workspaceId: 'workspace-1' } },
      birthGroup: { chatId: 'chat-group-1', asTask: true, seenFull: true },
    } as never;
    let refuse!: (value: unknown) => void;
    mocks.createAndProvisionSession.mockReturnValueOnce(new Promise(resolve => { refuse = resolve; }));
    const onOptimistic = vi.fn();
    const refused = manager.createSession(params, { onOptimistic });
    await vi.waitFor(() => expect(mocks.createAndProvisionSession).toHaveBeenCalledOnce());
    expect(manager.sessions.has('full-task')).toBe(false);
    refuse({ stage: 'create', result: { success: false, error: { type: 'provision-failed', message: 'provision_agent_in_chat failed (400): member_limit_reached' } } });
    await expect(refused).rejects.toThrow(/provision-failed/);
    expect(manager.sessions.has('full-task')).toBe(false);
    expect(onOptimistic).not.toHaveBeenCalled();

    let admit!: (value: unknown) => void;
    mocks.createAndProvisionSession.mockReturnValueOnce(new Promise(resolve => { admit = resolve; }));
    const admitted = manager.createSession(params, { onOptimistic });
    await vi.waitFor(() => expect(mocks.createAndProvisionSession).toHaveBeenCalledTimes(2));
    expect(manager.sessions.has('full-task')).toBe(false);
    manager.acceptCreatedSession(makeSession({ id: 'full-task', projectId: 'project-1', title: 'Claude 1' }));
    admit({ stage: 'provision', result: { success: true, data: { path: '/projects/workspace-1', workspaceId: 'workspace-1' } } });
    await admitted;
    expect(onOptimistic).toHaveBeenCalledOnce();
    expect(manager.sessions.get('full-task')?.state).toBe('provisioned');
    manager.dispose();
  });

  it('publishes the optimistic row before the single RPC completes and shares its provision with an opened pane', async () => {
    const manager = makeSessionManager();
    let finish!: (value: unknown) => void;
    mocks.createAndProvisionSession.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const onOptimistic = vi.fn(() => expect(manager.sessions.get('new-task')?.phase).toBe('creating'));
    const creating = manager.createSession({ projectId: 'project-1',
      sessionConfig: { version: '1', name: 'New task', initialSession: { id: 'new-task', provider: 'claude', initialPrompt: 'Start this task' } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never, { onOptimistic });
    await vi.waitFor(() => expect(onOptimistic).toHaveBeenCalledOnce());
    const pane = manager.provisionSession('new-task');
    finish({ stage: 'provision', result: { success: true, data: preparedWorkspace } });
    await Promise.all([creating, pane]);
    expect(mocks.createAndProvisionSession).toHaveBeenCalledOnce();
    expect(mocks.provisionWorkspace).not.toHaveBeenCalled();
    expect(mocks.getSessionsForProject).not.toHaveBeenCalled();
    expect(manager.sessions.get('new-task')?.state).toBe('provisioned');
    manager.dispose();
  });

  // The host's row exists from session:created on (every create failure returns before it is written): creating is over
  // then, ❌ held until the whole create-and-prepare call returns. Its page draws the session from that moment.
  it('leaves creating when the host says the session is created, before the creation call returns', async () => {
    const manager = makeSessionManager();
    let finish!: (value: unknown) => void;
    mocks.createAndProvisionSession.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const creating = manager.createSession({ projectId: 'project-1',
      sessionConfig: { version: '1', name: 'New task', initialSession: { id: 'new-task', provider: 'claude', initialPrompt: 'Start this task' } },
      workspaceConfig: { workspace: { kind: 'worktree', workspaceId: 'workspace-1' } },
    } as never);
    await vi.waitFor(() => expect(manager.sessions.get('new-task')?.phase).toBe('creating'));
    const held = manager.sessions.get('new-task');
    manager.acceptCreatedSession(makeSession({ id: 'new-task', projectId: 'project-1', title: 'Claude 1' }));
    expect(manager.sessions.get('new-task')).toBe(held);
    expect(held?.state).toBe('unprovisioned');
    expect(held?.phase).toBe('provision');
    expect(held?.viewModel).not.toBeNull();
    finish({ stage: 'provision', result: { success: true, data: { path: '/projects/workspace-1', workspaceId: 'workspace-1' } } });
    await creating;
    expect(held?.state).toBe('provisioned');
    manager.dispose();
  });

  it('a creation call that throws after the host made the row fails as preparation, retryable, the row kept', async () => {
    const manager = makeSessionManager();
    let fail!: (error: Error) => void;
    mocks.createAndProvisionSession.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const creating = manager.createSession({ projectId: 'project-1',
      sessionConfig: { version: '1', name: 'New task', initialSession: { id: 'new-task', provider: 'claude', initialPrompt: 'Start' } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never);
    await vi.waitFor(() => expect(manager.sessions.get('new-task')?.phase).toBe('creating'));
    manager.acceptCreatedSession(makeSession({ id: 'new-task', projectId: 'project-1' }));
    fail(new Error('link lost'));
    await expect(creating).rejects.toThrow('link lost');
    expect(manager.sessions.get('new-task')?.phase).toBe('provision-error');
    expect(manager.sessions.get('new-task')?.failure).toEqual({ kind: 'raw', detail: 'link lost' });
    manager.dispose();
  });

  it('a session the host told of keeps its data when the answer to its creation is lost', async () => {
    const manager = makeSessionManager();
    let lose!: (error: Error) => void;
    mocks.createAndProvisionSession.mockReturnValueOnce(new Promise((_resolve, reject) => { lose = reject; }));
    const creating = manager.createSession({ projectId: 'project-1',
      sessionConfig: { version: '1', name: 'New task', initialSession: { id: 'new-task', provider: 'claude', initialPrompt: 'Start' } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never);
    await vi.waitFor(() => expect(manager.sessions.get('new-task')?.phase).toBe('creating'));
    manager.acceptCreatedSession(makeSession({ id: 'new-task', projectId: 'project-1' }));
    manager.sessions.get('new-task')!.phase = 'idle';
    mocks.sessionRelease.mockClear();
    lose(new Error('link lost'));
    await expect(creating).rejects.toThrow('link lost');
    expect(mocks.sessionRelease).not.toHaveBeenCalled();
    manager.dispose();
  });

  it('a creation call that throws before the host made the row is still a create failure', async () => {
    const manager = makeSessionManager();
    mocks.createAndProvisionSession.mockRejectedValueOnce(new Error('host gone'));
    await expect(manager.createSession({ projectId: 'project-1',
      sessionConfig: { version: '1', name: 'New task', initialSession: { id: 'new-task', provider: 'claude', initialPrompt: 'Start' } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never)).rejects.toThrow('host gone');
    expect(manager.sessions.get('new-task')?.phase).toBe('create-error');
    manager.dispose();
  });

  it('keeps a created row retryable when the combined operation reports preparation failure', async () => {
    const manager = makeSessionManager();
    mocks.createAndProvisionSession.mockResolvedValueOnce({ stage: 'provision-error', message: 'Workspace setup failed' });
    await manager.createSession({ projectId: 'project-1',
      sessionConfig: { version: '1', name: 'Task', initialSession: { id: 'new-task', provider: 'claude', initialPrompt: 'Start' } },
      workspaceConfig: { workspace: { kind: 'worktree' } },
    } as never);
    expect(manager.sessions.get('new-task')?.phase).toBe('provision-error');
    expect(manager.sessions.get('new-task')?.failure).toEqual({ kind: 'raw', detail: 'Workspace setup failed' });
    await manager.provisionSession('new-task');
    expect(manager.sessions.get('new-task')?.state).toBe('provisioned');
    expect(mocks.createAndProvisionSession).toHaveBeenCalledOnce();
    manager.dispose();
  });

  it.each(['creation event', 'reconnect read'])('registers the exact failed optimistic row via %s without resending', async (source) => {
    const { registeredSessionData } = await import('./session-page-guards');
    const manager = makeSessionManager();
    try {
      mocks.createAndProvisionSession.mockRejectedValueOnce(Object.assign(new Error('No reply'), { code: 'unreachable' }));
      await expect(manager.createSession({ projectId: 'project-1',
        sessionConfig: { version: '1', name: 'Pending', initialSession: { id: 'pending', provider: 'claude', initialPrompt: 'Start' } },
        workspaceConfig: { workspace: { kind: 'worktree' } },
      } as never)).rejects.toMatchObject({ code: 'unreachable' });
      manager.acceptCreatedSession(makeSession({ id: 'pending', projectId: 'another-project' }));
      manager.acceptCreatedSession(makeSession({ id: 'another-session' }));
      expect(registeredSessionData(manager.sessions.get('pending')!)).toBeUndefined();
      const row = makeSession({ id: 'pending', title: 'Host chose this' });
      if (source === 'creation event') manager.acceptCreatedSession(row);
      else {
        mocks.getSessionsForProject.mockResolvedValueOnce([row]);
        await manager.resync();
      }
      const confirmed = manager.sessions.get('pending')!;
      expect(registeredSessionData(confirmed)?.title).toBe('Host chose this');
      expect(confirmed.phase).toBe('idle');
      manager.acceptCreatedSession(makeSession({ id: 'pending' }));
      expect(manager.sessions.get('pending')).toBe(confirmed);
      expect(mocks.createAndProvisionSession).toHaveBeenCalledOnce();
    } finally {
      manager.dispose();
    }
  });
});
