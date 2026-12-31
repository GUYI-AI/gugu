import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { customModelRefFromOption, runtimeModelId } from '@gugu/session-core/models/custom-model';
import { makeObservable, observable, reaction, runInAction, toJS } from 'mobx';
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit';
import { notify } from '@/lib/notices';
import { match } from 'ts-pattern';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import type { GitRepositoryStore } from '@renderer/features/projects/stores/git-repository-store';
import { getProjectManagerStore } from '@renderer/features/projects/stores/project-selectors';
import type { ProjectSettingsStore } from '@renderer/features/projects/stores/project-settings-store';
import { getSessionGitWorktreeStore } from '@renderer/features/sessions/stores/session-selectors';
import { leaveSessionView } from '@renderer/features/sessions/leave-session-view';
import { onMachineEvent, rpc } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { workspaceEvents } from '@renderer/features/sessions/workspace-backend/workspace-backend';
import { readWorkspace } from '@/lib/workspace/workspace';
import {
  sessionChangedChannel,
  sessionCreatedChannel,
} from '@shared/core/sessions/sessionEvents';
import { sessionBornInChatId, type Session } from '@shared/core/sessions/sessions';
import { firstUtteranceOf, initialAgentStatus } from '@shared/core/sessions/initial-agent-status';
import { gitWorktreeUpdateChannel } from '@shared/core/git/events';
import { prSyncProgressChannel, prUpdatedChannel } from '@shared/core/pull-requests/prEvents';
import type { PullRequest } from '@shared/core/pull-requests/pull-requests';
import {
  lifecycleScriptStatusChannel,
  sessionProvisionProgressChannel,
  sessionProvisionedChannel,
  sessionReclaimedChannel,
} from '@shared/core/sessions/provisionEvents';
import type {
  CreateSessionError,
  CreateSessionParams,
  ProvisionWorkspaceError,
} from '@shared/core/sessions/create-session';
import type { SessionViewSnapshot } from '@shared/view-state';
import { SessionCreationFailedError, type SessionFailure } from './session-failure';

import {
  createUnprovisionedSession,
  createUnregisteredSession,
  isProvisioned,
  isRegistered,
  isUnprovisioned,
  isUnregistered,
  type SessionPageStore,
} from './session-store';
import { hasWorkspaceFailure } from './session-page-guards';
import { terminalRegistry } from './terminal-registry';
import { workspaceRegistry } from './workspace-registry';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { rendererLogger } from '../../../../../lib/log';
import { agentsMetadata } from '@renderer/lib/stores/agent-replicas';
import { rememberSession } from '@renderer/features/command-palette/recent-sessions';

/**
 * 这一家 hooks descriptor 的 kind(#6206 状态源判据的输入),读 `useAgents` 同一份清单:composer 选 harness 时
 * 已经拉过,缓存命中即时返回;没拉过(别的新建面)就拉一次。清单里没有这一家 ⇒ 抛:乐观对象与落库行必须
 * 同一组输入,❌ 猜一个 hooks kind。
 */
async function agentHooksKind(provider: string): Promise<string> {
  // The list in hand (❌ read again past its 30 s, failing creation while it is right there); read only when none is.
  const held = agentsMetadata.peek(null);
  const agents = held.state === 'value' ? held.value : await agentsMetadata.fetch(null);
  const agent = agents.find((candidate) => candidate.id === provider);
  if (!agent) throw new Error(`session-manager: agent catalog has no '${provider}' at session creation`);
  return agent.capabilities.hooks.kind;
}

// 失败在 store 里只以**领域语义**存放（见 session-failure.ts）：不成句、不认识 catalog、不读 locale。
// 成句在渲染边界（sessionErrorMessage）发生 —— 切换语言时那条已经显示出来的错误才会跟着变，
// 而且不需要重跑任何创建/准备流程。setup step 名与底层 message 都作为具名字段原样保存。
function createSessionFailure(error: CreateSessionError): SessionFailure {
  return match<CreateSessionError, SessionFailure>(error)
    .with({ type: 'project-not-found' }, () => ({ kind: 'project-not-found' }))
    .with({ type: 'harness-unavailable' }, (e) => ({
      kind: 'harness-unavailable' as const,
      reason: e.reason,
      providerId: e.providerId,
      harnessName: e.harnessName,
      detail: e.detail,
      ...(e.installError && { installError: e.installError }),
    }))
    .with({ type: 'provision-failed' }, (e) => ({ kind: 'raw' as const, detail: e.message }))
    .with({ type: 'provision-timeout' }, (e) => ({
      kind: 'provision-timeout' as const,
      timeoutMs: e.timeoutMs,
    }))
    .exhaustive();
}

