import type { IAcpBehavior } from '@gugu/session-core/agents/plugins';
import { noteCodexPreparation } from './codex-preparation-progress';
import type { AcpPermissionParams } from '@gugu/session-core/agents/plugins';
import { trimItemsForTransport } from '@gugu/session-core/session-record';
import { randomUUID } from 'node:crypto';
import type { HistoryCursor } from '@gugu/session-core/acp/client';
import os from 'node:os';
import type {
  CreateTerminalRequest,
  CreateTerminalResponse,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import type {
  AcpCancelTurnError,
  AdapterExit,
  AcpStopBackgroundTaskError,
  AcpChangeQueuePromptOrderError,
  AcpDeleteQueuedPromptError,
  AcpEditQueuedPromptError,
  AcpExportRawLogError,
  AcpExportTranscriptError,
  AcpQueuePromptError,
  AcpResolvePermissionError,
  AcpSendPromptError,
  AcpSetModeOptionError,
  AcpSetModelOptionError,
  AcpSetPromptDraftError,
  AcpStartProgress,
  AcpStartSessionError,
  AcpStartStage,
  AcpSteerQueuedPromptError,
  AcpStopSessionError,
  InvalidStateError,
  NormalizedEvent,
  PromptInput,
  PromptDraftUpdate,
  QueuedPrompt,
  QueuedPromptEdit,
  SessionFailure,
  SessionState,
  SessionSummary,
  TerminalState,
  TranscriptTurn,
} from '@gugu/session-core/acp';
import {
  acpErr,
  isAutoApproveIntent,
  isProviderSessionMissingError,
  RECENT_ACTION_MAX_ENTRIES,
  RECENT_ACTION_WINDOW_MS,
} from '@gugu/session-core/acp';
import { applyStartupSettings, chooseStartupSetting, type StartupSettingsDeps } from './startup-settings';
import type { Lease, Result } from '@gugu/session-shared';
import { ok, toSerializedError } from '@gugu/session-shared';
import type { Logger } from '@gugu/session-shared/logger';
import { acquireAsResult } from '@gugu/session-wire/util';
import { buildAgentClient, type InboundRouter } from '../agent-ports/agent-client';
import type { FsPort } from '../agent-ports/fs-port';
import type { AgentTerminalManager } from '../agent-ports/terminal-manager';
import type { TerminalPort } from '../agent-ports/terminal-port';
import type { TerminalLiveRegistry } from './terminal-live-registry';
import {
  buildForkSessionRequest,
  buildLoadSessionRequest,
  buildNewSessionRequest,
  initialConfigMeta,
  providerEnv,
} from './session-setup-requests';
import {
  isAcpConnectionError,
  makeAcpConnectionKey,
  type AcpConnectionContext,
  type AcpConnectionSource,
  type PooledAcpProcess,
} from '../connection/source';
import { SessionCell, type AcpChatHistory } from '../session/cell';
import { pendingPermissionWaits } from '../session/permission-broker';
import { classifyTurnFailure } from '../session/turn-failure';
import type { LiveSettingApplyResult, SessionCellCallbacks, SessionCellDeps, TurnEnvelope } from '../session/cell-deps';
import { historyUnknownReason } from './history-recovery';
import {
  createAcpSessionLiveHost,
  createAcpSessionsLiveHost,
  createSessionLiveModels,
  createSessionsListModel,
  publishLiveModelState,
  type AcpSessionLiveHost,
  type AcpSessionsLiveHost,
  type SessionLiveModels,
  type SessionsListModel,
} from '../state/live-models';
import type { AcpRuntimeDeps, AcpStartInput, SendPromptInput } from './types';
import { CLAUDE_CACHE_LAST_REQUEST_MAX_AGE_MS, IdleCompaction, claudeCacheIdleCompaction, type IdleCompactionPolicy } from './idle-compaction';
import { readPromptCache, resolveClaudeIdleCompaction } from './claude-idle-compaction';
import type { HistoryPage, SessionRecord, StartupNotice, StartupSettingDimension } from './session-manager-record';
import { closedSessionState, initialLastSynced, sameQueuedPrompts } from './session-state-shapes';
import { ephemeralForkMeta, isRecord, mergeClaudeOptions, sessionOpenMeta, usesHostCredentials } from './start-input-meta';
import { isAuthRequiredError, toProviderSerializedError } from './provider-start-errors';
import { collectToolNodes, type RecentActionState } from './summary-recent-actions';
import { discoveryFs, mergeCommands, type IAcpBehaviorDiscover, type IAcpBehaviorReadRules } from './provider-commands';
import { startFailureMessage } from './start-failure-message';
import { ProviderSessionRoutes } from './provider-session-routes';

export type { HistoryPage } from './session-manager-record';

/** 流式正文的显示节拍(毫秒):一拍里的改动合成一次推送。 */
const TRANSCRIPT_TICK_MS = 100;

type StartupProgram = {
  providerSessionId: AcpStartInput['providerSessionId'];
  sessionProgram: string | null;
  contextResetReason: string | null;
};

type StartupFork = {
  behavior: IAcpBehavior;
  resolveForkSource: IAcpBehavior['resolveForkSource'];
  sourceConnection: Parameters<NonNullable<IAcpBehavior['resolveForkSource']>>[0]['sourceConnection'];
  isPersistentFork: boolean;
  forkMeta: ReturnType<NonNullable<IAcpBehavior['forkViaNewSessionMeta']>>;
};

type StartupOpening = {
  input: AcpStartInput;
  record: SessionRecord;
  acquired: Lease<PooledAcpProcess>;
  observeMetadata: (response: unknown) => Promise<void>;
  startupNotices: StartupNotice[];
  initialQueueAdmitted: boolean;
  neverRanMissing: unknown;
};

type StartupResult = Result<{ providerSessionId: string }, AcpStartSessionError>;

type StartupOpenFailure = Extract<Result<never, AcpStartSessionError>, { success: false }>;

// 接回原 provider session 的两条 ACP 标准路,按适配器 initialize 声明的能力挑:`session/load` 把历史重放
// 回来;`session/resume` 只接上上下文、不重放(会话页的历史本来就在宿主自己的库里)。两样都没声明 ⇒ 下面
// 退回 `session/new`。两样都声明时走 load:重放是更强的那一个,行为与只认 load 时一样。
function startupReattach(connection: PooledAcpProcess) {
  if (connection.supportsLoadSession && connection.agent.loadSession) {
    return { replays: true, open: connection.agent.loadSession.bind(connection.agent) };
  }
  if (connection.supportsResumeSession && connection.agent.resumeSession) {
    return { replays: false, open: connection.agent.resumeSession.bind(connection.agent) };
  }
  return null;
}

export class SessionManager implements InboundRouter {
  readonly sessionHost: AcpSessionLiveHost = createAcpSessionLiveHost();
  readonly sessionsHost: AcpSessionsLiveHost = createAcpSessionsLiveHost();
  readonly sessionsList: SessionsListModel = createSessionsListModel(this.sessionsHost);
  private readonly conversationPreviews = new WeakMap<SessionCell, string>();
  private readonly cells = new Map<string, SessionRecord>();
  private readonly recentActions = new Map<string, RecentActionState>();
  private readonly providerRoutes = new ProviderSessionRoutes();
  private readonly startingSessions = new Map<
    string,
    Promise<Result<{ providerSessionId: string }, AcpStartSessionError>>
  >();

  /**
   * 正在重连的会话 → **它当初是怎么丢的**。
   *
   * ⚠️ 这里此前只是一个 `Set<string>`:重连成功后把断开时在飞的那一轮结算成裸
   * `{kind:'error', reason:'prompt_failed'}` —— 用户看到「这条指令没能送达」,
   * 而真相是「适配器没了,这一轮的结局不明」。丢的不是那条指令,是那个引擎。
   * ⇒ 换成 Map,把丢失的原因一起带到结算处(#5858)。
   */
  private readonly reconnectingSessions = new Map<string, SessionFailure | null>();
  /** A lost session may be explicitly reconnected while its dead adapter is still being evicted. */
  private readonly invalidatingProcesses = new Map<string, Promise<void>>();
  /** Terminal transcript retained for the session page after an abnormal provider exit (spec boundary). */
  private readonly closedSessionHistories = new Map<string, TranscriptTurn[]>();
  /**
   * @@@history-change-cursor — 每条会话一个改动游标:已提交的每一轮(按对象身份)记下它是在第几次改动时出现的。
   * reducer 不原地改回合:新增的、改过的轮都是新对象,于是「游标之后有哪些轮」= 没见过的对象 + 记号比游标大的对象。
   * 界面每提交一轮只取这一段(远程看的人每一字节都经咕咕云中转,10-26 事故里是每轮重读整份 7 MB)。
   */
  private readonly historyRevs = new Map<string, { epoch: string; rev: number; of: WeakMap<TranscriptTurn, number> }>();
  /** Suppress the cell's close callback while onProcessClosed owns cleanup ordering. */
  private readonly processingProcessClose = new Set<string>();
  /** A deliberate stop must not be reclassified as an abnormal provider failure. */
  private readonly intentionalProcessCloses = new Set<string>();
  private readonly stoppingSessions = new Map<string, Promise<Result<void, AcpStopSessionError>>>();
  /** Starts whose owner stopped them mid-flight: their failure names the step that was abandoned. */
  private readonly abandonedStarts = new Set<string>();
  /**
   * 正在起的会话走到了哪一步(#6183)。启动不设墙钟 ⇒ 这一格让等待看得见(摘要的 `startProgress`),
   * 也是取消 / 失败时「卡在哪一步、等了多久」那句话的唯一来源。
   */
  private readonly startProgress = new Map<string, AcpStartProgress>();

  constructor(
    private readonly deps: AcpRuntimeDeps & { logger: Logger },
    private readonly connections: AcpConnectionSource,
    private readonly terminals: AgentTerminalManager,
    private readonly terminalLiveRegistry: TerminalLiveRegistry,
    private readonly ports: { fs: FsPort; terminals: TerminalPort }
  ) {}

  start(input: AcpStartInput): Promise<Result<{ providerSessionId: string }, AcpStartSessionError>> {
    const stopping = this.stoppingSessions.get(input.sessionId);
    if (stopping) return stopping.then(() => this.start(input));
    const starting = this.startingSessions.get(input.sessionId);
    if (starting) return starting;

    const existing = this.cells.get(input.sessionId);
    if (existing?.closing) return this.stop(input.sessionId).then(result => result.success
      ? this.start(input)
      : acpErr.initializeFailed(toSerializedError(result.error)));
    if (existing && existing.phase !== 'lost') {
      return Promise.resolve(ok({ providerSessionId: existing.cell.acpSessionId }));
    }
    // A reconnect is a caller's start: the renderer's reconnect button, a fresh bootstrap, or the
    // host waking the session for a message delivered to it (a lost session is not live there).
    // Reuse the original start input so provider-native recovery keeps its session id and fork
    // declaration; ordinary prompts never enter this branch.
    const lostRecord = existing?.phase === 'lost' ? existing : undefined;
    const startInput = lostRecord
      ? {
          // The host rebuilds runtime-owned capability and platform credentials for every start.
          // Keep those fresh fields while pinning the provider-native recovery declaration to
          // the session that was actually lost.
          ...input,
          providerId: lostRecord.input.providerId,
          workspaceId: lostRecord.input.workspaceId,
          cwd: lostRecord.input.cwd,
          providerSessionId: lostRecord.input.providerSessionId,
          sourceSessionId: lostRecord.input.sourceSessionId,
          forkFromProviderSessionId: lostRecord.input.forkFromProviderSessionId,
          forkKeepsAgent: lostRecord.input.forkKeepsAgent,
          initialQueue: lostRecord.cell.sessionState.queuedPrompts.length > 0
            ? [...lostRecord.cell.sessionState.queuedPrompts]
            : undefined,
        }
      : input;

    if (lostRecord) {
      // The old cell owns the transcript and loss cause, but its live instance cannot coexist
      // with the new record for the same conversation. Keep the cell for failure restoration;
      // restoreLostRecord recreates the live instance if provider recovery fails.
      lostRecord.live.dispose();
      this.cells.delete(startInput.sessionId);
      this.reconnectingSessions.set(startInput.sessionId, lostRecord.loss ?? null);
    }
    const invalidation = lostRecord
      ? this.invalidatingProcesses.get(lostRecord.processKey)
      : undefined;
    const operation = (invalidation
      ? invalidation.then(() => this.startUncoordinated(startInput))
      : this.startUncoordinated(startInput)
    ).then((result) => this.settleStartResult(startInput, lostRecord, result), (error: unknown) => {
      if (lostRecord) this.restoreLostRecord(lostRecord);
      else this.settleFailedStart(startInput, acpErr.initializeFailed(toSerializedError(error)).error);
      throw error;
    }).finally(() => {
      this.reconnectingSessions.delete(startInput.sessionId);
      this.abandonedStarts.delete(startInput.sessionId);
      this.startProgress.delete(startInput.sessionId);
    });
    this.startingSessions.set(startInput.sessionId, operation);
    const clear = (): void => {
      if (this.startingSessions.get(startInput.sessionId) === operation) {
        this.startingSessions.delete(startInput.sessionId);
      }
    };
    void operation.then(clear, clear);
    return operation;
  }

  private settleStartResult(
    input: AcpStartInput,
    lostRecord: Extract<SessionRecord, { phase: 'lost' }> | undefined,
    result: Result<{ providerSessionId: string }, AcpStartSessionError>,
  ): Result<{ providerSessionId: string }, AcpStartSessionError> {
    if (result.success) {
      if (lostRecord) this.disposeLostRecord(lostRecord);
    } else if (lostRecord) {
      // A failed reconnect must remain an actionable lost state, with its original cause and
      // transcript still available for the next explicit attempt.
      this.restoreLostRecord(lostRecord);
    } else {
      // 等这次启动的人拿到的,与摘要里写的是同一句「卡在哪一步、等了多久」。
      const message = this.settleFailedStart(input, result.error);
      if (message !== null) return { ...result, error: { ...result.error, message } };
    }
    return result;
  }

  /**
   * 一次启动的**唯一**收口(#6183)。启动期间 `starting` 摘要归这次启动所有,
   * `startUncoordinated` 的各个失败出口都不碰它 —— 由这里一次性换成终态:
   *
   * - 引擎那侧没有这条会话(`provider_session_missing`)⇒ 删掉摘要,那条路有它自己的界面(照首轮重开);
   * - 属主放弃的启动(停止 / 删除)⇒ 与停掉一条已经起来的会话同一个收场:清掉排着的队、删掉摘要(回到没在跑),
   *   ❌ 记成 `lost`。那是有意停下,不是起不来 —— 记成 lost,侧栏会亮红点、会话编排会当它坏了
   *   (behavior session-page「打开速度」:会话建立途中能停,停下与平时停掉一轮一样)。等这次启动的人照样
   *   拿到「在哪一步被取消、等了多久」那一句;
   * - 其它一切 ⇒ `lost` + `start-failed`,带着原样的结构化错误,message 写明
   *   **卡在哪一步、等了多久**。状态投影把 `lost` 读成 error,于是聊天页、会话页、会话编排读到的是
   *   同一句「起不来」。
   *
   * ⚠️ 为什么不能「先删、再写 lost」:两次写是两条推送,状态桥会先对「消失」发 reset
   * (异步落库成 idle),再对 lost 发 error(也异步落库)—— 谁后落地谁赢,会话行与 presence 会分叉。
   */
  private settleFailedStart(input: AcpStartInput, error: AcpStartSessionError): string | null {
    // 引擎那侧没有这条会话(有它自己的界面:照首轮重开);`invalid_state` = 这条会话在启动途中已经被拆掉
    // (并发的 stop / 删除)。两者都不是「起不来」,❌ 给一条已拆掉的会话写回 lost。
    if (error.type === 'provider_session_missing' || error.type === 'invalid_state') {
      this.deleteSessionSummary(input.sessionId);
      return null;
    }
    const abandoned = this.abandonedStarts.has(input.sessionId);
    const message = startFailureMessage(
      error,
      this.startProgress.get(input.sessionId) ?? null,
      abandoned,
      Date.now(),
    );
    if (abandoned) {
      this.deps.logger.info('SessionManager: ACP session start stopped by its owner', {
        sessionId: input.sessionId,
        providerId: input.providerId,
        message,
      });
      this.deps.promptQueueStore?.clear(input.sessionId);
      this.deleteSessionSummary(input.sessionId);
      return message;
    }
    this.deps.logger.error('SessionManager: ACP session could not start', {
      sessionId: input.sessionId,
      providerId: input.providerId,
      message,
      error,
    });
    this.upsertSessionSummary(input, null, {
      lifecycle: 'lost',
      isGenerating: false,
      backgroundAgentCount: 0,
      backgroundCommandCount: 0,
      queuedPromptCount: input.initialQueue?.length ?? 0,
      failure: { kind: 'start-failed', message, error },
    });
    return message;
  }

  /** 启动走到下一步:记下来并重发 `starting` 摘要,让等待看得见。 */
  private markStartStage(input: AcpStartInput, stage: AcpStartStage, executable: string | null): void {
    const now = Date.now();
    const previous = this.startProgress.get(input.sessionId);
    this.startProgress.set(input.sessionId, {
      stage,
      since: now,
      startedAt: previous?.startedAt ?? now,
      executable: executable ?? previous?.executable ?? null,
    });
    const record = this.cells.get(input.sessionId);
    if (record) this.syncRecord(record);
  }

  private async startUncoordinated(
    input: AcpStartInput
  ): Promise<Result<{ providerSessionId: string }, AcpStartSessionError>> {
    const restored = this.restoreStartupQueue(input);
    if (!restored.success) return restored;
    input = restored.data;

    const binding = this.deps.agentHost.resolveAcp(input.providerId);
    if (!binding) {
      return acpErr.providerUnsupported(input.providerId);
    }

    const canStartFreshWhenMissing = !input.forkFromProviderSessionId && input.freshIfProviderSessionMissing === true;
    const { behavior } = binding;
    const program = this.resolveStartupProgram(input, behavior, canStartFreshWhenMissing);
    if (!program.success) return program;
    const { sessionProgram, contextResetReason } = program.data;

    this.upsertSessionSummary(input, null, {
      lifecycle: 'starting',
      isGenerating: false,
      pendingPermissionCount: 0,
      backgroundAgentCount: 0,
      backgroundCommandCount: 0,
      queuedPromptCount: input.initialQueue?.length ?? 0,
    });

    const fork = this.readStartupFork(input, behavior);
    const processKey = makeAcpConnectionKey(
      input.providerId,
      input.workspaceId,
      input.sessionId,
    );
    const record: SessionRecord = this.createRecord(input, contextResetReason === null ? input.providerSessionId ?? '' : '');
    record.sessionProgram = sessionProgram;
    const queue = this.admitStartupQueue(record);
    if (!queue.success) return queue;

    this.syncRecord(record);
    this.discoverSupplementalCommands(record, behavior);
    await this.attachProviderRules(record, behavior);
    if (behavior.prepareSession) {
      await this.prepareProviderSession(input, behavior, sessionProgram);
    }
    // A stop while preparation had not opened the connection has no process to invalidate yet.
    if (this.abandonedStarts.has(input.sessionId)) {
      this.removeRecord(input.sessionId, false, false, true);
      return acpErr.invalidState('Session stopped during startup');
    }
    this.deps.logger.warn('SessionManager: starting provider process', { sessionId: input.sessionId, providerId: input.providerId, reason: this.reconnectingSessions.get(input.sessionId)?.kind ?? (input.providerSessionId ? 'resume-unspecified' : 'startup'), hostPid: process.pid, model: input.platformModel ?? null });
    const acquire = await this.acquireStartupConnection(processKey, record, behavior, sessionProgram);
    if (!acquire.success) {
      // The adapter may fail before `session/new` (spawn or ACP initialize). Keep the
      // structured provider error at the session boundary so the host log can explain the
      // renderer's generic HANDLER_ERROR.
      this.deps.logger.error('SessionManager: ACP connection acquire failed', {
        sessionId: input.sessionId,
        providerId: input.providerId,
        error: acquire.error,
      });
      this.removeRecord(input.sessionId, false, false, true);
      return acquire;
    }
    return this.openStartupConnection(
      record, acquire.data, queue.data, { ...program.data, canStartFreshWhenMissing }, fork,
    );
  }

  private readStartupFork(input: AcpStartInput, behavior: IAcpBehavior) {
    // Every conversation owns its adapter process. Runtime-only forks still use provider metadata
    // (Claude's `resume + forkSession`) to derive a child from the parent's durable transcript,
    // but they never reuse the parent's live connection.
    const isPersistentFork = Boolean(input.forkFromProviderSessionId) && !input.sourceSessionId;
    const forkMeta =
      input.forkFromProviderSessionId && !isPersistentFork
        ? behavior.forkViaNewSessionMeta?.(input.forkFromProviderSessionId)
        : undefined;
    const sourceReady = this.findReadyForkSource(input);
    return { behavior, isPersistentFork, forkMeta, sourceReady };
  }

  private async openStartupConnection(
    record: SessionRecord,
    acquired: Lease<PooledAcpProcess>,
    initialQueueAdmitted: boolean,
    program: StartupProgram & { canStartFreshWhenMissing: boolean },
    fork: ReturnType<SessionManager['readStartupFork']>,
  ): Promise<Result<{ providerSessionId: string }, AcpStartSessionError>> {
    const { behavior, sourceReady, isPersistentFork, forkMeta } = fork;
    const { input } = record;
    this.markStartStage(input, 'opening-session', null);

    const connection = acquired.value;
    Object.assign(record, { processKey: connection.key, connectionLease: acquired });
    record.cell.setAgent(connection.agent);
    record.cell.setAcceptsImagePrompts(connection.supportsImagePrompt);
    record.cell.setSupportsSteering(connection.supportsSteering);
    record.cell.setAgentVersion(connection.agentVersion);
    record.cell.setCanReattach(connection.supportsLoadSession || connection.supportsResumeSession);
    this.deps.onForkHandshake?.(input.providerId, connection.supportsForkSession);

    try {
      // Provider-specific runtime forks may need a control plane outside ACP. The provider owns
      // that transport and returns only the session id the fresh adapter should load.
      const sourceConnection = sourceReady
        ? {
            supportsForkSession: sourceReady.connectionLease.value.supportsForkSession,
            agent: sourceReady.connectionLease.value.agent,
          }
        : undefined;
      const resolveForkSource = behavior.resolveForkSource;
      // Bound before any native new/load/fork request leaves (see `IAcpBehavior.observeSessionMetadata`).
      const observeMetadata = await this.beginSessionMetadata(record, behavior);
      const opening: StartupOpening = {
        input, record, acquired, observeMetadata, startupNotices: [],
        initialQueueAdmitted, neverRanMissing: undefined,
      };
      return await this.openProviderSession(
        opening, program,
        { behavior, resolveForkSource, sourceConnection, isPersistentFork, forkMeta },
      );
    } catch (e) {
      if (record) this.removeRecord(record.input.sessionId, false, false, true);
      await acquired.release();
      if (isAuthRequiredError(e)) {
        return acpErr.authRequired(toSerializedError(e));
      }
      return acpErr.initializeFailed(toSerializedError(e));
    }
  }

  private findReadyForkSource(input: AcpStartInput) {
    const source = input.sourceSessionId ? this.cells.get(input.sourceSessionId) : undefined;
    if (source?.phase === 'ready'
      && source.input.providerId === input.providerId
      && source.cell.acpSessionId === input.forkFromProviderSessionId) {
      return source;
    }
    return undefined;
  }

  private restoreStartupQueue(input: AcpStartInput): Result<AcpStartInput, AcpStartSessionError> {
    try {
      const persistedQueue = this.deps.promptQueueStore?.load(input.sessionId) ?? [];
      if (persistedQueue.length > 0) {
        // The snapshot is the machine's queue across worker lifetimes. It wins over the
        // create-row compatibility payload because it reflects prompts already admitted.
        input = { ...input, initialQueue: [...persistedQueue] };
      }
    } catch (error) {
      this.deps.logger.error('SessionManager: failed to restore prompt queue snapshot', {
        sessionId: input.sessionId,
        error,
      });
      return acpErr.initializeFailed(toSerializedError(error));
    }
    return ok(input);
  }

  private resolveStartupProgram(
    input: AcpStartInput, behavior: IAcpBehavior, canStartFreshWhenMissing: boolean,
  ): Result<StartupProgram, AcpStartSessionError> {
    let providerSessionId = input.forkFromProviderSessionId ?? input.providerSessionId;
    let sessionProgram: string | null = null;
    let contextResetReason: string | null = null;
    try {
      if (providerSessionId) sessionProgram = behavior.sessionProgram?.({ env: providerEnv(input), providerSessionId }) ?? null;
    } catch (error) {
      const cause = toSerializedError(error);
      if (!providerSessionId || !isProviderSessionMissingError(error, { resumingProviderSessionId: providerSessionId })) {
        return acpErr.initializeFailed(cause);
      }
      if (!canStartFreshWhenMissing) return acpErr.providerSessionMissing(cause);

      // No native store exists yet. The host expressly allowed this agent's first session.
      this.deps.logger.warn('SessionManager: provider session missing before launch; starting a new session', {
        sessionId: input.sessionId, cause,
      });
      providerSessionId = null;
      contextResetReason = 'The saved provider conversation could not be found.';
    }
    return ok({ providerSessionId, sessionProgram, contextResetReason });
  }

  private admitStartupQueue(record: SessionRecord): Result<boolean, InvalidStateError> {
    const { input } = record;
    if (input.initialQueue?.length) {
      const queueResult = this.queueInitialPrompts(record);
      if (!queueResult.success) {
        this.removeRecord(input.sessionId, false, false, true);
        return queueResult;
      }
      return ok(true);
    }
    return ok(false);
  }

  private prepareProviderSession(input: AcpStartInput, behavior: IAcpBehavior, sessionProgram: string | null) {
    return behavior
      .prepareSession?.({ cwd: input.cwd, env: providerEnv(input), homeDir: os.homedir(), sessionProgram })
      .catch((error: unknown) => {
        this.deps.logger.warn('SessionManager: provider session preparation failed', {
          sessionId: input.sessionId,
          providerId: input.providerId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private acquireStartupConnection(
    processKey: string, record: SessionRecord, behavior: IAcpBehavior, sessionProgram: string | null,
  ) {
    const { input } = record;
    return acquireAsResult(
      this.connections,
      processKey,
      {
        providerId: input.providerId,
        workspaceId: input.workspaceId,
        cwd: input.cwd,
        behavior,
        runContext: input.runContext,
        sessionProgram,
        platform: input.platform,
        capabilitySpawnEnv: input.capabilitySpawnEnv,
        capabilitySpawnArgs: input.capabilitySpawnArgs,
        buildClient: (_agent, context) => buildAgentClient(context, this, this.ports),
        onStderrLine: (line: string) => {
          noteCodexPreparation(input.providerId, line, this.startProgress, input.sessionId, () => this.syncRecord(record));
          const failure = behavior.turnFailure?.fromStderrLine?.(line);
          if (failure) record.cell.noteProviderStderrFailure(failure);
        },
        onStage: (stage, executable) => this.markStartStage(input, stage, executable),
      },
      isAcpConnectionError
    );
  }

  private async openProviderSession(
    opening: StartupOpening,
    program: StartupProgram & { canStartFreshWhenMissing: boolean },
    fork: StartupFork,
  ): Promise<Result<{ providerSessionId: string }, AcpStartSessionError>> {
    const { input, record, acquired } = opening;
    const connection = acquired.value;
    const { providerSessionId, sessionProgram, canStartFreshWhenMissing } = program;
    let { contextResetReason } = program;
    const { isPersistentFork, forkMeta } = fork;
    let loadProviderSessionId = providerSessionId ?? undefined;
    let resolvedFork = false;
    if (input.forkFromProviderSessionId) {
      const target = await this.resolveForkLoadTarget(opening, sessionProgram, fork);
      if (!target.success) return target;
      ({ loadProviderSessionId, resolvedFork } = target.data);
    }
    const reattach = loadProviderSessionId ? startupReattach(connection) : null;

    if (input.forkFromProviderSessionId && !forkMeta && !resolvedFork && !isPersistentFork) {
      return this.openEphemeralFork(opening, input.forkFromProviderSessionId);
    }
    if (loadProviderSessionId && reattach) {
      const result = await this.openReattachedSession(
        opening, loadProviderSessionId, reattach, resolvedFork, canStartFreshWhenMissing,
      );
      if (result) return result;
    }

    const { neverRanMissing } = opening;
    if (neverRanMissing !== undefined) {
      contextResetReason = neverRanMissing instanceof Error ? neverRanMissing.message : String(neverRanMissing);
    }
    if (record.phase === 'starting') {
      return this.openFreshSession(opening, forkMeta, loadProviderSessionId, contextResetReason);
    }

    return this.finishOpeningSession(opening);
  }

  private async resolveForkLoadTarget(
    opening: StartupOpening, sessionProgram: string | null, fork: StartupFork,
  ): Promise<Result<{ resolvedFork: boolean; loadProviderSessionId: string | undefined }, AcpStartSessionError>> {
    const { input, acquired } = opening;
    const connection = acquired.value;
    const resolvedFork = await this.resolveStartupFork(input, sessionProgram, fork);
    const { isPersistentFork, forkMeta } = fork;
    this.logStartupForkStrategy(input, resolvedFork, isPersistentFork, forkMeta);

    // 持久分叉先把 id 拿到手,随后**原样走 `session/load` 那一支** —— 重开走的也是它,
    // 两条路合一:分叉继承来的历史会照常回放进界面,和 pty 分叉的观感一致。
    //
    // 运行时分叉也携带来源的 provider session id,但它不是一个要 load 的目标:它是
    // `session/new` 的 resume/fork 输入。若先按这个字段走 `session/load`,side chat
    // 会重新绑定到 parent,而下面的 fork metadata 分支永远不可达。分叉身份优先于
    // 这个可选的持久化 session id;持久分叉仍在上面拿到独立 id 后进入 load。
    let loadProviderSessionId = resolvedFork?.loadProviderSessionId;
    // 收窄成一个局部 const,下面每一处都用它 —— `input.forkFromSessionId` 在类型上仍是可空的,
    // 而"这里一定有值"是 `isPersistentFork` 的定义带来的,不该靠 `!` 去替编译器打包票。
    const persistentForkSource = isPersistentFork && !resolvedFork ? input.forkFromProviderSessionId : undefined;
    if (persistentForkSource) {
      const forked = await this.openPersistentFork(opening, persistentForkSource);
      if (!forked.success) return forked;
      loadProviderSessionId = forked.data;
    }

    if (resolvedFork && (!connection.supportsLoadSession || !connection.agent.loadSession)) {
      await acquired.release();
      return acpErr.newSessionFailed(
        toSerializedError(new Error(`Provider '${input.providerId}' cannot load a resolved fork session`)),
      );
    }

    return ok({ resolvedFork: Boolean(resolvedFork), loadProviderSessionId });
  }

  private async resolveStartupFork(
    input: AcpStartInput, sessionProgram: string | null, fork: StartupFork,
  ): Promise<{ loadProviderSessionId: string } | undefined> {
    const { behavior, resolveForkSource, sourceConnection } = fork;
    let resolvedFork: { loadProviderSessionId: string } | undefined;
    if (input.forkFromProviderSessionId && input.sourceSessionId && resolveForkSource) {
      if (!input.forkSourceSession) {
        throw new Error(
          `Provider '${input.providerId}' runtime fork source facts are unavailable for session `
            + `${input.sourceSessionId}`,
        );
      }
      resolvedFork = await resolveForkSource({
        sourceProviderSessionId: input.forkFromProviderSessionId,
        sourceSession: input.forkSourceSession,
        host: { cwd: input.cwd, workspaceId: input.workspaceId },
        ...(sourceConnection ? { sourceConnection } : {}),
      });
    }

    // 这一家的 `session/fork` 不可用、分叉由宿主在它自己的存档上做(见 `forkSessionInStorage`)。
    // 持久分叉与运行时分叉同走这一条:拿到新 id,下面照常 `session/load`。
    const storageFork = behavior.forkSessionInStorage;
    if (input.forkFromProviderSessionId && !resolvedFork && storageFork) {
      const forked = await storageFork({
        sourceProviderSessionId: input.forkFromProviderSessionId,
        sessionProgram,
        cwd: input.cwd,
        env: providerEnv(input),
        homeDir: os.homedir(),
      });
      resolvedFork = { loadProviderSessionId: forked.providerSessionId };
    }
    return resolvedFork;
  }

  private logStartupForkStrategy(
    input: AcpStartInput, resolvedFork: { loadProviderSessionId: string } | undefined,
    isPersistentFork: boolean, forkMeta: StartupFork['forkMeta'],
  ): void {
    if (input.forkFromProviderSessionId) {
      this.deps.logger.info('session/acp-fork: strategy selected', {
        providerId: input.providerId,
        sessionId: input.sessionId,
        sourceProviderSessionId: input.forkFromProviderSessionId,
        strategy: resolvedFork
          ? 'provider-resolved'
          : isPersistentFork
            ? 'session-fork-persistent'
            : forkMeta
              ? 'new-session-meta'
              : 'session-fork-ephemeral',
      });
    }
  }

  private async openPersistentFork(
    opening: StartupOpening, persistentForkSource: string,
  ): Promise<Result<string | undefined, AcpStartSessionError>> {
    const { acquired } = opening;
    const connection = acquired.value;
    const { input } = opening;
    let loadProviderSessionId: string | undefined;
    if (!connection.supportsForkSession || !connection.agent.unstable_forkSession) {
      await acquired.release();
      return acpErr.newSessionFailed(
        toSerializedError(
          new Error(`Provider '${input.providerId}' does not support ACP session/fork`)
        )
      );
    }
    let neverRan = false;
    try {
      const forked = await connection.agent.unstable_forkSession(
        buildForkSessionRequest(this.deps, input, persistentForkSource, false, connection)
      );
      loadProviderSessionId = forked.sessionId;
      this.deps.logger.info('session/acp-fork: session forked', {
        sessionId: input.sessionId,
        sourceProviderSessionId: persistentForkSource,
        forkedProviderSessionId: forked.sessionId,
        keepsAgent: input.forkKeepsAgent === true,
        connectionKey: connection.key,
      });
    } catch (e) {
      if (isAuthRequiredError(e)) throw e;
      const missing = isProviderSessionMissingError(e, { resumingProviderSessionId: persistentForkSource });
      // A route-switch fork of a session that never ran (#7223): the engine has nothing to fork, exactly as a
      // resume of it has nothing to load, so it takes the same first start below. Any other fork stays loud.
      neverRan = missing && input.forkKeepsAgent === true && input.freshIfProviderSessionMissing === true;
      if (!neverRan) {
        await acquired.release();
        if (missing) return acpErr.providerSessionMissing(toProviderSerializedError(e));
        return acpErr.newSessionFailed(toProviderSerializedError(e));
      }
      this.deps.logger.warn(
        'SessionManager: provider session missing and the session never ran; starting a new session',
        { sessionId: input.sessionId, cause: toSerializedError(e) }
      );
      opening.neverRanMissing = e;
    }
    if (!loadProviderSessionId && !neverRan) {
      await acquired.release();
      return acpErr.newSessionFailed(
        toSerializedError(new Error('ACP session/fork returned no session id'))
      );
    }
    return ok(loadProviderSessionId);
  }

  private async openEphemeralFork(opening: StartupOpening, sourceProviderSessionId: string): Promise<StartupResult> {
    const { input, record, acquired, observeMetadata, startupNotices } = opening;
    const connection = acquired.value;
    if (!connection.supportsForkSession || !connection.agent.unstable_forkSession) {
      await acquired.release();
      return acpErr.newSessionFailed(
        toSerializedError(new Error(`Provider '${input.providerId}' does not support ACP session/fork`))
      );
    }
    let response: Awaited<ReturnType<NonNullable<typeof connection.agent.unstable_forkSession>>>;
    const request = buildForkSessionRequest(this.deps, input, sourceProviderSessionId, true, connection);
    try {
      response = await connection.agent.unstable_forkSession(request);
    } catch (e) {
      if (isAuthRequiredError(e)) throw e;
      await acquired.release();
      if (isProviderSessionMissingError(e, { resumingProviderSessionId: sourceProviderSessionId })) {
        return acpErr.providerSessionMissing(toProviderSerializedError(e));
      }
      return acpErr.newSessionFailed(toProviderSerializedError(e));
    }
    // 分叉产出的**那个 id** 必须留痕:`SessionCell: prompt failed` 只记 `acpSessionId`
    // (真正发出去的那个),两者对不上时**没有任何地方看得出来**。
    // ⚠️ 2026-09-07 实撞的形状:claude 的分叉 prompt 拿到 `Session not found` ——
    //    「适配器给了个没登记的 id」与「我们发的时候用错了 id」在读数上**完全同形**,
    //    而责任一个在上游、一个在咕咕。分不开就没法决定该改哪一边。
    this.deps.logger.info('session/acp-fork: session forked', {
      sessionId: input.sessionId,
      sourceProviderSessionId,
      forkedProviderSessionId: response.sessionId,
      connectionKey: connection.key,
    });
    record.cell.setAcpSessionId(response.sessionId);
    // 路由必须在**拿到 sessionId 的那一刻**就登记 —— 见下面 newSession 分支的说明。
    this.providerRoutes.registerRoute(connection.key, response.sessionId, input.sessionId);
    await observeMetadata(response);
    if (response.availableCommands) record.providerCommands = response.availableCommands;
    record.cell.applySessionMeta({
      modes: response.modes,
      configOptions: response.configOptions,
      availableCommands: response.availableCommands && mergeCommands(response.availableCommands, record.supplementalCommands),
    });
    const forkSettings = await applyStartupSettings(this.startupSettingsDeps(), record, input, 'existing-provider-session', response.configOptions);
    if (!forkSettings.ok) {
      this.removeRecord(input.sessionId, false, false, forkSettings.step === 'model');
      await acquired.release();
      return forkSettings.result;
    }
    startupNotices.push(...forkSettings.notices);
    record.cell.applySessionReady();
    Object.assign(record, { phase: 'ready' });
    return this.finishOpeningSession(opening);
  }

  private async openReattachedSession(
    opening: StartupOpening,
    loadProviderSessionId: string,
    reattach: NonNullable<ReturnType<typeof startupReattach>>,
    resolvedFork: boolean,
    canStartFreshWhenMissing: boolean,
  ): Promise<StartupResult | null> {
    const { input, record, acquired, observeMetadata, startupNotices } = opening;
    const connection = acquired.value;
    record.cell.setAcpSessionId(loadProviderSessionId);
    this.providerRoutes.addLoading(connection.key, input.sessionId);
    this.providerRoutes.registerRoute(connection.key, loadProviderSessionId, input.sessionId);
    // #5381 重放窗口开:这期间提交的回合是**重放回来的**,不是刚发生的。窗口由这里开合,
    // ❌ 不去问状态机——`endReplay()` 先切 phase 后发变更,那一刻问 phase 会把最后一回合报错。
    record.replaying = true;
    record.cell.beginReplay();
    // #980 不重放(宿主说不要,或这一家只会 resume)⇒ 补投去重的那份「agent 收到过什么」由宿主从记录里读好
    // 带进来,没带 = 读不出来;回合序号从宿主给的库尾接着数。
    if (input.replayHistory === false || !reattach.replays) {
      record.cell.useRecordedDeliveries(input.recordedDeliveryIds ?? null);
      record.cell.continueTurnIndexAt(input.turnIndexBase ?? 0);
    }

    try {
      const loadingCell = record.cell;
      const response = await reattach.open(
        buildLoadSessionRequest(this.deps, input, loadProviderSessionId, connection)
      ).catch((error: unknown): Awaited<ReturnType<typeof reattach.open>> => {
        const reason = historyUnknownReason(error, loadProviderSessionId);
        if (reason === null) throw error;
        loadingCell.markReplayHistoryUnknown();
        startupNotices.push({
          code: 'provider-notice',
          detail: `History unknown: ${reason}. Recovered deliveries may already have been received.`,
        });
        return {};
      });
      await observeMetadata(response);
      if (response.availableCommands) record.providerCommands = response.availableCommands;
      record.cell.applySessionLoaded({
        modes: response.modes,
        configOptions: response.configOptions,
        availableCommands: response.availableCommands && mergeCommands(response.availableCommands, record.supplementalCommands),
      });
      const settings = await applyStartupSettings(this.startupSettingsDeps(), record, input, 'existing-provider-session', response.configOptions);
      if (!settings.ok) {
        // 模型那一步只剩 invalid_state 走这里 —— 那是「这条会话已经不在了」这个生命周期事实,
        // 不是配置问题。❌ 不回落到 session/new 重开一条。
        this.removeRecord(input.sessionId, false, false, settings.step === 'model');
        await acquired.release();
        return settings.result;
      }
      startupNotices.push(...settings.notices);
      if (!opening.initialQueueAdmitted) {
        const queueResult = this.queueInitialPrompts(record);
        if (!queueResult.success) {
          this.removeRecord(input.sessionId, false, false, true);
          await acquired.release();
          return queueResult;
        }
        opening.initialQueueAdmitted = true;
      }
      record.cell.endReplay(
        Date.now(),
        this.reconnectingSessions.has(input.sessionId)
          ? classifyTurnFailure({
              at: 'connection-lost',
              failure: this.reconnectingSessions.get(input.sessionId) ?? null,
            }).outcome
          : undefined,
      );
      Object.assign(record, { phase: 'ready' });
    } catch (error) {
      return await this.recoverReattachment(opening, loadProviderSessionId, resolvedFork, canStartFreshWhenMissing, error);
    } finally {
      this.providerRoutes.removeLoading(connection.key, input.sessionId);
      // 重放窗口关。放在 finally:失败路径上也必须关,否则这条 record 之后所有真实回合
      // 都会被标成 replay,主进程按「库里有行就丢弃」的策略把它们全扔掉 —— 历史从此不再增长。
      // catch 里几条出口会先把 record 置空(那条 record 已经被移除),此处照顾到即可。
      if (record) record.replaying = false;
    }
    return this.finishOpeningSession(opening);
  }

  private async recoverReattachment(
    opening: StartupOpening, loadProviderSessionId: string, resolvedFork: boolean, canStartFreshWhenMissing: boolean, e: unknown,
  ): Promise<StartupOpenFailure | null> {
    const { input, record, acquired } = opening;
    if (isAuthRequiredError(e)) throw e;
    const missing = isProviderSessionMissingError(e, { resumingProviderSessionId: loadProviderSessionId });
    // #7223 建来常驻、一句没聊过的 agent(宿主说的,见 `freshIfProviderSessionMissing`):引擎没有这条 =
    // 它缺的只是一次还没发生的启动 ⇒ 照下面的降级退回 `session/new`,同一张票、同一条 record,
    // 启动途中排进来的话都还在。聊过的(没带这一格)照旧如实报 missing。
    const neverRan = missing && canStartFreshWhenMissing;
    if (missing && !neverRan) {
      this.removeRecord(input.sessionId, false, false, true);
      await acquired.release();
      return acpErr.providerSessionMissing(toSerializedError(e));
    }
    if (resolvedFork) {
      this.removeRecord(input.sessionId, false, false, true);
      await acquired.release();
      return acpErr.newSessionFailed(toProviderSerializedError(e));
    }
    // A failed resume is not permission to replace an existing provider history.
    // Only the host's explicit never-ran declaration may create its first session.
    if (!neverRan) throw e;
    this.deps.logger.warn(
      'SessionManager: provider session missing and the session never ran; starting a new session',
      { sessionId: input.sessionId, cause: toSerializedError(e) }
    );
    opening.neverRanMissing = e;
    record.cell.abandonReplay(Date.now());
    return null;
  }

  private async openFreshSession(
    opening: StartupOpening,
    forkMeta: StartupFork['forkMeta'],
    loadProviderSessionId: string | null | undefined,
    contextResetReason: string | null,
  ): Promise<StartupResult> {
    const { input, record, acquired, observeMetadata, startupNotices, initialQueueAdmitted } = opening;
    const connection = acquired.value;
    // Own the startup queue in the runtime from the moment the adapter connection exists.
    // The provider session id is not known yet, but queued prompts do not need an ACP address
    // until SessionReady drains them. This removes the renderer-side handoff window.
    let response: Awaited<ReturnType<typeof connection.agent.newSession>>;
    const request = this.buildFreshSessionRequest(input, connection, forkMeta);
    try {
      response = await connection.agent.newSession(request);
    } catch (e) {
      if (isAuthRequiredError(e)) throw e;
      // Keep the provider's original failure beside the generic wire error. The renderer
      // only receives HANDLER_ERROR, so without this record a Claude/Codex startup failure
      // cannot be distinguished from a host transport failure.
      this.deps.logger.error('SessionManager: newSession failed', {
        sessionId: input.sessionId,
        providerId: input.providerId,
        cause: toProviderSerializedError(e),
      });
      this.removeRecord(input.sessionId, false, false, true);
      await acquired.release();
      return acpErr.newSessionFailed(toSerializedError(e));
    }
    if (forkMeta && input.forkFromProviderSessionId && response.sessionId === input.forkFromProviderSessionId) {
      this.removeRecord(input.sessionId, false, false, true);
      await acquired.release();
      return acpErr.newSessionFailed(
        toSerializedError(
          new Error(
            'adapter returned the source session id for a runtime fork — fork-session shim did not '
              + 'take effect; refusing to register a fork that would overwrite the live parent'
          )
        )
      );
    }
    record.cell.setAcpSessionId(response.sessionId);
    // #5143 —— **拿到 sessionId 的那一刻就登记路由**,不能等模型/档位/初始队列都摆完。
    //
    // agent 完全可以在 `newSession` 一返回就推通知(`claude-agent-acp` 就是这么干的:
    // 响应之后 `setTimeout(0)` 发 `available_commands_update`)。而这条路从前只在函数
    // 末尾登记一次,中间还隔着 `applyInitialModel` 的一次真 RPC 往返 —— 那段时间里
    // `onSessionUpdate` 解不出 conversationId,通知被丢掉,产品面就是「**新建的会话
    // `/` 面板是空的,重开的却是满的**」(`session/load` 一直是调用前就登记的)。
    //
    // ⚠️ 这不是给 claude 打补丁:**中间每一次 await 都是一扇窗**,今天漏的是命令表,
    //    换个推得快的 agent 就是别的东西。codex 那条腿之所以没露馅,只是因为它先
    //    `await` 了一次 `skills/list` 往返、恰好错开了窗口 —— 那是运气,不是设计。
    this.providerRoutes.registerRoute(connection.key, response.sessionId, input.sessionId);
    this.deps.logger.info('session/acp-fork: runtime child registered', {
      providerId: input.providerId,
      sessionId: input.sessionId,
      sourceSessionId: input.sourceSessionId,
      sourceProviderSessionId: input.forkFromProviderSessionId,
      childProviderSessionId: response.sessionId,
      connectionKey: connection.key,
    });
    record.cell.recordRaw({
      kind: 'session_new',
      sessionId: response.sessionId,
      request: {
        cwd: request.cwd,
        mcpServerNames: request.mcpServers.map((server) => server.name),
      },
      response: {
        sessionId: response.sessionId,
        modes: response.modes,
        configOptions: response.configOptions,
        availableCommands: response.availableCommands,
      },
    });
    await observeMetadata(response);
    if (response.availableCommands) record.providerCommands = response.availableCommands;
    record.cell.applySessionMeta({
      modes: response.modes,
      configOptions: response.configOptions,
      availableCommands: response.availableCommands && mergeCommands(response.availableCommands, record.supplementalCommands),
    });
    const settings = await applyStartupSettings(this.startupSettingsDeps(), record, input, 'new-session', response.configOptions);
    if (!settings.ok) {
      this.removeRecord(input.sessionId, false, false, settings.step === 'model');
      await acquired.release();
      return settings.result;
    }
    startupNotices.push(...settings.notices);
    const openingModel = record.cell.config.modelOptions?.selected;
    if (openingModel && this.deps.agentHost.resolveAcp(input.providerId)?.behavior.modelsLeakingToolCallMarkers?.includes(openingModel)) {
      startupNotices.push({
        code: 'model-leaks-tool-markers',
        detail: `${openingModel} may show raw tool-call markers in its replies`,
        effectiveValue: openingModel,
      });
    }
    if (loadProviderSessionId && !initialQueueAdmitted) {
      const queueResult = this.queueInitialPrompts(record);
      if (!queueResult.success) {
        this.removeRecord(input.sessionId, false, false, true);
        await acquired.release();
        return queueResult;
      }
    }
    record.cell.applySessionReady();
    Object.assign(record, { phase: 'ready' });
    // #5381 ④ 引擎接不上旧会话、这条是新开的 ⇒ 在转录开头画一条界。
    // ⚠️ 放在 `applySessionReady()` **之后**:在那之前 cell 还没进可收事件的状态。
    // 也只在**降级**这条路上画 —— 用户主动新建的会话没有「上面的内容」,画了是噪音。
    if (contextResetReason !== null) {
      record.cell.push({ kind: 'context_reset', reason: contextResetReason });
    }
    return this.finishOpeningSession(opening);
  }

  private buildFreshSessionRequest(input: AcpStartInput, connection: PooledAcpProcess, forkMeta: StartupFork['forkMeta']) {
    // 走 `session/new` 分叉的那一家:把它那份 `_meta` 并进来。
    // ⚠️ 底仍然是 `ephemeralForkMeta(...)` —— 分叉**不落库**这件事对两条路都成立,
    //    只在 fork 这条路上把它漏掉,分叉就会在用户的 harness 里留下一条会话。
    const request = forkMeta
      ? {
          ...buildNewSessionRequest(this.deps, input, connection),
          _meta: {
            ...mergeClaudeOptions(ephemeralForkMeta(sessionOpenMeta(input)._meta), forkMeta),
            ...initialConfigMeta(this.deps, input, connection),
          },
        }
      : buildNewSessionRequest(this.deps, input, connection);
    if (forkMeta) {
      const requestMeta = isRecord(request._meta) ? request._meta : undefined;
      const claudeCode = requestMeta && isRecord(requestMeta.claudeCode)
        ? requestMeta.claudeCode
        : undefined;
      const claudeOptions = claudeCode && isRecord(claudeCode.options)
        ? claudeCode.options
        : undefined;
      this.deps.logger.info('session/acp-fork: request metadata', {
        providerId: input.providerId,
        sessionId: input.sessionId,
        resume: typeof claudeOptions?.resume === 'string' ? claudeOptions.resume : null,
        forkSession: claudeOptions?.forkSession === true,
        persistSession: claudeOptions?.persistSession === false,
        connectionKey: connection.key,
      });
    }
    return request;
  }

  private finishOpeningSession(opening: StartupOpening): StartupResult {
    const { input, record, acquired, startupNotices } = opening;
    const connection = acquired.value;
    if (record.phase !== 'ready') {
      throw new Error(`SessionManager: session ${input.sessionId} did not reach ready phase`);
    }
    // 启动期的降级一律在这里落成转录里的一行 —— **一个落点,覆盖上面每一条分支**。
    // ⚠️ 放在 ready 之后:在那之前 cell 还没进可收事件的状态(同 context_reset 那条)。
    for (const notice of [...startupNotices, ...record.announcedNotices.splice(0)]) {
      this.pushSessionNotice(record, notice);
    }
    this.providerRoutes.registerRoute(connection.key, record.cell.acpSessionId, input.sessionId);

    this.syncRecord(record);
    return ok({ providerSessionId: record.cell.acpSessionId });
  }

  async prompt(input: SendPromptInput): Promise<Result<{ queued: boolean }, AcpSendPromptError>> {
    const dispatched = this.promptDetached(input);
    if (!dispatched.success) return dispatched;
    void dispatched.data.completion.catch((error: unknown) => this.deps.logger.error('SessionManager: cycle completion failed', { sessionId: input.sessionId, error }));
    return dispatched.data.admission;
  }

  /** Internal host path: resolve admission without waiting for the provider turn. */
  promptDetached(input: SendPromptInput): Result<{
    admission: Promise<Result<{ queued: boolean; steered?: boolean }, AcpSendPromptError>>;
    completion: Promise<Result<{ queued: boolean }, AcpSendPromptError>>;
  }, AcpSendPromptError> {
    const record = this.cells.get(input.sessionId);
    if (!record) return acpErr.sessionNotFound(input.sessionId);
    if (record.closing) return acpErr.sessionBusy('Session is closing; resume it after teardown');
    if (record.phase === 'lost') {
      return acpErr.invalidState(
        `Session '${input.sessionId}' lost its ACP adapter: ${record.loss.message}; reconnect before sending`
      );
    }
    const detached = record.cell.promptDetached(input.prompt, input.steerIfBusy ? { steerIfBusy: true } : undefined);
    return ok({
      admission: detached.admission,
      completion: detached.completion.then(async result => {
        if (!result.success && 'cause' in result.error && result.error.cause?.code === 'prompt_admission_timeout') {
          // The abandoned native RPC still owns this transport. Retire it on every runtime entry.
          await this.stop(input.sessionId);
        }
        return result;
      }),
    });
  }

  async queuePrompt(input: SendPromptInput): Promise<Result<{ queued: boolean }, AcpQueuePromptError>> {
    let record = this.cells.get(input.sessionId);
    if (record?.closing) return acpErr.invalidState('Session is closing; resume it after teardown');
    if (!record) {
      const starting = this.startingSessions.get(input.sessionId);
      if (starting) {
        const started = await starting;
        if (!started.success) return acpErr.sessionNotFound(input.sessionId);
        record = this.cells.get(input.sessionId);
      }
    }
    if (!record) return acpErr.sessionNotFound(input.sessionId);
    if (record.phase === 'lost') {
      return acpErr.invalidState(
        `Session '${input.sessionId}' lost its ACP adapter: ${record.loss.message}; reconnect before sending`
      );
    }
    // #6762 排队与发送同一个准入:在不在跑由运行时在到达这一刻判 —— 空闲就当场开一轮,❌ 照调用方
    // 读到的「在跑」原样入队(见 `SessionCell.queueBehindTurn`)。只有真进了队列,它的字节才靠队列快照活着。
    const result = await record.cell.queueBehindTurn(input.prompt);
    if (!result.success) return result;
    if (!result.data.queued) return result;
    return record.queuePersistenceFailure() ?? result;
  }

  editQueuedPrompt(
    sessionId: string,
    id: string,
    input: SendPromptInput['prompt'],
    queueEdit?: QueuedPromptEdit | null
  ): Result<void, AcpEditQueuedPromptError> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    const result = record.cell.editQueuedPrompt(id, input, queueEdit);
    if (!result.success) return result;
    return record.queuePersistenceFailure() ?? result;
  }

  removeQueuedPrompt(sessionId: string, id: string): Result<void, AcpDeleteQueuedPromptError> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    const result = record.cell.removeQueuedPrompt(id);
    if (!result.success) return result;
    return record.queuePersistenceFailure() ?? result;
  }

  reorderQueue(
    sessionId: string,
    ids: readonly string[]
  ): Result<void, AcpChangeQueuePromptOrderError> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    const result = record.cell.reorderQueue(ids);
    if (!result.success) return result;
    return record.queuePersistenceFailure() ?? result;
  }

  /** 排队提示插进在飞的那一轮(#6574,见 SessionCell.steerQueuedPrompt)。 */
  async steerQueuedPrompt(
    sessionId: string,
    id: string
  ): Promise<Result<void, AcpSteerQueuedPromptError>> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    if (record.phase === 'lost') {
      return acpErr.invalidState(
        `Session '${sessionId}' lost its ACP adapter: ${record.loss.message}; reconnect before sending`
      );
    }
    const result = await record.cell.steerQueuedPrompt(id);
    if (!result.success) return result;
    return record.queuePersistenceFailure() ?? result;
  }

  async cancel(sessionId: string): Promise<Result<void, AcpCancelTurnError>> {
    const record = this.cells.get(sessionId);
    if (!record) return ok();
    return record.cell.cancel();
  }

  finishHistoryRevert(sessionId: string): void { this.cells.get(sessionId)?.cell.finishHistoryRevert(); }

  async revertSession(sessionId: string, anchor: string, restoreFiles?: boolean) {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    return record.cell.revertSession(anchor, restoreFiles);
  }

  async stopBackgroundTask(
    sessionId: string,
    taskId: string
  ): Promise<Result<void, AcpStopBackgroundTaskError>> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    return record.cell.stopBackgroundTask(taskId);
  }

  setPromptDraft(
    sessionId: string,
    draft: PromptDraftUpdate
  ): Result<void, AcpSetPromptDraftError> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    return record.cell.setPromptDraft(draft);
  }

  async stop(sessionId: string, onlyIfIdle = false, forgetLost = false): Promise<Result<void, AcpStopSessionError>> {
    const pending = this.stoppingSessions.get(sessionId);
    if (pending) return pending;
    let record = this.cells.get(sessionId);
    if (onlyIfIdle && record && this.hasStopReclamationBlock(record)) {
      return acpErr.stopFailed(toSerializedError(new Error('Session is no longer idle; reclamation declined')));
    }
    // A lost record outlives an ordinary stop (a crash teardown stops it too): the next start reconnects through it.
    // `forgetLost` is for an owner who replaced the engine session (it went missing): the next start must not load the
    // lost one again. It only forgets: a starting or live record is not this call's to stop.
    if (forgetLost) {
      if (record?.phase === 'lost') {
        record.live.dispose();
        this.disposeLostRecord(record);
        // Only the summary (the error dot): disposeLostRecord keeps the closed history for reads.
        this.sessionsList.states.list.produce((draft) => {
          delete draft[sessionId];
        });
      } else if (!record) this.deleteSessionSummary(sessionId);
      return ok();
    }
    if (!record) {
      // 一次起不来的启动只留下摘要(`lost` + start-failed),没有 record。停止 / 删除这条会话时它也得走,
      // 否则状态投影会一直说 error,会话编排一直当它 lost —— 连会话删了都还在。
      this.deleteSessionSummary(sessionId);
      return ok();
    }
    if (record.phase === 'starting' || !record.connectionLease) {
      const starting = this.startingSessions.get(sessionId);
      if (starting) {
        // 启动只等事实(适配器回话 / 退出),没有时钟 ⇒ 一个卡住的适配器只能由属主放弃。
        // 停止就是放弃:销毁这条连接的 scope ⇒ 适配器收到 SIGTERM、版本探针被 abort ⇒
        // 启动以「退出」这个事实结束,`settleFailedStart` 写明「在哪一步被取消、等了多久」。
        this.abandonedStarts.add(sessionId);
        await this.connections.invalidate(
          makeAcpConnectionKey(record.input.providerId, record.input.workspaceId, sessionId),
        );
        await starting;
      }
      record = this.cells.get(sessionId);
    }
    if (!record || record.phase !== 'ready') return ok();
    // Withdraw admission synchronously, before session/close can remove the provider-side id.
    record.closing = true;
    this.syncRecord(record);
    const operation = this.stopReadyRecord(sessionId, record);
    this.stoppingSessions.set(sessionId, operation);
    try { return await operation; } finally {
      if (this.stoppingSessions.get(sessionId) === operation) this.stoppingSessions.delete(sessionId);
    }
  }

  private hasStopReclamationBlock(record: SessionRecord): boolean {
    const state = record.cell.sessionState;
    return record.phase !== 'ready'
      || state.lifecycle !== 'ready'
      || state.isGenerating
      || record.cell.hasInFlightPrompt
      || state.pendingPermissions.length > 0
      || state.queuedPrompts.length > 0
      || state.backgroundAgentCount > 0
      || state.backgroundCommandCount > 0;
  }

  private async stopReadyRecord(
    sessionId: string,
    record: SessionRecord & { phase: 'ready' },
  ): Promise<Result<void, AcpStopSessionError>> {
    const alreadyStopping = this.intentionalProcessCloses.has(record.processKey);
    this.intentionalProcessCloses.add(record.processKey);
    // session/close is courteous cleanup, not authority to keep the process alive.
    // Its transport can be silent/broken; SIGTERM and actual exit own final teardown.
    try {
      if (!alreadyStopping) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            record.cell.closeSession(),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error('Provider session/close timed out after 1000ms')), 1_000);
            }),
          ]);
        } catch (error) {
          this.deps.logger.warn('SessionManager: provider close failed; stopping its process', { sessionId, error: String(error) });
        } finally { if (timer) clearTimeout(timer); }
      }
      this.keepQueueAcrossStop(sessionId, record);
      await record.connectionLease.value.stopProcess();
      this.removeRecord(sessionId, false, true);
      await record.connectionLease.release();
      return ok();
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'stop_pending') {
        return acpErr.stopPending();
      }
      return acpErr.stopFailed(toSerializedError(error));
    }
  }

  resolvePermission(
    sessionId: string,
    requestId: string,
    optionId: string
  ): Result<void, AcpResolvePermissionError> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    return record.cell.resolvePermission(requestId, optionId);
  }

  /** What the startup-settings steps read from this manager: the host deps, and which record a session id holds now. */
  private startupSettingsDeps(): StartupSettingsDeps {
    return {
      agentHost: this.deps.agentHost,
      logger: this.deps.logger,
      currentRecord: (sessionId) => this.cells.get(sessionId),
    };
  }

  async setMode(
    sessionId: string,
    modeId: string
  ): Promise<Result<LiveSettingApplyResult, AcpSetModeOptionError>> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    return record.cell.setMode(modeId);
  }

  async setConfigOption(
    sessionId: string,
    dimension: 'model' | 'effort' | 'fast',
    value: string
  ): Promise<Result<LiveSettingApplyResult, AcpSetModelOptionError>> {
    const starting = this.startingSessions.get(sessionId);
    const startingRecord = this.cells.get(sessionId);
    if (starting && startingRecord) {
      const chosen = await chooseStartupSetting(sessionId, startingRecord, starting, dimension, value);
      if (chosen) return chosen;
    }
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    const result = await record.cell.setConfigOption(dimension, value);
    // provider 收下了这次调用却停在别处 ⇒ 用户选的和实际在跑的不是一个东西。
    // ⚠️ 这条路**也**要说话:回读判据放宽之后(见 cell.ts `wasSubstituted`),活体改模型
    //    被顶掉不再是一次响亮失败,而下拉框会被 provider 目录刷回旧值 —— 用户看到选项自己
    //    弹回去、没有任何解释。落点与启动路径同一个,❌ 不在 renderer 里另写一份。
    if (result.success && result.data.status === 'applied' && result.data.substituted) {
      record.cell.push({
        kind: 'session_notice',
        code: 'model-substituted',
        detail: `requested '${result.data.substituted}', provider is running '${result.data.effectiveValue}'`,
        effectiveValue: result.data.effectiveValue,
      });
    }
    return result;
  }

  isRunning(sessionId: string): boolean {
    return this.cells.has(sessionId);
  }

  turnEnvelope(sessionId: string): TurnEnvelope | null {
    return this.cells.get(sessionId)?.cell.turnEnvelope ?? null;
  }

  getChatHistory(sessionId: string): AcpChatHistory {
    const live = this.cells.get(sessionId);
    if (live) return live.cell.history();
    return {
      committed: structuredClone(this.closedSessionHistories.get(sessionId) ?? []),
      active: null,
    };
  }

  exportParsedTranscript(sessionId: string): Result<string, AcpExportTranscriptError> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    return ok(record.cell.exportParsedTranscript());
  }

  exportRawAcpLog(sessionId: string): Result<string, AcpExportRawLogError> {
    const record = this.cells.get(sessionId);
    if (!record) return acpErr.sessionNotFound(sessionId);
    return ok(record.cell.exportRawLog());
  }

  /**
   * 一页已提交的回合(由旧到新),或者 `changedSince` 给了时:那个游标之后新增或改过的全部回合(不分页 —— 它们就是
   * 这段时间里新产生的内容)。只克隆交出去的那几轮,❌ 为了取一页把整份历史克隆一遍。
   * `contentFrom`(只配 `changedSince`):seq 在它之前的改动轮只交身份(`items: []`、不带 terminals)—— 读者按 id 回库里
   * 重读那一行,内容用不上;后台子智能体每走一步都改派它的那一轮,那一轮能有几 MB(#2493),❌ 每步克隆一遍再丢掉。
   */
  getHistory(sessionId: string, before?: number, limit = 50, changedSince?: HistoryCursor, contentFrom?: number): HistoryPage {
    const live = this.cells.get(sessionId);
    const turns: readonly TranscriptTurn[] = live ? live.cell.transcript.history : (this.closedSessionHistories.get(sessionId) ?? []);
    let tracker = this.historyRevs.get(sessionId);
    if (!tracker) this.historyRevs.set(sessionId, (tracker = { epoch: randomUUID(), rev: 0, of: new WeakMap() }));
    for (const turn of turns) if (!tracker.of.has(turn)) tracker.of.set(turn, ++tracker.rev);
    const marks = tracker.of;
    const head = { cursor: { epoch: tracker.epoch, seq: tracker.rev }, count: turns.length, reset: false };
    if (changedSince !== undefined) {
      if (changedSince.epoch !== tracker.epoch || changedSince.seq > tracker.rev) {
        return { turns: [], nextCursor: null, ...head, reset: true };
      }
      const changed = turns.filter((turn) => marks.get(turn)! > changedSince.seq);
      return {
        turns: changed.map((turn) => {
          if (contentFrom === undefined || turn.seq >= contentFrom) return structuredClone(turn);
          const { items: _items, terminals: _terminals, ...identity } = turn;
          return { ...structuredClone(identity), items: [] };
        }),
        nextCursor: null,
        ...head,
      };
    }
    const filtered = before === undefined ? turns : turns.filter((turn) => turn.seq < before);
    const page = [...filtered].sort((a, b) => b.seq - a.seq).slice(0, limit);
    const nextCursor = page.length === limit ? page.at(-1)!.seq : null;
    return { turns: structuredClone(page.reverse()), nextCursor, ...head };
  }

  getSessionState(sessionId: string): SessionState {
    const record = this.cells.get(sessionId);
    if (record) return record.cell.sessionState;
    return closedSessionState();
  }

  /** Read-only stopped queue projection; reading it must never wake the provider. */
  getStoredQueue(sessionId: string): Array<Pick<PromptInput, 'text' | 'origin'>> {
    if (this.cells.has(sessionId)) return [];
    return (this.deps.promptQueueStore?.load(sessionId) ?? []).map(({ text, origin }) => ({ text, origin }));
  }

  getTerminals(sessionId: string): TerminalState[] {
    return this.terminalLiveRegistry.snapshotSession(sessionId);
  }

  getHostTerminals(): TerminalState[] {
    return this.terminals.listAll();
  }

  getLiveModels(sessionId: string): SessionLiveModels | null {
    return this.cells.get(sessionId)?.live ?? null;
  }

  onTerminalsChanged(sessionId: string): void {
    const record = this.cells.get(sessionId);
    if (!record) return;
    // Replayed exits arrive in a burst. Keep every update in the registry, but publish
    // snapshots on the existing display tick instead of rebuilding all terminals per exit.
    // Live exits still flush immediately, including any pending output tail.
    if (record.replaying) this.publishOnTick(record);
    else this.syncTerminals(sessionId);
  }

  syncTerminals(sessionId: string): void {
    const record = this.cells.get(sessionId);
    if (!record) return;
    const terminals = this.getTerminals(sessionId);
    const wireTerminals = this.terminalLiveRegistry.snapshotSession(sessionId, true);
    publishLiveModelState(record.live.states.terminalChunks, wireTerminals, record.lastSynced.terminalChunks);
    record.lastSynced.terminalChunks = wireTerminals;
    const legacyTerminals = this.terminalLiveRegistry.snapshotSession(sessionId, 'legacy');
    publishLiveModelState(record.live.states.terminals, legacyTerminals, record.lastSynced.terminals);
    record.lastSynced.terminals = legacyTerminals;
    this.emitCommittedTurns(record, terminals);
  }

  killAllTerminals(): void {
    this.terminals.killAll();
  }

  onSessionUpdate(
    connection: AcpConnectionContext,
    params: { sessionId: string; trace?: unknown },
    event: NormalizedEvent
  ): void {
    const sessionId = this.providerRoutes.resolveSessionForProviderSession(connection.key, params.sessionId);
    if (!sessionId) {
      // #5143 的第二半:**根因是登记太晚,而它能藏一整天是因为这里太安静。**
      // 一条本该到达的会话通知被丢掉,产品只留一行 warn ⇒ 症状("命令表是空的")与原因
      // 之间隔着一整条链,只能靠人倒推。路由登记提前之后,走到这里就**不再是正常时序**,
      // 而是一条真的对不上号的通知 ⇒ 按 error 记,并说清丢了什么。
      // ❌ 不抛:这是通知回调,抛出去会带走整条连接 —— 响亮不等于把别的东西也弄死。
      this.deps.logger.error('SessionManager: dropped a session update with no known session', {
        providerSessionId: params.sessionId,
        processKey: connection.key,
        eventKind: event.kind,
      });
      return;
    }

    const record = this.cells.get(sessionId);
    if (!record) return;
    // A route key may already belong to a replacement connection. Compare the actual spawned
    // resource, including handles without a PID, so late events cannot enter its replacement.
    if (record.connectionLease && record.connectionLease.value.process !== connection.process) return;
    const fromChildSession = record.childProviderSessionIds.has(params.sessionId);
    if (!fromChildSession && record.cell.acpSessionId !== params.sessionId) {
      record.cell.setAcpSessionId(params.sessionId);
      this.providerRoutes.registerRoute(connection.key, params.sessionId, sessionId);
    }
    if (params.trace !== undefined) {
      record.cell.recordRaw({ kind: 'session_update', sessionId: params.sessionId, update: params.trace });
    }
    const scoped = this.terminalLiveRegistry.route(sessionId, connection.key, params.sessionId, event);
    if (!scoped) return this.publishOnTick(record);
    event = scoped;
    // 子智能体派生了:它自己的会话号从此路由回本会话(#5117)。路由随本会话一起注销
    // (`unregisterRoutes` 按 conversationId 清)。
    if (event.kind === 'subagent' && event.subagentSessionId) {
      record.childProviderSessionIds.add(event.subagentSessionId);
      this.providerRoutes.registerRoute(connection.key, event.subagentSessionId, sessionId);
    }
    let delivered = event;
    if (!fromChildSession && event.kind === 'commands') {
      record.providerCommands = event.commands;
      delivered = { ...event, commands: mergeCommands(event.commands, record.supplementalCommands) };
    }
    record.cell.push(
      fromChildSession
        ? { kind: 'subagent_stream', subagentSessionId: params.sessionId, event }
        : delivered
    );
    // A prompt response that names the person's message (`userMessageId`) comes right before its turn's end: published
    // on the next tick, the turn would be seen only as ended, never with the id that gives the record's copy its name.
    if (!fromChildSession && delivered.kind === 'prompt_result' && delivered.userMessageId) this.syncRecord(record);
    this.publishOnTick(record);
  }

  /**
   * 见 `IAcpBehavior.onTurnEnded`。只在「正常结束、且没有别的回合接上」时跑;钩子要求继续 ⇒
   * 把 reason 当下一条消息发进去。连续继续的次数记在 record 上,一有别的回合进来就归零。
   */
  private runTurnEndHook(record: SessionRecord): void {
    const { input } = record;
    const hook = this.deps.agentHost.resolveAcp(input.providerId)?.behavior.onTurnEnded;
    const state = record.cell.sessionState;
    if (!hook || state.lastStopReason !== 'end_turn' || state.queuedPrompts.length > 0) return;
    const continued = record.stopHookContinuations ?? 0;
    record.stopHookContinuations = 0;
    void hook({
      providerSessionId: record.cell.acpSessionId,
      sessionProgram: record.sessionProgram,
      cwd: input.cwd,
      env: providerEnv(input),
      homeDir: os.homedir(),
      executionNum: continued + 1,
    })
      .then((result) => {
        if (!result?.continueWith || this.cells.get(input.sessionId) !== record) return;
        if (!record.cell.sessionState.canSubmit) return;
        record.stopHookContinuations = continued + 1;
        void this.prompt({ sessionId: input.sessionId, prompt: { text: result.continueWith, origin: 'communication' } });
      })
      .catch((error: unknown) => {
        this.deps.logger.warn('SessionManager: turn-end hook failed', {
          sessionId: input.sessionId,
          providerId: input.providerId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  /**
   * 见 `IAcpBehavior.sessionTitleFromList`。每轮结束读一次 `session/list`:名字是这一家与首轮并行拟的,
   * 第一轮结束时可能还没拟完,下一轮结束再读。认下的名按推来的同一条路(`title` 事件)进会话状态,
   * 之后的优先级(显式命名 > harness 拟的名 > 首轮兜底)由宿主在写标题时判。读失败只记日志。
   */
  private pullListedSessionTitle(record: SessionRecord): void {
    const { input } = record;
    const pick = this.deps.agentHost.resolveAcp(input.providerId)?.behavior.sessionTitleFromList;
    if (!pick || record.phase !== 'ready') return;
    const agent = record.connectionLease.value.agent;
    if (!agent.listSessions) return;
    const providerSessionId = record.cell.acpSessionId;
    void agent
      .listSessions({ cwd: input.cwd })
      .then((page) => {
        const listed = page.sessions.find((session) => session.sessionId === providerSessionId)?.title;
        const title = listed ? pick(listed) : null;
        if (!title || this.cells.get(input.sessionId) !== record) return;
        if (record.cell.transcript.title === title) return;
        record.cell.push({ kind: 'title', title });
      })
      .catch((error: unknown) => {
        this.deps.logger.warn('SessionManager: session/list title read failed', {
          sessionId: input.sessionId,
          providerId: input.providerId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  /**
   * 见 `IAcpBehavior.readRules`。在建连之前读完 ⇒ 一定赶得上第一轮(首轮在 SessionReady 之后才出队)。
   * 读失败只记日志:少了规则不该让会话起不来。
   */
  private async attachProviderRules(
    record: SessionRecord,
    behavior: { readRules?: IAcpBehaviorReadRules }
  ): Promise<void> {
    if (!behavior.readRules) return;
    const { input } = record;
    try {
      const rules = await behavior.readRules({
        cwd: input.cwd,
        env: providerEnv(input),
        homeDir: os.homedir(),
        fs: discoveryFs,
      });
      if (rules?.trim()) record.cell.appendSessionContext(rules);
    } catch (error) {
      this.deps.logger.warn('SessionManager: provider rules could not be read', {
        sessionId: input.sessionId,
        providerId: input.providerId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 见 `IAcpBehavior.discoverCommands`。与建连并行跑,❌ 不挡会话启动;结果到了就合进命令表 ——
   * 这一家的表若已经到了,就用合并后的表再推一次,否则等它到时在 `onSessionUpdate` 里合。
   */
  private discoverSupplementalCommands(
    record: SessionRecord,
    behavior: { discoverCommands?: IAcpBehaviorDiscover }
  ): void {
    const discover = behavior.discoverCommands;
    if (!discover) return;
    const { input } = record;
    void discover({ cwd: input.cwd, env: providerEnv(input), homeDir: os.homedir(), fs: discoveryFs })
      .then((commands) => {
        if (this.cells.get(input.sessionId) !== record || commands.length === 0) return;
        record.supplementalCommands = commands;
        record.cell.push({
          kind: 'commands',
          commands: mergeCommands(record.providerCommands ?? [], commands),
        });
        this.syncRecord(record);
      })
      .catch((error: unknown) => {
        this.deps.logger.warn('SessionManager: supplemental command discovery failed', {
          sessionId: input.sessionId,
          providerId: input.providerId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  onPermissionRequest(
    connection: AcpConnectionContext,
    params: AcpPermissionParams
  ): Promise<RequestPermissionResponse> {
    const sessionId = this.providerRoutes.resolveSessionForProviderSession(connection.key, params.sessionId);
    const record = sessionId ? this.cells.get(sessionId) : undefined;
    if (!record || (record.connectionLease && record.connectionLease.value.process !== connection.process)) {
      return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    }
    const response = record.cell.requestPermission(params);
    this.syncRecord(record);
    return response;
  }

  onCreateTerminal(
    connection: AcpConnectionContext,
    params: CreateTerminalRequest
  ): Promise<CreateTerminalResponse> {
    const sessionId = this.providerRoutes.resolveSessionForProviderSession(connection.key, params.sessionId);
    if (!sessionId) {
      throw new Error(`SessionManager: no session for ACP sessionId ${params.sessionId}`);
    }
    return this.ports.terminals.createTerminal(sessionId, connection.cwd, params, connection.key);
  }

  onProcessClosed(processKey: string, exit: AdapterExit): void {
    const intentional = this.intentionalProcessCloses.has(processKey);
    this.intentionalProcessCloses.delete(processKey);
    const removed: string[] = [];
    for (const record of [...this.cells.values()]) {
      if (record.phase === 'starting' && record.processKey === processKey) record.startupProcessExit = exit;
      if (record.phase !== 'ready' || record.processKey !== processKey) continue;
      const sessionId = record.input.sessionId;
      removed.push(sessionId);
      const active = record.cell.machine.isWorking || record.cell.transcript.activeTurn !== null;
      this.processingProcessClose.add(sessionId);
      record.cell.processClosed(exit, { abnormal: !intentional });
      this.processingProcessClose.delete(sessionId);
      // A prompt failure can settle the turn before the provider's process-close
      // callback arrives. Preserve that errored terminal summary just like an
      // active turn, while intentional stop/delete keeps the normal cleanup path.
      const errored = record.cell.sessionState.lastTurnOutcome === 'errored';
      const queued = record.cell.sessionState.queuedPrompts.length > 0;
      if (!intentional) {
        const failure = record.cell.sessionState.failure;
        if (!failure) {
          throw new Error(`SessionManager: abnormal adapter close produced no failure for ${sessionId}`);
        }
        // The provider session id is minted by session/new and is therefore absent from the
        // original start input. Capture it at the loss boundary so explicit reconnect can use
        // session/load (Claude's transcript --resume path) instead of silently creating a new
        // conversation. Runtime forks retain their fork declaration and may recreate the fork
        // when their provider does not persist ephemeral transcripts.
        // A persistent fork (a new task's, or a route switch's) that already produced its session: that session is the
        // one to load, and forking the source again would drop every turn since. Runtime forks keep their declaration.
        const forked = !record.input.sourceSessionId && record.input.forkFromProviderSessionId
          && record.cell.acpSessionId && record.cell.acpSessionId !== record.input.forkFromProviderSessionId;
        record.input = forked
          ? { ...record.input, providerSessionId: record.cell.acpSessionId, forkFromProviderSessionId: undefined, forkKeepsAgent: undefined }
          : { ...record.input, providerSessionId: record.cell.acpSessionId };
        Object.assign(record, {
          phase: 'lost',
          loss: failure,
        });
        this.deps.logger.error('SessionManager: ACP adapter exited; session is lost', {
          sessionId,
          processKey,
          exitCode: exit.exitCode,
          signal: exit.signal,
          active,
          errored,
          queued,
          failure,
        });
        this.deps.onPlatformSessionClosed?.(
          sessionId,
          record.input.platformAccessSessionId,
        );
      } else {
        this.removeRecord(sessionId, false, true);
      }
    }
    // 每条会话独占一个适配器；名单仍从实际绑定现算并报告，既给故障归因，也让 count!==1
    // 的隔离回归直接出现在日志里。哪条记录被带走只有这里知道 ⇒ 由这里报。
    // ⚠️ 非故意的那一支记 error:它是用户眼里「面板变死」的那一刻(#5388);
    // 故意关(stop / 删会话 / 换模型重开)记 info —— 同样要留痕,但它不是故障。
    const level = intentional ? 'info' : 'error';
    this.deps.logger[level]('session/acp-exit: sessions lost with adapter process', {
      processKey,
      exitCode: exit.exitCode,
      signal: exit.signal,
      intentional,
      removedCount: removed.length,
      removedSessionIds: removed,
    });
    const invalidation = this.connections.invalidate(processKey);
    this.invalidatingProcesses.set(processKey, invalidation);
    void invalidation.finally(() => {
      if (this.invalidatingProcesses.get(processKey) === invalidation) {
        this.invalidatingProcesses.delete(processKey);
      }
    });
  }

  /**
   * 这条会话此刻attach在哪个适配器进程上 —— 连接 key + pid,没有活记录时 null。
   *
   * 只给**会话重载**用:重载 = 停掉再带同一个 sessionId 起来。每个 conversation 的 key
   * 都包含自身 id，因此停止后重新启动必须取得新的 adapter 进程；key 与 pid 一并给出，便于
   * 诊断是否真的建立了新的进程归属。
   */
  adapterProvenance(sessionId: string): { connectionKey: string; pid: number | null; closing?: true } | null {
    const record = this.cells.get(sessionId);
    if (!record || record.phase !== 'ready') return null;
    return { connectionKey: record.processKey, pid: record.connectionLease.value.pid, ...(record.closing ? { closing: true as const } : {}) };
  }

  /**
   * 宿主告诉这条会话一件事:
   *   - `notice` —— 在转录里画一行(存进历史、❌ 不进 agent 的上下文),例如有技能没挂上(`skill-unmounted`);
   *   - `turnContext` —— #6387 扩展的「附带」:随下一轮进去、**进转录**、同键替换,见 `SessionCell.setTurnContext`。
   * 会话还在起 ⇒ 附带照挂(随首轮进去),行等 ready 再画。记录在 `start` 被调用的那一拍就建出来了,
   * 所以宿主只要等到 startSession 发出去就能递到。会话不在本 worker 里、或已经丢了 ⇒ `delivered: false`,
   * 由宿主决定怎么办(终端会话本来就不在这里)。
   */
  announce(input: {
    sessionId: string;
    notice?: StartupNotice;
    turnContext?: { key: string; text: string };
    credentialRefusal?: string | null;
  }): { delivered: boolean } {
    const record = this.cells.get(input.sessionId);
    if (!record || record.phase === 'lost') return { delivered: false };
    if (input.turnContext) record.cell.setTurnContext(input.turnContext.key, input.turnContext.text);
    if (input.credentialRefusal !== undefined) record.cell.noteCredentialRefusal(input.credentialRefusal);
    if (input.notice) {
      if (record.phase === 'ready') this.pushSessionNotice(record, input.notice);
      else record.announcedNotices.push(input.notice);
    }
    return { delivered: true };
  }

  private pushSessionNotice(record: SessionRecord, notice: StartupNotice): void {
    this.deps.logger.info('SessionManager: session notice', {
      sessionId: record.input.sessionId,
      code: notice.code,
      phase: record.cell.sessionState.lifecycle,
    });
    record.cell.push({
      kind: 'session_notice',
      code: notice.code,
      detail: notice.detail,
      ...(notice.effectiveValue !== undefined ? { effectiveValue: notice.effectiveValue } : {}),
    });
  }

  private createRecord(
    input: AcpStartInput,
    acpSessionId: string,
  ): SessionRecord {
    const record = {} as SessionRecord;
    const provider = this.deps.agentHost.get(input.providerId);
    const callbacks = this.createCellCallbacks(input, record);
    const cell = new SessionCell(this.createCellOptions(input, acpSessionId, provider, callbacks));
    Object.assign(record, {
      input,
      phase: 'starting',
      cell,
      childProviderSessionIds: new Set<string>(),
      replaying: false,
      announcedNotices: [],
      startupSettings: {},
      startupSettingsSealed: new Set<StartupSettingDimension>(),
      startupSettingOutcomes: {},
      emittedTurns: [],
      liveTurnIds: new Set<string>(),
      queuePersistenceError: null,
      queuePersistenceFailure: () => record.queuePersistenceError
        ? acpErr.invalidState(`Prompt queue snapshot failed for session ${input.sessionId}`)
        : null,
      live: createSessionLiveModels(this.sessionHost, input.sessionId, cell.sessionState),
      transcriptTick: null,
      transcriptPending: false,
      lastSynced: initialLastSynced(cell),
    });
    this.cells.set(input.sessionId, record);
    if (input.providerId === 'claude') this.armClaudeIdleCompaction(record, cell);
    return record;
  }

  private createCellCallbacks(input: AcpStartInput, record: SessionRecord): SessionCellCallbacks {
    return {
      onPromptSteered: () => this.deps.onPromptSteered?.(input.sessionId),
      onSessionStateChanged: () => this.syncRecord(record),
      onTranscriptChanged: () => {
        // Queue the durable turn before an empty active-turn snapshot can release its list preview.
        this.emitCommittedTurns(record);
        this.publishOnTick(record);
      },
      onDraftChanged: () => this.syncRecord(record),
      onAgentEvent: (phase) => {
        if (phase !== 'stop') return;
        if (record.cell.isCompacting) return;
        this.runTurnEndHook(record);
        this.pullListedSessionTitle(record);
      },
      onClosed: () => {
        if (this.processingProcessClose.has(input.sessionId)) return;
        this.removeRecord(input.sessionId, true, true);
      },
      onPromptRejected: async () => {
        await record.connectionLease?.value.stopProcess();
      },
    };
  }

  private createCellOptions(
    input: AcpStartInput,
    acpSessionId: string,
    provider: ReturnType<AcpRuntimeDeps['agentHost']['get']>,
    callbacks: SessionCellCallbacks,
  ): SessionCellDeps {
    return {
      sessionId: input.sessionId,
      projectId: input.projectId,
      providerId: input.providerId,
      acpSessionId,
      billingRoute: input.platformModel ? 'platform' : input.billingRoute ?? 'unknown',
      ...(usesHostCredentials(input) ? { hostCredentials: true } : {}),
      ...(input.runContext.customModel ? { customModelKey: true } : {}),
      ...(input.runContext.credentialReference && !usesHostCredentials(input) ? { credentialReference: true } : {}),
      ...(provider?.capabilities.acp.liveSettings
        ? { liveSettings: provider.capabilities.acp.liveSettings }
        : {}),
      ...(provider?.capabilities.acp.sessionModes
        ? { sessionModes: provider.capabilities.acp.sessionModes }
        : {}),
      historyRecovery: this.deps.agentHost.resolveAcp(input.providerId)?.behavior.historyRecovery,
      revert: this.deps.agentHost.resolveAcp(input.providerId)?.behavior.revert,
      ...this.cellTurnFailure(input.providerId),
      // 完全访问档的 request_permission 由 cell 当场作答 —— 判据与 TUI 推 flag 同一条表达式。
      autoApprovePermissions: isAutoApproveIntent(input),
      ...(provider?.capabilities.autoApprove.kind === 'supported'
        && provider.capabilities.autoApprove.modes
        ? { permissionModeMap: provider.capabilities.autoApprove.modes }
        : {}),
      resolveAttachment: this.deps.resolveAttachment,
      acceptsImagePrompts: false,
      ...(this.deps.mergeEnvelopes ? { mergeEnvelopes: this.deps.mergeEnvelopes } : {}),
      ...(this.deps.recoverDelivery ? { recoverDelivery: this.deps.recoverDelivery } : {}),
      logger: this.deps.logger,
      // ③:没有系统位的家,会话级系统提示词以用户级载体随首轮进去(见 cell-deps 抬头)。
      // ⚠️ 与上面 `sessionOpenMeta` 互斥 —— 路由位决定去哪一边,不会两边都去。
      ...this.sessionContextForCell(input),
      callbacks,
    };
  }

  private cellTurnFailure(providerId: string): Pick<SessionCellDeps, 'turnFailure'> {
    const turnFailure = this.deps.agentHost.resolveAcp(providerId)?.behavior.turnFailure;
    return turnFailure
      ? {
          turnFailure: {
            ...(turnFailure.fromAgentMessage ? { fromAgentMessage: turnFailure.fromAgentMessage } : {}),
            watchesStderr: Boolean(turnFailure.fromStderrLine),
            ...(turnFailure.cancelledWithoutCancel ? { cancelledWithoutCancel: true } : {}),
          },
        }
      : {};
  }

  private sessionContextForCell(input: AcpStartInput): Pick<SessionCellDeps, 'sessionContext' | 'sessionContextSent'> {
    return input.sessionPromptCarrier === 'session-context' && input.sessionPrompt
      ? { sessionContext: input.sessionPrompt, ...(input.sessionContextSent ? { sessionContextSent: input.sessionContextSent } : {}) }
      : {};
  }

  private idleCompactionFor(
    record: SessionRecord,
    cell: SessionCell,
    kind: 'claude',
    policy: IdleCompactionPolicy,
    beforeCompact: () => Promise<string | null> = async () => null,
  ): IdleCompaction {
    const sessionId = record.input.sessionId;
    return new IdleCompaction(
      () => ({ ...cell.idleCompactionState, idle: record.phase === 'ready' && cell.idleCompactionState.idle }),
      async () => {
        const skipped = await beforeCompact();
        if (skipped) {
          this.deps.logger.info('SessionManager: idle compaction skipped', { sessionId, kind, reason: skipped });
          return;
        }
        const before = cell.usage?.contextUsed ?? null;
        const result = await cell.compactIfIdle();
        if (!result.success) throw new Error(JSON.stringify(result.error));
        if (result.data.compacted) this.deps.logger.info('SessionManager: compacted idle session', {
          sessionId, kind, contextTokensBefore: before,
        });
      },
      error => this.deps.logger.warn('SessionManager: idle compaction failed', {
        sessionId, kind, error: error instanceof Error ? error.message : String(error),
      }),
      policy,
    );
  }

  /**
   * #3005 Claude Code's own idle compaction does not run under ACP: run it here, before the one-hour prompt
   * cache expires. Settings are re-read when the timer fires, so turning it off applies to a live session.
   */
  /** #3005 Gugu's settings switch; the timer reads it when it fires, so turning it off applies to live sessions. */
  private idleCompactionEnabled = true;

  setIdleCompaction(enabled: boolean): void {
    if (this.idleCompactionEnabled !== enabled) this.deps.logger.info('SessionManager: idle compaction setting', { enabled });
    this.idleCompactionEnabled = enabled;
  }

  private armClaudeIdleCompaction(record: SessionRecord, cell: SessionCell): void {
    const input = record.input;
    const resolve = () => resolveClaudeIdleCompaction({ env: providerEnv(input), cwd: input.cwd, homeDir: os.homedir() });
    void resolve().then((config) => {
      if (!config.enabled || this.cells.get(input.sessionId) !== record || record.idleCompaction) return;
      record.idleCompaction = this.idleCompactionFor(record, cell, 'claude', claudeCacheIdleCompaction(config.minTokens), async () => {
        if (!this.idleCompactionEnabled) return 'gugu-setting-off';
        const current = await resolve();
        if (!current.enabled) return current.reason;
        if ((cell.usage?.contextUsed ?? 0) < current.minTokens) return 'below-threshold';
        const transcript = cell.transcriptPath;
        if (!transcript) return 'no-transcript';
        const cache = await readPromptCache(transcript);
        if (cache?.ttl !== '1h') return `cache-ttl-${cache?.ttl ?? 'unknown'}`;
        // Turns that never reached the model (a usage-limit note) end work without refreshing the cache.
        if (cache.lastRequestAt !== null && Date.now() - cache.lastRequestAt > CLAUDE_CACHE_LAST_REQUEST_MAX_AGE_MS) return 'cache-expired';
        return null;
      });
      record.idleCompaction.update();
    }, (error: unknown) => {
      this.deps.logger.warn('SessionManager: idle compaction settings unreadable', {
        sessionId: input.sessionId, error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private disposeLostRecord(record: Extract<SessionRecord, { phase: 'lost' }>): void {
    record.idleCompaction?.close();
    this.closedSessionHistories.set(record.input.sessionId, structuredClone(record.cell.history().committed));
    this.publishConversationActivity(record, true);
    record.cell.dispose();
    if (this.cells.get(record.input.sessionId) === record) {
      this.cells.delete(record.input.sessionId);
    }
    void record.connectionLease.release();
  }

  private restoreLostRecord(record: Extract<SessionRecord, { phase: 'lost' }>): void {
    record.live = createSessionLiveModels(this.sessionHost, record.input.sessionId, record.cell.sessionState);
    // 新的活模型从初值开始:「上一次推过什么」要一起回到初值,❌ 拿旧模型推过的那份比 —— 没变的就一样都不推,
    // 新模型就一直停在初值(#994 起终端那一组没变时是同一个数组,这一跳必然命中)。
    record.lastSynced = initialLastSynced(record.cell);
    this.cells.set(record.input.sessionId, record);
    this.syncRecord(record);
  }

  private queueInitialPrompts(record: SessionRecord): Result<void, InvalidStateError> {
    for (const prompt of record.input.initialQueue ?? []) {
      const result = record.cell.queuePrompt(prompt);
      if (!result.success) return result;
    }
    return ok();
  }


  private async beginSessionMetadata(record: SessionRecord, behavior: IAcpBehavior): Promise<(response: unknown) => Promise<void>> {
    const { input } = record;
    const observeRecord = async (response: unknown) => {
      const reported = (response as { _meta?: { guguTranscript?: { providerSessionId?: unknown; path?: unknown } } })?._meta?.guguTranscript;
      if (!reported) return;
      if (reported.providerSessionId !== record.cell.acpSessionId || typeof reported.path !== 'string') {
        this.deps.logger.warn('SessionManager: ignored invalid native record location', {
          sessionId: input.sessionId, providerId: input.providerId,
        });
        return;
      }
      record.cell.push({ kind: 'transcript_path', path: reported.path });
    };
    if (!behavior.observeSessionMetadata || input.runContext.cli.kind !== 'resolved') return observeRecord;
    const warn = (error: unknown) => this.deps.logger.warn('SessionManager: provider metadata cache update failed', {
      providerId: input.providerId, error: toSerializedError(error),
    });
    try {
      const observe = await behavior.observeSessionMetadata({
        env: providerEnv(input), cli: input.runContext.cli.path, sessionProgram: record.sessionProgram,
      });
      return async (response) => { await observeRecord(response); try { await observe(response); } catch (error) { warn(error); } };
    } catch (error) {
      warn(error);
      return observeRecord;
    }
  }

  /** Push new turns and in-place revisions to the single durable history writer. */
  private emitCommittedTurns(record: SessionRecord, terminals?: TerminalState[]): void {
    // Later replayed child records can revise an earlier parent turn. Publish the complete
    // replay at endReplay; intermediate replay turns cannot safely revise existing storage.
    if (record.replaying && record.cell.sessionState.lifecycle === 'replaying') return;
    record.cell.push({ kind: 'terminal_snapshots', terminals: terminals ?? this.getTerminals(record.input.sessionId) });
    const emit = this.deps.onTurnCommitted;
    if (!emit) return;
    // 运行时视图(侧边对话,由运行时分叉实现)不落盘。它的 `conversationId` 是个**视图 id**,
    // 库里根本没有这一行 —— 落盘会直接撞外键。而且它也不需要:上下文就开在主对话那条上,
    // 侧边这条本来就不展示更多历史。同一道闸在 `publishSummary` 里已有先例(运行时视图不进
    // 全局会话摘要),判据都是 `sourceConversationId`。
    if (record.input.sourceSessionId) return;
    const committed = record.cell.transcript.history;
    const emitted = record.emittedTurns;
    // reducer 不原地改数组:已提交列表没换 = 没有新轮、也没有哪一轮被改(流式期间绝大多数事件走这里)。
    if (committed === emitted) return;
    if (committed.length < emitted.length) {
      record.emittedTurns = committed;
      return;
    }
    const push = (source: 'live' | 'replay' | 'revision' | 'backfill', turn: TranscriptTurn): void => {
      emit({
        sessionId: record.input.sessionId,
        providerId: record.input.providerId,
        hostCredentials: usesHostCredentials(record.input),
        source,
        turn: structuredClone(turn),
      });
    };
    // 已推过的轮里,引用换了的就是被改过的那几轮。❌ 不只看最后一轮:后台命令的终态改的是
    // **起它的那一轮**,而那一轮之后往往已经又提交了别的轮(Monitor 每个事件各成一轮)——
    // 只看最后一轮,这次改动就只活在内存里,库里那张卡永远「在跑」(#6582)。
    // reducer 没改的轮原样返回同一个对象,所以这里只会推真正改过的那几轮。
    for (let index = 0; index < emitted.length; index += 1) {
      const turn = committed[index]!;
      if (turn === emitted[index]) continue;
      if (!record.liveTurnIds.has(turn.id)) {
        // 这一轮不是本条记录落的盘 ⇒ 库里哪一行是它无从确定;改错一行等于改写别的历史。
        this.deps.logger.error('SessionManager: revised a turn this session did not persist; stored history left unchanged', {
          sessionId: record.input.sessionId,
          turnId: turn.id,
        });
        continue;
      }
      // 最后一轮的改口(结局、迟到的尾巴)说的是现在;更早那一轮之后已经有别的轮了,它说的是过去 ——
      // 分开标,「登录已失效」这类读现状的消费方才不会被一张旧轮的补丁改回去。
      push(index === committed.length - 1 ? 'revision' : 'backfill', turn);
    }
    const source = record.replaying ? 'replay' : 'live';
    for (let index = emitted.length; index < committed.length; index += 1) {
      if (source === 'live') record.liveTurnIds.add(committed[index]!.id);
      push(source, committed[index]!);
    }
    record.emittedTurns = committed;
  }

  /**
   * 会话通知来了(流式的一块、一行工具输出、用量 / 命令这类附带的):按显示节拍发,每拍最多一次。前一拍里什么都没发生
   * (流刚开始、停顿过后)时这一个改动当场发,首字不等;流持续着,改动攒到拍尾合成一次发出 —— 发的是那一刻的整份状态
   * 对上一次的差,攒多少块都只是一次推送(远程看的人每一次就是一条广播)。一拍过完没有新改动,节拍停下。
   * 终端原始输出沿用同一节拍,包括前台已空闲时的后台输出。状态机变化、草稿和关闭直接刷新尾巴。
   */
  private publishOnTick(record: SessionRecord): void {
    if (record.transcriptTick) {
      record.transcriptPending = true;
      return;
    }
    this.syncRecord(record);
    const tick = () => {
      record.transcriptTick = setTimeout(() => {
        record.transcriptTick = null;
        if (!record.transcriptPending) return;
        this.syncRecord(record);
        tick();
      }, TRANSCRIPT_TICK_MS);
    };
    tick();
  }

  private syncRecord(record: SessionRecord): void {
    record.transcriptPending = false;
    // 记录移除之后 cell 还会回调(被关掉的那一轮这时才落定)。会话已经不归这里管:再写就是给它凭空补回一条摘要,
    // 列表里多出一条「还活着」的会话,带着它最后那一轮的结局 —— 停掉的会话因此被读成 error。
    if (this.cells.get(record.input.sessionId) !== record) return;
    record.idleCompaction?.update();
    const state = record.cell.sessionState;
    const previousState = record.lastSynced.sessionState;
    if (!sameQueuedPrompts(previousState?.queuedPrompts, state.queuedPrompts)) {
      this.persistQueueSnapshot(record, state.queuedPrompts);
    }
    publishLiveModelState(record.live.states.state, state, record.lastSynced.sessionState);
    record.lastSynced.sessionState = state;

    const config = record.cell.config;
    publishLiveModelState(record.live.states.config, config, record.lastSynced.config);
    record.lastSynced.config = config;

    const usage = record.cell.usage;
    publishLiveModelState(record.live.states.usage, usage, record.lastSynced.usage);
    record.lastSynced.usage = usage;

    const plan = record.cell.transcript.plan ?? null;
    publishLiveModelState(record.live.states.plan, plan, record.lastSynced.plan);
    record.lastSynced.plan = plan;

    const agents = record.cell.transcript.agents;
    const agentSnapshot = [...agents];
    publishLiveModelState(record.live.states.agents, agentSnapshot, record.lastSynced.agents);
    record.lastSynced.agents = agentSnapshot;

    const sourceTurn = record.cell.transcript.activeTurn;
    const items = sourceTurn ? trimItemsForTransport(sourceTurn.items) : null;
    const activeTurn = sourceTurn && items !== sourceTurn.items ? { ...sourceTurn, items: items! } : sourceTurn;
    publishLiveModelState(record.live.states.activeTurn, activeTurn, record.lastSynced.activeTurn);
    record.lastSynced.activeTurn = activeTurn;

    const draft = record.cell.promptDraft;
    publishLiveModelState(record.live.states.draft, draft, record.lastSynced.draft);
    record.lastSynced.draft = draft;

    this.syncTerminals(record.input.sessionId);
    this.publishConversationActivity(record);

    this.upsertSessionSummary(record.input, record.cell, state);
  }

  private publishConversationActivity(record: SessionRecord, closed = false): void {
    this.deps.messagePreview?.onChange({ sessionId: record.input.sessionId });
    if (record.input.sourceSessionId || !this.deps.conversationPreview) return;
    const turn = !closed && !record.replaying ? record.cell.transcript.activeTurn : null;
    const preview = turn ? this.deps.conversationPreview.project(turn) : null;
    const value = JSON.stringify(preview);
    if ((this.conversationPreviews.get(record.cell) ?? 'null') === value) return;
    this.conversationPreviews.set(record.cell, value);
    this.deps.conversationPreview.onChange({ sessionId: record.input.sessionId, preview });
  }

  private upsertSessionSummary(
    input: AcpStartInput,
    cell: SessionCell | null,
    state: {
      lifecycle: SessionState['lifecycle'];
      isGenerating: boolean;
      backgroundAgentCount: number;
      backgroundCommandCount: number;
      pendingPermissions?: SessionState['pendingPermissions'];
      queuedPrompts?: SessionState['queuedPrompts'];
      pendingPermissionCount?: number;
      queuedPromptCount?: number;
      failure?: SessionFailure | null;
    }
  ): void {
    // Runtime-only views need a live cell but must not appear in the global conversation summary.
    if (input.sourceSessionId) return;
    const recent = this.recentActionsForSummary(input.sessionId, cell, state.lifecycle);
    const summary: SessionSummary = {
      sessionId: input.sessionId,
      projectId: input.projectId,
      providerId: input.providerId,
      lifecycle: state.lifecycle,
      ...(this.cells.get(input.sessionId)?.closing ? { closing: true } : {}),
      isGenerating: state.isGenerating,
      ...this.turnOutcomeForSummary(cell),
      pendingPermissionCount: state.pendingPermissionCount ?? state.pendingPermissions?.length ?? 0,
      // 起动 / 起不来的占位摘要没有 cell、也就没有任何待决请求(`pendingPermissionCount: 0`)。
      pendingPermissionWaits: pendingPermissionWaits(state.pendingPermissions ?? []),
      backgroundAgentCount: state.backgroundAgentCount,
      backgroundCommandCount: state.backgroundCommandCount,
      queuedPromptCount: state.queuedPromptCount ?? state.queuedPrompts?.length ?? 0,
      ...this.cellDetailsForSummary(cell),
      modelSource: input.platformModel ? 'gugu' : 'harness',
      recentActions: recent.actions,
      lastActionAt: recent.lastActionAt,
      failure: cell?.sessionState.failure ?? state.failure ?? null,
      ...(cell ? { canReattach: cell.canReattach } : {}),
      startProgress: state.lifecycle === 'starting' || state.lifecycle === 'replaying'
        ? this.startProgress.get(input.sessionId) ?? null
        : null,
      updatedAt: Date.now(),
    };
    this.sessionsList.states.list.produce((draft) => {
      draft[input.sessionId] = summary;
    });
  }

  private turnOutcomeForSummary(cell: SessionCell | null): Pick<SessionSummary, 'retrying' | 'lastStopReason' | 'lastTurnOutcome' | 'lastTurnError'> {
    return {
      retrying: cell?.sessionState.retrying ?? null,
      lastStopReason: cell?.sessionState.lastStopReason ?? null,
      lastTurnOutcome: cell?.sessionState.lastTurnOutcome ?? 'none',
      lastTurnError: cell?.lastTurnError ?? null,
    };
  }

  private cellDetailsForSummary(cell: SessionCell | null) {
    return {
      contextTokens: cell?.usage?.contextUsed ?? null,
      contextSize: cell?.usage?.contextSize ?? null,
      contextModelId: cell?.usageModelId ?? null,
      modelId: cell?.config.modelOptions?.selected ?? null,
      rateLimit: cell?.usage?.rateLimit ?? null,
      title: cell?.transcript.title ?? null,
      ...(cell?.transcriptPath ? { transcriptPath: cell.transcriptPath, providerSessionId: cell.acpSessionId } : {}),
    };
  }

  private recentActionsForSummary(
    sessionId: string,
    cell: SessionCell | null,
    lifecycle: SessionState['lifecycle'],
  ): { actions: string[]; lastActionAt: number | null } {
    const state: RecentActionState = this.recentActions.get(sessionId) ?? {
      entries: [],
      seenToolIds: new Set<string>(),
      lastAtMs: null,
    };
    const now = Date.now();
    // Replay has no authentic event time; only live turns may feed this window.
    if (cell && lifecycle !== 'replaying') {
      const current = cell.transcript.activeTurn;
      const tools: Array<{ id: string; name: string }> = [];
      if (current) collectToolNodes(current.items, tools)
      for (const tool of tools) {
        if (state.seenToolIds.has(tool.id)) continue
        state.seenToolIds.add(tool.id);
        state.entries.push({ id: tool.id, name: tool.name, atMs: now });
        state.lastAtMs = now;
      }
    }
    state.entries = state.entries.filter((entry) => now - entry.atMs <= RECENT_ACTION_WINDOW_MS)
    if (state.seenToolIds.size > RECENT_ACTION_MAX_ENTRIES * 4) {
      state.seenToolIds = new Set(state.entries.map((entry) => entry.id))
    }
    if (state.entries.length > RECENT_ACTION_MAX_ENTRIES) {
      state.entries = state.entries.slice(-RECENT_ACTION_MAX_ENTRIES)
    }
    this.recentActions.set(sessionId, state)
    // Same contract as the session record's timeline (contract.ts `lastActionAt`): the newest known action, including
    // ones outside the window. Only `actions` is windowed; readers judge freshness against their own clock.
    return { actions: state.entries.map((entry) => entry.name), lastActionAt: state.lastAtMs };
  }

  private deleteSessionSummary(sessionId: string): void {
    this.recentActions.delete(sessionId)
    this.closedSessionHistories.delete(sessionId)
    this.historyRevs.delete(sessionId)
    this.sessionsList.states.list.produce((draft) => {
      delete draft[sessionId];
    });
  }

  /** `keepSummary`:摘要由调用方收口(启动失败走 `settleFailedStart`),这里不删。 */
  private removeRecord(
    sessionId: string,
    releaseConnection: boolean,
    notifyPlatformClosed = false,
    keepSummary = false,
  ): void {
    const record = this.cells.get(sessionId);
    if (!record) return;
    record.idleCompaction?.close();
    record.cell.dispose();
    if (record.transcriptTick) clearTimeout(record.transcriptTick);
    this.emitCommittedTurns(record);
    this.publishConversationActivity(record, true);
    if (record.processKey) this.providerRoutes.unregisterRoutes(record.processKey, sessionId);
    this.cells.delete(sessionId);
    this.terminals.disposeSession(sessionId);
    this.terminalLiveRegistry.disposeSession(sessionId);
    // #6497 dispose 之前把状态最后发一次 `closed`(与 getSessionState 对不存在的会话给的同一个形状):dispose 本身
    // 只让订阅方重取快照、拿到 NOT_FOUND,不带「停下来时是什么样」—— 停在回合中间时,界面上的 Working / 待批才落得下。
    publishLiveModelState(record.live.states.state, closedSessionState(), record.lastSynced.sessionState);
    record.live.dispose();
    if (!keepSummary) this.deleteSessionSummary(sessionId);
    if (releaseConnection && record.connectionLease) void record.connectionLease.release();
    // @@@4467 只报「这条会话真的结束了」,不替宿主判断它有没有签过平台令牌。
    //
    // 这里从前还要求 `record.input.platform` —— 那是**进程级凭据载荷**,只有 adapter-spawn 方言
    // (codex/opencode 那族)才会带。claude 的平台凭据走会话级 `_meta`,`input.platform` 恒 undefined,
    // 于是它的会话关闭时这条通知从不发出:宿主那份带令牌的 0600 文档留在盘上、结清永不发生
    // (#4467 真机实测:归档后文件仍在、`revoked_at`/`reconciled_at` 双 null)。
    //
    // 根因是**代理判据**:运行时拿「我收到了什么」去猜「宿主握着什么」。它猜不出来,也不该猜 ——
    // 令牌是宿主签的,只有宿主知道。宿主那边本来就按 conversationId 查自己的账本,查不到就是 no-op。
    // ⇒ 运行时只负责如实说「结束了」,要不要结清由宿主决定。
    if (notifyPlatformClosed) {
      this.deps.onPlatformSessionClosed?.(
        sessionId,
        record.input.platformAccessSessionId,
      );
    }
  }

  /**
   * Every queued input has already been accepted. Communication inbox cursors have advanced,
   * so preserve all origins here; the sender cannot recover an input discarded during stop.
   */
  private keepQueueAcrossStop(sessionId: string, record: SessionRecord): void {
    const store = this.deps.promptQueueStore;
    if (!store) return;
    const queued = record.cell.sessionState.queuedPrompts;
    try {
      if (queued.length > 0) store.save(sessionId, queued);
      else store.clear(sessionId);
    } catch (error) {
      this.deps.logger.error('SessionManager: failed to keep accepted inputs across stop', {
        sessionId,
        queuedPromptCount: queued.length,
        error,
      });
    }
  }

  private persistQueueSnapshot(record: SessionRecord, queuedPrompts: readonly QueuedPrompt[]): void {
    const store = this.deps.promptQueueStore;
    if (!store) return;
    try {
      if (queuedPrompts.length > 0) store.save(record.input.sessionId, queuedPrompts);
      else store.clear(record.input.sessionId);
      record.queuePersistenceError = null;
    } catch (error) {
      record.queuePersistenceError = error;
      this.deps.logger.error('SessionManager: failed to persist prompt queue snapshot', {
        sessionId: record.input.sessionId,
        queuedPromptCount: queuedPrompts.length,
        error,
      });
    }
  }
}