function provisionWorkspaceFailure(error: ProvisionWorkspaceError): SessionFailure {
  return match<ProvisionWorkspaceError, SessionFailure>(error)
    .with({ type: 'no-intent' }, () => ({ kind: 'workspace-no-intent' }))
    .with({ type: 'missing-workspace' }, () => ({ kind: 'workspace-missing' }))
    .with({ type: 'workspace-folder-missing' }, ({ path }) => ({ kind: 'workspace-folder-missing', path }))
    .with({ type: 'setup-failed' }, (e) => ({
      kind: 'setup-step-failed',
      stepKind: e.stepKind,
      stepErrorType: e.stepErrorType,
    }))
    .exhaustive();
}

const sessionLog = rendererLogger('session-manager');

/** provision 时要恢复的视图状态(会话工作区节点的 `view`);页签布局(同一节点的 `tabs`)由 paneLayout.hydrate 同步读。 */
function loadSavedSessionView(sessionId: string): SessionViewSnapshot | undefined {
  return readWorkspace<SessionViewSnapshot>(['sessions', sessionId], 'view');
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 一个项目里的会话在会话页的那一份(按会话 id 记)。会话出现、消失跟着会话自己的事件走:
 * session:created(新建、派生、分叉、从历史恢复)放进来,归档拿出去。
 */
/**
 * A session this page created, now that the host has its row: registered, its workspace being prepared. The one step
 * from creating, whichever comes first (the host's session:created or the creation call's answer). Conversation and
 * terminal registries were already acquired in the optimistic phase.
 */
function registerCreated(store: SessionPageStore): void {
  const workspaceId = store.data.workspaceId;
  store.transitionToUnprovisioned('provision');
  if (workspaceId) store.workspaceId = workspaceId;
}

export class ProjectSessionsStore {
  private readonly projectId: string;
  private readonly _repository: GitRepositoryStore;
  private readonly _settingsStore: ProjectSettingsStore;
  private _loadPromise: Promise<void> | null = null;
  private _provisionPromises = new Map<string, Promise<void>>();
  /** Sessions this window has asked for and not yet been answered about. */
  private readonly _creating = new Set<string>();
  private readonly _offs: Array<() => void>;
  private _disposeRepositoryReaction: (() => void) | null = null;

  sessions = observable.map<string, SessionPageStore>();
  /** 会话列表头一回读的结果。reading 时「列表里没有这条」不等于「不存在」;failed = 没读成(人的动作据此说「准备失败」)。 */
  listState: 'reading' | 'read' | 'failed' = 'reading';

  constructor(
    projectId: string,
    repository: GitRepositoryStore,
    settingsStore: ProjectSettingsStore
  ) {
    this.projectId = projectId;
    this._repository = repository;
    this._settingsStore = settingsStore;
    makeObservable(this, { sessions: observable, listState: observable });

    // 这个项目在哪台机器上,它的会话事件就在那台机器上订(本机 = null)。
    const machine = machineRegistry.machineOf(projectId);
    this._offs = this._watchProject(machine);

    this._disposeRepositoryReaction = reaction(
      () => this._repository.pullRequestRepositoryUrl,
      () => this._reloadProvisionedPrs()
    );
  }

  private _watchProject(machine: ReturnType<typeof machineRegistry.machineOf>): Array<() => void> {
    return [
      onMachineEvent(machine, sessionCreatedChannel, ({ session }) => this.acceptCreatedSession(session)),
      // 归档 = 这条会话离开列表:与删除同形,收起它在会话页的那一份(恢复时 session:created 再放回来)。
      // 人先离开它的视图,再拆它:不论从哪里归档(侧栏、通讯录、设置、别的机器、agent 自己),这一条推送都会到,
      // ❌ 让它的视图自己听 —— 这里先拆掉它,它那条监听就再也轮不到(同一个事件里被退订),屏上只剩一块空白。
      onMachineEvent(machine, sessionChangedChannel, ({ sessionId, projectId: evtProjectId, changes }) => {
        if (evtProjectId !== this.projectId || !changes.archivedAt) return;
        // An offline restore can be refused on reconnect, after its original dialog is gone.
        const refusal = resourceLimitMessage(changes.restoreRefusal);
        if (refusal) notify({ tier: 'error', title: refusal });
        rememberSession(sessionId, true);
        // A refused creation is withdrawn (archived) before its answer says why: the person goes back to where they
        // asked from, where that reason and their words are, ❌ to an empty screen.
        leaveSessionView(sessionId, this._creating.has(sessionId) ? 'new-session' : 'screen');
        this._removeSessionLocally(sessionId);
      }),
      onMachineEvent(machine, sessionProvisionProgressChannel, ({ sessionId, projectId: evtProjectId, message }) => {
        if (evtProjectId !== this.projectId) return;
        const store = this.sessions.get(sessionId);
        if (!store?.isBootstrapping) return;
        runInAction(() => { store.provisionProgressMessage = message; });
      }),
      onMachineEvent(machine, lifecycleScriptStatusChannel, (statusEvent) => {
        if (
          statusEvent.projectId !== this.projectId ||
          statusEvent.status !== 'failed' ||
          !statusEvent.surfaceFailure
        ) {
          return;
        }
        const { workspaceId, type, message } = statusEvent;
        // 脚本是工作区的;报给人看时带上在这个工作区里的一条会话的名字。
        const sessionName = [...this.sessions.values()].find((session) => session.workspaceId === workspaceId)?.displayName;
        const label = type[0].toUpperCase() + type.slice(1);
        notify({
          title: sessionName
            ? translateSessionMessage('sessionError.scriptFailedForTask', { label, sessionName })
            : translateSessionMessage('sessionError.scriptFailed', { label }),
          // description 是用户自己那段脚本的输出,不是内部报错 —— 留着。
          description: message,
          tier: 'error',
        });
      }),
      // Handles sessions provisioned by the automation path (or any main-process caller)
      // without renderer-initiated RPCs. The `isUnprovisioned` guard prevents a
      // double-transition if the renderer-driven RPC already completed first.
      onMachineEvent(machine, sessionProvisionedChannel, ({ sessionId, projectId: evtProjectId, path, workspaceId }) => {
        if (evtProjectId !== this.projectId) return;
        // A local retry gets its answer after the host has resumed the held start. The earlier mount event alone
        // would open the transcript with the previous attempt's failed rows.
        if (this._provisionPromises.has(sessionId) && hasWorkspaceFailure(this.sessions.get(sessionId))) return;
        void this._doHandleProvisioned(sessionId, path, workspaceId);
      }),
      // spec idle-reclaim:回收停的是会话**进程**,界面原样留着 —— 会话挂起成「没准备」,视图模型(页签、聊天那份
      // store 和它的滚动位置)不动;下次显示时 view.tsx 照常 provision,终端腿按原会话续上,聊天腿下一句话再起(#6497)。
      // #6950:这里曾把视图模型 dispose 掉换一个新的,于是切回去贴到了底部、右栏还多出一个页签。
      // ❌ 释放会话表 / 终端表(归档那样):没准备的会话也靠它们给侧栏出行,表不计引用,一放就整张没了。
      onMachineEvent(machine, sessionReclaimedChannel, ({ sessionId, projectId: evtProjectId }) => {
        if (evtProjectId !== this.projectId) return;
        const session = this.sessions.get(sessionId);
        if (!session || !isProvisioned(session)) return;
        runInAction(() => session.transitionToUnprovisioned('idle'));
      }),
      onMachineEvent(machine, prUpdatedChannel, ({ prs }) => this._applyPullRequestUpdates(prs)),
      onMachineEvent(machine, prSyncProgressChannel, (progress) => {
        if (progress.status !== 'done') return;
        const repoUrl = this._repository.pullRequestRepositoryUrl;
        if (repoUrl && progress.remoteUrl === repoUrl) this._reloadProvisionedPrs();
      }),
      workspaceEvents.on(gitWorktreeUpdateChannel, (payload) => {
        if (payload.projectId !== this.projectId || payload.update.kind !== 'head') return;
        this._reloadProvisionedPrs(payload.workspaceId);
      })
    ];
  }

  private _applyPullRequestUpdates(prs: readonly PullRequest[]): void {
    const repoUrl = this._repository.pullRequestRepositoryUrl;
    if (!repoUrl) return;
    for (const pr of prs) {
      if (pr.repositoryUrl !== repoUrl) continue;
      for (const [, store] of this.sessions) {
        if (!isRegistered(store)) continue;
        const branchName = getSessionGitWorktreeStore(this.projectId, store.id)?.branchName;
        if (branchName !== pr.headRefName) continue;
        runInAction(() => {
          const idx = store.prs.findIndex((p) => p.url === pr.url);
          store.prs = idx >= 0 ? store.prs.map((p, i) => (i === idx ? pr : p)) : [...store.prs, pr];
        });
      }
    }
  }

  private _reloadProvisionedPrs(workspaceId?: string): void {
    for (const store of this.sessions.values()) {
      if (isProvisioned(store) && (workspaceId === undefined || store.workspaceId === workspaceId)) {
        void this._reloadPrsForSession(store);
      }
    }
  }

  acceptCreatedSession(session: Session): void {
    if (session.projectId !== this.projectId) return;
    const held = this.sessions.get(session.id);
    // This page's own optimistic session: the host has its row now, so creating is over (every create failure returns
    // before the row is written; only preparing its workspace is left, which the creation call goes on to do). It is drawn
    // as a session from here, ❌ held as "creating" until that whole call returns.
    if (held && isUnregistered(held) && held.phase === 'creating') {
      runInAction(() => registerCreated(held));
      return;
    }
    // Losing the create reply can leave a failed optimistic row even though the host committed it.
    if (held && held.phase !== 'create-error') return;
    runInAction(() => {
      held?.dispose();
      this.sessions.set(session.id, createUnprovisionedSession(session));
      // Acquire conversation/terminal managers inside the same action so the
      // WorkspaceViewModel's reaction on `sessions.size` registers the
      // manager's observable map as a dependency on its first evaluation.
      sessionRegistry.acquire(session.id, this.projectId, [session]);
      terminalRegistry.acquire(session.id, this.projectId);
    });
  }

  private async _reloadPrsForSession(store: SessionPageStore): Promise<void> {
    if (!isRegistered(store)) return;
    const result = await rpc.pullRequests.getPullRequestsForSession(this.projectId, store.id);
    if (!result.success) return;
    runInAction(() => {
      store.prs = result.data.prs;
    });
  }

  private _releaseSessionRegistries(sessionId: string): void {
    sessionRegistry.release(sessionId);
    terminalRegistry.release(sessionId);
  }

  private _removeSessionLocally(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this._releaseSessionRegistries(sessionId);
    session.dispose();
    runInAction(() => {
      this.sessions.delete(sessionId);
    });
  }

  /** 读这个项目的会话(没归档的),各建一份;工作区的改动行数一起带上(侧栏没挂载时也显示)。 */
  private async _readProject(): Promise<{
    sessions: Session[];
    gitByWorkspace: Map<string, { linesAdded: number; linesDeleted: number }>;
  }> {
    const [sessions, workspaces] = await Promise.all([
      rpc.sessions.getSessionsForProject(this.projectId),
      rpc.sessionCreate.getProjectWorkspaces(this.projectId),
    ]);
    const gitByWorkspace = new Map<string, { linesAdded: number; linesDeleted: number }>();
    for (const ws of workspaces) {
      if (ws.linesAdded != null) gitByWorkspace.set(ws.id, { linesAdded: ws.linesAdded, linesDeleted: ws.linesDeleted ?? 0 });
    }
    return { sessions, gitByWorkspace };
  }

  private _adopt(session: Session, git: { linesAdded: number; linesDeleted: number } | undefined): void {
    const store = createUnprovisionedSession(session);
    store.workspaceGit = git;
    this.sessions.set(session.id, store);
    sessionRegistry.acquire(session.id, this.projectId, [session]);
  }

  /**
   * #6264 别的机器断开又连上:重读会话并补齐(loadSessions 只读一次;断开那段时间的推送收不到)。
   * 只补不删 —— 删除 / 归档有自己的推送,断线期间错过的由下一次打开这台机器的项目纠正。
   */
  async resync(): Promise<void> {
    const { sessions, gitByWorkspace } = await this._readProject();
    runInAction(() => {
      for (const session of sessions) {
        const held = this.sessions.get(session.id);
        if (!held) {
          this._adopt(session, session.workspaceId ? gitByWorkspace.get(session.workspaceId) : undefined);
          continue;
        }
        if (held.phase === 'create-error') this.acceptCreatedSession(session);
        else sessionRegistry.get(session.id)?.reconcile([session]);
      }
    });
  }

  loadSessions(): Promise<void> {
    if (!this._loadPromise) {
      this._loadPromise = this._readProject()
        .then(({ sessions, gitByWorkspace }) => {
          runInAction(() => {
            for (const session of sessions) {
              this._adopt(session, session.workspaceId ? gitByWorkspace.get(session.workspaceId) : undefined);
            }
            this.listState = 'read';
          });
        })
        .catch((e) => {
          console.error('Error loading sessions', e);
          runInAction(() => {
            this.listState = 'failed';
          });
        });
    }
    return this._loadPromise;
  }

  async createSession(params: CreateSessionParams, options?: { onOptimistic?: () => void }) {
    const ic = params.sessionConfig.initialSession;
    if (!ic) throw new Error('createSession: a session is created together with its initial agent config');
    const id = ic.id;
    const initialHooksKind = await agentHooksKind(ic.provider);
    const workspace = params.workspaceConfig.workspace;
    const firstUtterance = firstUtteranceOf(ic);
    const now = new Date().toISOString();
    const optimistic: Session = {
      id,
      projectId: this.projectId,
      // Readers can reference the repository workspace before provisioning completes.
      workspaceId: workspace.workspaceId,
      ...(params.sessionConfig.linkedIssue && { linkedIssue: params.sessionConfig.linkedIssue }),
      ...(params.automationRunId && { automationRunId: params.automationRunId }),
      providerId: ic.provider as AgentProviderId,
      title: ic.title ?? '',
      // Born now: its row says it is being named (agentNamingUntil) until the host's name arrives.
      createdAt: now,
      lastInteractedAt: now,
      ...(ic.permissionMode !== undefined && { permissionMode: ic.permissionMode }),
      model: runtimeModelId(ic.model),
      customModel: customModelRefFromOption(ic.model) ?? undefined,
      effort: ic.effort,
      initialQueue: ic.initialQueue,
      startupOrigin: ic.startupOrigin,
      initialMessageId: ic.initialMessageId,
      taskChatId: ic.taskChatId,
      // #2599 where this agent lives, by the row's own rule: this object stays the session's data after the host's
      // `session:created` arrives (acceptCreatedSession keeps the one it holds), so leaving it out would show a just-created
      // agent nowhere until the next restart.
      bornInChatId: sessionBornInChatId({ birthChatId: params.birthGroup?.chatId, taskChatId: ic.taskChatId }),
      // spec session-resume：创建 = 带着第一句话开一件活，那句话此刻就在手上。漏掉它，面板会在
      // 首轮落进 transcript 之前把这条会话读成「空白会话」，于是「今天我们做点什么？」这块占位页
      // 闪一下再消失，输入框也跟着从「随心输入」切成「要求后续变更」—— 一次纯粹的假状态。
      // 用共享的那把尺子(服务端 build-session-row 用的是同一把)：首轮可能只写在
      // initialPrompt / initialQueue 里，自己在这儿判一遍必然漏。
      ...(firstUtterance ? { firstUtterance } : {}),
      runtime: ic.type ?? 'pty',
      // @@@2504 — mirror the status the create transaction is about to persist. Left unset this
      // object read as `idle`, so a creation that explicitly carried work flashed Idle→Working.
      // 同一把尺子也要同一组输入:没有状态源的终端会话(#6206)这里同样是 `null`,否则先闪一下转圈。
      agentStatus: initialAgentStatus(ic, { runtime: ic.type ?? 'pty', hooksKind: initialHooksKind }),
      agentStatusSeen: true,
    };
    // The session is created on its project's machine: it is that machine's from now on. Its page opens before the machine
    // answers the creation (onOptimistic), and what the page reads then (its history, whether it runs) must go there.
    const machine = machineRegistry.machineOf(this.projectId);
    if (machine) machineRegistry.propose(machine, [id]);
    // A chat its creator saw full is asked before anything is created (gugu-dev#2565), drawn rows included: nothing shows
    // until it admits the agent, and then the host's session:created draws the row (acceptCreatedSession).
    const drawn = !params.birthGroup?.seenFull;
    if (drawn) {
      runInAction(() => {
        this.sessions.set(id, createUnregisteredSession(optimistic));
        sessionRegistry.acquire(id, this.projectId, [optimistic]);
        terminalRegistry.acquire(id, this.projectId);
      });
    }

    this._creating.add(id);
    const pending = this._completeCreateSession(params, optimistic);
    this._provisionPromises.set(id, pending);
    try {
      if (drawn) options?.onOptimistic?.();
      await pending;
      if (!drawn) options?.onOptimistic?.();
    } finally {
      this._creating.delete(id);
      if (this._provisionPromises.get(id) === pending) this._provisionPromises.delete(id);
    }
  }

  private async _completeCreateSession(params: CreateSessionParams, optimistic: Session) {
    const id = optimistic.id;
    const outcome = await rpc.sessionCreate
      .createAndProvisionSession(JSON.parse(JSON.stringify(toJS(params))) as typeof params)
      .catch((e: unknown) => {
        // 抛出来的是未知错误：原文逐字存进 store，渲染时原样呈现、永不翻译。
        const message = e instanceof Error ? e.message : String(e);
        runInAction(() => {
          const current = this.sessions.get(id);
          // The host had already made its row (session:created): the session exists, only preparing it failed.
          if (current && isUnprovisioned(current) && current.phase === 'provision') {
            current.phase = 'provision-error';
            current.failure = { kind: 'raw', detail: message };
            return;
          }
          if (current && isUnregistered(current)) {
            current.phase = 'create-error';
            current.failure = { kind: 'raw', detail: message };
            // @@@2504 — creation failed, so the session the optimistic phase minted never existed.
            // Drop it instead of leaving a conversation whose birth status reads Working forever.
            // One the host already told of (session:created) is a session: it keeps its data.
            this._releaseSessionRegistries(id);
          }
        });
        throw e;
      });

    if (outcome.stage === 'create') {
      const result = outcome.result;
      const failure = createSessionFailure(result.error);
      // @@@5173 引擎不可用 ⇒ 库里根本没建出这条会话(createSession 的前置检查在事务之前就返回了)。
      // 其余失败留一条 create-error 行,是为了让用户在侧栏看见原因;这一种**没有行可留** ——
      // 留下来的那条转不完的空行,恰恰就是本 issue 要消灭的「还得用户自己去删的东西」。
      // The creation callback owns the shared notice and retained draft. The store only returns
      // the typed failure; emitting another toast here duplicates the same catalog problem.
      if (result.error.type === 'harness-unavailable') {
        this._removeSessionLocally(id);
        throw new SessionCreationFailedError(result.error.type, failure);
      }
      runInAction(() => {
        const current = this.sessions.get(id);
        if (current && isUnregistered(current)) {
          current.phase = 'create-error';
          current.failure = failure;
        }
        this._releaseSessionRegistries(id);
      });
      // 面向开发者的抛出：稳定的协议 error type，不是产品文案（后者由 store 里的 failure 渲染）。
      throw new SessionCreationFailedError(result.error.type, failure);
    }

    runInAction(() => {
      const current = this.sessions.get(id);
      // Already registered when the host's session:created came first (acceptCreatedSession).
      if (current && isUnregistered(current)) registerCreated(current);
    });

    this._settingsStore.pageData.invalidate();

    // The host already prepared the workspace in the same call; its answer goes through the one provision path.
    await this._doProvision(id, async () => {
      if (outcome.stage === 'provision-error') throw new Error(outcome.message);
      return outcome.result;
    });
  }

  provisionSession(sessionId: string): Promise<void> {
    // An open of a task still being created or prepared joins that one host operation before any device read.
    // Registered before the first await: two opens in the same moment (the pane and the view) are one provision.
    const inFlight = this._provisionPromises.get(sessionId);
    if (inFlight) return inFlight;
    const promise = this._mountAndProvision(sessionId).finally(() => {
      if (this._provisionPromises.get(sessionId) === promise) this._provisionPromises.delete(sessionId);
    });
    this._provisionPromises.set(sessionId, promise);
    return promise;
  }

  private async _mountAndProvision(sessionId: string): Promise<void> {
    try {
      await getProjectManagerStore().mountProject(this.projectId);
      await this.loadSessions();
    } catch (error) {
      // 调用方(会话视图的自动准备)吞掉异常:这里不落成失败态,人就对着「正在准备文件…」一直转下去。
      this.markProvisionFailed(sessionId, error);
      throw error;
    }

    const session = this.sessions.get(sessionId);
    if (!session || !isUnprovisioned(session)) return;

    runInAction(() => {
      session.phase = 'provision';
    });

    await this._doProvision(sessionId);
  }

  private async _doProvision(sessionId: string,
    provision = () => rpc.sessionCreate.provisionWorkspace(sessionId)): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || !isUnprovisioned(session)) return;

    const wsId = session.data.workspaceId;

    // Single-phase provision: workspace bootstrap + provider construction + registration.
    if (wsId) workspaceRegistry.setBootstrapState(this.projectId, wsId, { kind: 'resolving' });
    let result: Awaited<ReturnType<typeof rpc.sessionCreate.provisionWorkspace>>;
    try {
      result = await provision();
    } catch (error) {
      // #6264 这一问没答回来(别的机器上的会话:连接此刻断了 / 连不上)。❌ 停在「正在准备文件…」一直转:
      // 落成失败态,界面给「重试」,话是连接那一层给的人话(「此刻连不上 Linux 2」)。
      this.markProvisionFailed(sessionId, error);
      return;
    }
    if (!result.success) {
      const failure = provisionWorkspaceFailure(result.error);
      if (wsId) workspaceRegistry.setBootstrapState(this.projectId, wsId, { kind: 'error', failure });
      runInAction(() => {
        const current = this.sessions.get(sessionId);
        if (current && isUnprovisioned(current)) {
          current.phase = 'provision-error';
          current.failure = failure;
        }
      });
      return;
    }

    if (wsId) workspaceRegistry.setBootstrapState(this.projectId, wsId, { kind: 'ready' });

    await this._doHandleProvisioned(sessionId, result.data.path, result.data.workspaceId);
  }

  /** 准备没成(没答回来,不是主进程答了「失败」):落成可重试的失败态。 */
  private markProvisionFailed(sessionId: string, error: unknown): void {
    sessionLog.warn({ projectId: this.projectId, sessionId, err: formatErrorMessage(error) }, 'provisionSession did not get an answer');
    runInAction(() => {
      const current = this.sessions.get(sessionId);
      if (!current || !isUnprovisioned(current)) return;
      const wsId = current.data.workspaceId;
      const failure: SessionFailure = { kind: 'raw', detail: formatErrorMessage(error) };
      if (wsId) workspaceRegistry.setBootstrapState(this.projectId, wsId, { kind: 'error', failure });
      current.phase = 'provision-error';
      current.failure = failure;
    });
  }

  private async _doHandleProvisioned(
    sessionId: string,
    path: string,
    workspaceId: string
  ): Promise<void> {
    const savedSnapshot = loadSavedSessionView(sessionId);
    const opened = runInAction(() => {
      const current = this.sessions.get(sessionId);
      if (!current || !isUnprovisioned(current)) return false;
      sessionRegistry.acquire(sessionId, this.projectId);
      terminalRegistry.acquire(sessionId, this.projectId);
      current.transitionToProvisioned(path, workspaceId, this._repository, savedSnapshot);
      current.activate();
      return true;
    });
    // 会话的 PR 在它打开时取(会话页里的 PR 视图用);❌ 列出时给每条会话各问一次 —— 381 条就是 381 问。
    // 打开只有一次:准备的回包和 sessionProvisioned 广播都会走到这里,只有真正把它转成已准备的那一次去取。
    const session = this.sessions.get(sessionId);
    if (opened && session && isProvisioned(session)) void this._reloadPrsForSession(session);
  }

  async setSessionPinned(sessionId: string, isPinned: boolean): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    await session.setPinned(isPinned);
  }

  /** Every session store goes, with what the registries hold for it, and this project stops listening to its host. */
  forgetSessions(): void {
    for (const sessionId of [...this.sessions.keys()]) this._removeSessionLocally(sessionId);
    this.dispose();
  }

  dispose(): void {
    for (const off of this._offs.splice(0)) off();
    this._disposeRepositoryReaction?.();
    this._disposeRepositoryReaction = null;
  }
}
