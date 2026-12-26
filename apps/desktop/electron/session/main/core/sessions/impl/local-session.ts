import { modelRoute } from '@gugu/core/region';
import { catalogAllowsAutoReview } from '@gugu/session-core/acp/client';
import { runtimeModelId } from '@gugu/session-core/models/custom-model';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { diskWindowsShimReader } from '@gugu/session-core/exec';
import { isAutoApproveIntent, resolveSessionPermissionMode } from '@gugu/session-core/acp';
import { sandboxedAround } from '@main/core/acp/sandboxed-projects';
import { agentHookService, providerSupportsNativeStartHook } from '@main/core/agent-hooks/agent-hook-service';
import { SCREEN_LINES, firstTurnNotTakenMessage, watchFirstTurnTaken } from './pty-first-turn-watch';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import type { HookSource } from '@main/core/agent-hooks/hook-server';
import { ensureHooksInstalled } from '@main/core/agent-hooks/hook-config-service';
import { startPresenceInterrupt } from '@main/core/agent-hooks/presence-interrupt';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { setSessionAutoApproved } from '@main/core/agent-hooks/turn-autonomy';
import { localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import { db } from '@main/db/client';
import { nativePublicationContext } from '@main/core/sessions/native-publication-host';
import { queueNativeInput } from '@main/core/sessions/native-publication-journal';
import { creationMessageId } from '@shared/core/sessions/session-life';
import {
  applySessionRuntimeCommand,
  assertSessionSurfaceDeclared,
  harnessSelfUpdateLaunch,
  HarnessStartupError,
  providerStartupTurnViaLocalSession,
  providerTakesMessageStartupInPty,
  resolveSessionRuntimeCompatible,
  SessionRuntimeCompatibilityError,
  type AgentCommand,
} from '@gugu/session-core/agents/plugins';
import { workspaceTrustService } from '@main/core/agents/workspace-trust';
import { SessionPtySupervisor } from '@main/core/sessions/session-pty-supervisor';
import {
  resolveAgentSessionCommandArgs,
  resolveForkResumeCommandArgs,
} from '@main/core/sessions/resolve-agent-session-command';
import {
  readProviderContinuationIntent,
  recordProviderContinuationIntent,
} from '@main/core/sessions/provider-continuation-intent';
import { applyHarnessTitle } from '@main/core/sessions/renameSession';
import { setProviderSessionId } from '@main/core/sessions/set-session-id';
import { emitSessionSpawnFailure } from '@main/core/sessions/spawn-failure';
import {
  type SpillLargePromptResult,
  spillLargePrompt,
} from '@main/core/sessions/spill-large-prompt';
import type { SessionProvider } from '@main/core/sessions/types';
import type { IExecutionContext } from '@gugu/session-core/exec';
import { isUnexpectedPtyExit } from '@main/core/pty/exit-classification';
import { spawnLocalPty } from '@main/core/pty/local-pty';
import type { Pty, PtyExitInfo } from '@main/core/pty/pty';
import { composeAgentSpawnEnv, type AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import { resolveLocalAgentRunContext } from '@main/core/agents/agent-run-context';
import { buildAgentHookEnv } from '@main/core/pty/pty-env';
import { ptySessionRegistry } from '@main/core/pty/pty-session-registry';
import { logLocalPtySpawnWarnings, resolveLocalPtySpawn } from '@main/core/pty/pty-spawn-platform';
import { makePtyId } from '@main/core/pty/ptyId';
import {
  getTerminalColorEnv,
} from '@main/core/pty/terminal-color-scheme';
import {
  assertTmuxAvailable,
  killTmuxSession,
  makeTmuxSessionName,
  listTmuxSessionNames,
} from '@main/core/pty/tmux-session-name';
import {
  forgetSessionProcess,
  recordSessionProcess,
  sessionProcess,
  sessionsAliveInTmux,
} from '@main/core/sessions/session-process';
import type { ResolvedShellProfile } from '@main/core/terminal-shell/types';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import type { LifecycleSession, Session, SessionMessage } from '@shared/core/sessions/sessions';
import { sessionDeliveryFailedChannel, sessionStartStageChannel } from '@shared/core/sessions/sessionEvents';
import { makePtySessionId, parsePtySessionId } from '@shared/core/pty/ptySessionId';
import { sessionPlatformModel } from '../platform-model-selection';
import { recordReportedSessionModel } from '../session-reported-model';
import {
  closeRuntimeForkOwnershipForRuntimeSession,
  recordRuntimeForkOwnership,
} from '../runtime-fork-ownership';
import {
  getEmdashPtyChatStartupEnvelope,
  getEmdashPtySessionpageHook,
  notifyGuguPtySessionpageEnded,
  type EmdashPtyChatStartupEnvelope,
  type EmdashPtySessionpageStartInfo,
} from './emdash-pty-sessionpage-hook';
import {
  type EngineInput,
  injectSessionMessageWhenReady,
  injectSystemBootstrapWhenReady,
  planSystemBootstrap,
  setPtyStartupGate,
} from './keystroke-injection';
import { ptyEngineExited } from '../pty-engine-life';
import { sessionSandboxed } from '@main/core/acp/sandbox-plan';
import { sessionHostCopy } from '@main/core/host-copy';
import { LocalSessionAdmission } from './local-session-admission';
import { guguMcpStdioRelayEntryPath } from '@main/worker-manifest';
import { GUGU_MCP_STDIO_RELAY_ENTRY_ENV, resolveSessionpageSessionIntegration } from '@gugu/session-plugins/agents';
import { extensionInputChannels, submitThroughExtension } from './extension-input';
import {
  replaceLiveWithOfflineForSession,
  registerLocalSessionDelivery,
  unregisterLocalSessionDelivery,
} from '@main/core/sessionpage/local-session-delivery';

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
// The first roster read is immediate. Each miss, including the last, consumes one delay.
const ROSTER_BINDING_ATTEMPTS = 20;
const ROSTER_BINDING_POLL_MS = 100;
const autonomyDebugLogger = log.child({ scope: 'autonomy-debug' });

class LocalSessionGenerationStaleError extends Error {
  readonly kind = 'stale-local-session-generation';
}

/**
 * 被显式停止取消的一次启动:原因写明**等了多久、最后走完的是哪一步**(#6183)。
 * 版本探针被取消时它自己已经说清了卡在哪、等了多久,原样交出;其它步骤由这里补上位置。
 */
function describeCancelledStart(
  error: unknown,
  startedAt: number,
  marks: ReadonlyArray<[string, number]>,
): Error {
  if (error instanceof SessionRuntimeCompatibilityError && error.code === 'runtime-version-probe-cancelled') {
    return error;
  }
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  const lastStep = marks.at(-1)?.[0] ?? 'none';
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(
    `Start cancelled after ${elapsed}s (last completed step: ${lastStep}): ${reason}`,
    { cause: error },
  );
}

function describeStartupExit({ exitCode, signal }: PtyExitInfo, { isResuming, shellSetupHeld }: LocalStart, providerSessionId: string | undefined): Error {
  const reason =
    signal !== undefined
      ? `signal ${String(signal)}`
      : exitCode !== undefined
        ? `exit code ${exitCode}`
        : 'an unknown exit status';
  if (shellSetupHeld) return new HarnessStartupError(sessionHostCopy().startedWithoutShellSetup);
  if (!isResuming) return new HarnessStartupError(`The agent exited (${reason}).`);
  return new HarnessStartupError(
    `Agent session failed to resume${providerSessionId ? ` thread ${providerSessionId}` : ''} (${reason}).`
      + ' Retry restoring this task; if the original thread was deleted, start a new task.',
  );
}

function notifySessionpageEndedFromExit(sessionId: string): void {
  void notifyGuguPtySessionpageEnded(sessionId).catch((error: unknown) => {
    log.error('LocalSessionProvider: session-page teardown failed after PTY exit', {
      sessionId,
      error: String(error),
    });
  });
}

function engineExited(sessionId: string, info: PtyExitInfo, cause: Error): void {
  ptyEngineExited(sessionId, { cause, code: info.exitCode ?? null, signal: info.signal === undefined ? null : String(info.signal) });
}

function preserveLocalSessionDeliveryForSession(ptySessionId: string): void {
  const parsed = parsePtySessionId(ptySessionId);
  if (parsed) replaceLiveWithOfflineForSession(parsed.leafId);
}

/** This spawn starts with a first turn, and its engine reports taking it with a native `start` hook. */
function firstTurnReportedByStart(providerId: string, isResuming: boolean, firstTurn: string | undefined): boolean {
  return !isResuming && Boolean(firstTurn?.trim()) && providerSupportsNativeStartHook(providerId);
}

function isSessionAppPageFirstTurn(session: LifecycleSession, agentSession: SessionCommandArgs, initialPrompt: string | undefined): boolean {
  return !agentSession.isResuming
    && session.startupOrigin === 'session-page'
    && !session.taskChatId
    && Boolean(initialPrompt?.trim());
}

type SessionPlugin = ReturnType<typeof getPlugin>;
type SessionSpawnToken = NonNullable<ReturnType<SessionPtySupervisor['beginStart']>>;
type RuntimeResolution = Awaited<ReturnType<typeof resolveSessionRuntimeCompatible>>;
type SessionCommandArgs = ReturnType<typeof resolveAgentSessionCommandArgs>;
type WorkspaceTrust = Awaited<ReturnType<typeof workspaceTrustService.maybeAutoTrust>>;
type PlatformModel = Awaited<ReturnType<typeof sessionPlatformModel>>;
type SessionpageOverride = Awaited<ReturnType<NonNullable<ReturnType<typeof getEmdashPtySessionpageHook>>>>;
type PtySize = { cols: number; rows: number };

type LocalStart = {
  session: LifecycleSession;
  plugin: SessionPlugin;
  ptySessionId: string;
  spawnSize: PtySize;
  spawnToken: SessionSpawnToken;
  isResuming: boolean;
  /** A person asked for this very start. */
  byPerson: boolean;
  /** The project has a shellSetup and this start did not run it (`@@@scripts-by-hand`). */
  shellSetupHeld?: boolean;
  forkFromProviderSessionId?: string;
  initialPrompt?: string;
  startedAt: number;
  marks: Array<[string, number]>;
  mark: (name: string) => void;
  spill?: SpillLargePromptResult;
  tmuxEnabled: boolean;
  sessionpageHostLifecycleStarted: boolean;
  spawnAccepted: boolean;
  releaseUnspawnedFiles?: () => Promise<void>;
  admission?: LocalSessionAdmission;
  hookSource?: HookSource;
  stopTrackingProviderSession?: () => void;
  stopPresence?: () => void;
  stopFirstTurnWatch?: () => void;
};

type LocalStartPreparation = Awaited<ReturnType<LocalSessionProvider['prepareStartupPrompt']>> & {
  workspaceTrust: WorkspaceTrust;
  sessionpageHook: ReturnType<typeof getEmdashPtySessionpageHook>;
  agentSession: SessionCommandArgs;
  runContext: AgentRunContext;
  executableCli: string;
  compatibleRuntime: RuntimeResolution;
  storageForkedProviderSessionId?: string;
  commandResuming: boolean;
  platformModelForSpawn: PlatformModel;
};

type PtyLaunch = {
  agentCommand: AgentCommand;
  sessionpageOverride: SessionpageOverride | undefined;
  sessionpageEnv: Record<string, string>;
  tmuxSessionName?: string;
  start: 'fresh' | 'reattach';
};

export class LocalSessionProvider implements SessionProvider {
  private ptysBySession = new Map<string, Pty>();
  private knownPtySessionIds = new Set<string>();
  // A detached PTY is intentionally recoverable: its session identity remains addressable while no live
  // process exists. The marker lets the exit callback preserve that offline blocker after pty.kill().
  private detachedPtySessionIds = new Set<string>();
  private supervisor = new SessionPtySupervisor();
  private readonly projectId: string;
  private readonly sessionPath: string;
  private readonly workspaceId: string;
  // One hook source per agent process, not per PTY: a tmux-backed agent keeps running (and keeps
  // posting with the token it was started with) after the PTY that attached to it exits.
  private readonly hookSourcesByPtySession = new Map<string, HookSource>();
  private readonly resolveTmuxSetting: () => Promise<boolean>;
  private readonly shellSetup?: string;
  private readonly shellProfile: ResolvedShellProfile;
  private readonly ctx: IExecutionContext;
  private readonly sessionEnvVars: Record<string, string>;
  constructor({
    projectId,
    sessionPath,
    workspaceId,
    tmux = false,
    shellSetup,
    shellProfile,
    ctx,
    sessionEnvVars = {},
  }: {
    projectId: string;
    sessionPath: string;
    workspaceId: string;
    tmux?: boolean | (() => Promise<boolean>);
    shellSetup?: string;
    shellProfile: ResolvedShellProfile;
    ctx: IExecutionContext;
    sessionEnvVars?: Record<string, string>;
  }) {
    this.projectId = projectId;
    this.sessionPath = sessionPath;
    this.workspaceId = workspaceId;
    const initialTmux = typeof tmux === 'boolean' ? tmux : false;
    this.resolveTmuxSetting = typeof tmux === 'function' ? tmux : async () => initialTmux;
    this.shellSetup = shellSetup;
    this.shellProfile = shellProfile;
    this.ctx = ctx;
    this.sessionEnvVars = sessionEnvVars;
  }

  async sendMessage(
    session: LifecycleSession,
    message: SessionMessage,
    beforeAdmission?: () => void,
    engineInput?: EngineInput,
  ): Promise<{ status: 'not-ready' } | { status: 'accepted'; messageId: string; nativeReceiptId?: string }> {
    const ptySessionId = makePtySessionId(session.projectId, session.id, session.id);
    const pty = this.ptysBySession.get(ptySessionId);
    if (!pty) return { status: 'not-ready' };
    if (resolveSessionpageSessionIntegration(session.providerId, 'tui').nativeInput) {
      const source = this.hookSourcesByPtySession.get(ptySessionId);
      if (!source) return { status: 'not-ready' };
      return submitThroughExtension({ pty, session, sourceId: source.id, message, beforeAdmission, engineInput });
    }
    return injectSessionMessageWhenReady({ pty, session, message, beforeAdmission, engineInput });
  }

  async startSession(
    session: LifecycleSession,
    initialSize: PtySize = {
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
    },
    isResuming: boolean = false,
    initialPrompt?: string,
    forkFromProviderSessionId?: string,
    byPerson = false
  ): Promise<void> {
    return this.startSessionInternal(
      session,
      initialSize,
      isResuming,
      initialPrompt,
      byPerson,
      forkFromProviderSessionId
    );
  }

  /**
   * 一条会话同一时刻只有一次启动在飞;后到的调用者**加入**它、拿它的结局(#6183)。
   *
   * ⚠️ 此前后到者在 `beginStart` 返回空时直接 return,于是它读到的是「起来了」—— 新建任务时
   * 会话页那次 hydrate 恰好是后到者:在飞的那次启动卡住 / 失败 / 被取消,等在界面前的这一方
   * 都拿到一个成功,界面停在「正在启动会话…」永远转(mac1 实测)。
   */
  private readonly startsInFlight = new Map<string, Promise<void>>();

  private startSessionInternal(
    session: LifecycleSession,
    initialSize: PtySize,
    isResuming: boolean,
    initialPrompt: string | undefined,
    byPerson: boolean,
    forkFromProviderSessionId?: string
  ): Promise<void> {
    const ptySessionId = makePtySessionId(session.projectId, session.id, session.id);
    // 只加入**仍然当前**的那次:stop() 已经取消了它(换模型重开 = stop 再 start)时,新的启动要真的起。
    const inFlight = this.startsInFlight.get(ptySessionId);
    if (inFlight && this.supervisor.hasStartInFlight(ptySessionId)) return inFlight;
    const run = this.startSessionOnce(
      session,
      initialSize,
      isResuming,
      initialPrompt,
      byPerson,
      forkFromProviderSessionId
    ).finally(() => {
      if (this.startsInFlight.get(ptySessionId) === run) this.startsInFlight.delete(ptySessionId);
    });
    this.startsInFlight.set(ptySessionId, run);
    return run;
  }

  private async unmintedForkSource(session: LifecycleSession): Promise<string | undefined> {
    if (getPlugin(session.providerId).capabilities.sessions.childId !== 'provider-minted') return undefined;
    if ((session.providerSessionId ?? session.id) !== session.id) return undefined;
    const intent = await readProviderContinuationIntent(this.sessionPath, session.id);
    return intent?.continuationProviderSessionId ? undefined : intent?.sourceProviderSessionId;
  }

  private async startSessionOnce(
    session: LifecycleSession,
    initialSize: PtySize,
    isResuming: boolean,
    initialPrompt: string | undefined,
    byPerson: boolean,
    // Only the initial fork spawn carries the source id; later spawns resume the child id.
    forkFromProviderSessionId?: string
  ): Promise<void> {
    // A provider-minted fork (claude `--resume <src> --fork-session`) that exited before the engine
    // minted its child id still stores the conversation id, which names no transcript. There is no
    // child to resume, so this start is the fork again, from the source its intent recorded.
    if (isResuming && !forkFromProviderSessionId) {
      const source = await this.unmintedForkSource(session);
      if (source) {
        isResuming = false;
        forkFromProviderSessionId = source;
      }
    }
    const ptySessionId = makePtySessionId(session.projectId, session.id, session.id);
    this.knownPtySessionIds.add(ptySessionId);
    this.detachedPtySessionIds.delete(ptySessionId);

    const spawnSize = ptySessionRegistry.getLastSize(ptySessionId) ?? initialSize;
    const spawnToken = this.supervisor.beginStart(ptySessionId);
    if (!spawnToken) return;
    const plugin = getPlugin(session.providerId);
    // #5331 启动台账:TUI 腿 spawn 之前每一段各花多少。与 ACP 腿的 `sessionpage/acp-start` 同形,
    // 一行一条会话,❌ 不逐段打日志(会淹没真实事件)。
    const startedAt = Date.now();
    const marks: Array<[string, number]> = [];
    let lastMark = 0;
    const mark = (name: string): void => {
      const at = Date.now() - startedAt;
      marks.push([name, at - lastMark]);
      lastMark = at;
    };
    const attempt: LocalStart = {
      session, plugin, ptySessionId, spawnSize, spawnToken, isResuming, byPerson,
      forkFromProviderSessionId, initialPrompt, startedAt, marks, mark,
      tmuxEnabled: false,
      sessionpageHostLifecycleStarted: false,
      spawnAccepted: false,
    };
    try {
      const preparation = await this.prepareLocalStart(attempt);
      const launch = await this.preparePtyLaunch(attempt, preparation);
      const colorEnv = await getTerminalColorEnv();
      mark('terminal-color');
      spawnToken.assertCurrent();
      const { pty, hookSource, spawnEnv, spawnedAt, readHarnessSessionId } = this.spawnPreparedPty(
        attempt, preparation, launch, colorEnv
      );
      this.watchPtyExit(attempt, pty);
      if (!this.supervisor.acceptSpawn(ptySessionId, spawnToken, pty)) {
        this.discardRejectedPty(attempt, pty);
        if (attempt.sessionpageHostLifecycleStarted) {
          attempt.sessionpageHostLifecycleStarted = false;
          await notifyGuguPtySessionpageEnded(session.id);
        }
        return;
      }
      recordSessionProcess(session.id, {
        home: attempt.tmuxEnabled ? 'tmux' : 'host',
        start: launch.start,
        releaseTerminalFiles: launch.sessionpageOverride?.releaseTerminalFiles,
      });
      attempt.spawnAccepted = true;
      this.attachStartedPty(attempt, preparation, launch, {
        pty, hookSource, spawnEnv, spawnedAt, readHarnessSessionId,
      });
      if (attempt.admission) {
        // Local-session delivery is ready only once its roster identity has been bound.
        try {
          await this.registerSessionpageLocalSessionDelivery(session, ptySessionId, pty, attempt.admission);
        } catch (error) {
          this.discardUnboundPty(attempt, pty);
          throw error;
        }
      }
      this.deliverStartupTurn(attempt, preparation, pty);
    } catch (error) {
      const failedCurrentSpawn = this.failPtyStart(attempt, error);
      await attempt.releaseUnspawnedFiles?.().catch(cause => log.error('Failed to remove unspawned files', { cause }));
      let startupError = error;
      if (attempt.sessionpageHostLifecycleStarted) {
        attempt.sessionpageHostLifecycleStarted = false;
        try {
          await notifyGuguPtySessionpageEnded(session.id);
        } catch (teardownError) {
          startupError = new AggregateError(
            [error, teardownError],
            `Session-page session startup and teardown both failed for ${session.id}`
          );
        }
      }
      // stop() or a newer start generation can invalidate this token while the sessionpage hook is still
      // awaiting provider readiness. That rejection is the old generation finishing its requested stop,
      // not a conversation startup failure for the renderer to surface.
      // ⚠️ 例外只有一种,而且判据是这次启动**自己的**事实(#6183):stop() abort 了它的信号 = 用户
      // 取消了一次还没起来的启动。原因(卡在哪一步、等了多久)要交还给等这次启动的人,
      // ❌ 静默 return —— 真机实测那样界面会停在「正在启动会话…」永远转下去。状态由 stop 自己收口。
      if (!failedCurrentSpawn && !attempt.spawnAccepted) {
        if (spawnToken.signal.aborted) throw describeCancelledStart(startupError, startedAt, marks);
        return;
      }
      const staleReplacement =
        startupError instanceof LocalSessionGenerationStaleError
        && this.supervisor.isDesired(ptySessionId);
      if (!staleReplacement) emitSessionSpawnFailure(session, startupError);
      throw startupError;
    }
  }

  private async prepareLocalStart(attempt: LocalStart): Promise<LocalStartPreparation> {
    const { session, plugin, isResuming, mark } = attempt;
    attempt.tmuxEnabled = await this.resolveTmuxSetting();
    mark('tmux-setting');
    if (attempt.tmuxEnabled && process.platform !== 'win32') {
      await assertTmuxAvailable(this.ctx, `session ${session.id}`);
    }
    // A detached tmux attachment does not prove that its child process ended, so
    // onExit cannot validate identity there. The next start is the
    // fail-loud boundary: a fork lineage must never resume-last or start fresh.
    if (isResuming && session.forkedFrom) {
      resolveForkResumeCommandArgs(session);
    }
    const workspaceTrust = await workspaceTrustService.maybeAutoTrust({
      providerId: session.providerId,
      workspacePath: this.sessionPath,
      host: { kind: 'local', homedir: homedir() },
      force: isAutoApproveIntent(session),
      autoApprove: isAutoApproveIntent(session),
    });
    mark('workspace-trust');
    // 随 app 发的程序入口是应用级事实:终端腿的物化器(本次 spawn 前、同一进程里)要把中继的路径写进
    // 托管的全局 MCP 配置(Antigravity,#6335)。幂等,已有值不覆盖(打包产物或测试可以从外面钉死)。
    process.env[GUGU_MCP_STDIO_RELAY_ENTRY_ENV] ||= guguMcpStdioRelayEntryPath();
    const sessionpageHook = getEmdashPtySessionpageHook();
    assertSessionSurfaceDeclared({
      providerId: session.providerId,
      surface: 'tui',
      descriptor: plugin.capabilities.sessionBundle,
    });
    const hostOwnsEventModule = Boolean(
      sessionpageHook
      && (
        plugin.capabilities.sessionBundle.extension.kind === 'event-module'
        || plugin.capabilities.sessionBundle.sessionpage['tui']?.hostAdapter
          === 'opencode-serve-attach-v1'
      )
    );
    const agentSession = resolveAgentSessionCommandArgs(session, isResuming);

    // 这一家跑起来是什么样 —— 与聊天腿、登录、模型探针**同一个**算法(#5702)。
    // ❌ 别在这里另拼 `resolveAgentExecutable` 的入参、也❌ 别另拼一份 env:
    //    那正是「终端腿吃得到设置里的额外参数、聊天腿吃不到」的由来。
    const runContext = await resolveLocalAgentRunContext(session.providerId, {
      sessionId: session.id,
      cwd: this.sessionPath,
      role: 'tui',
      startRuntime: { signal: attempt.spawnToken.signal },
      shellProfile: this.shellProfile,
    });
    // 解析器对这一家可执行文件的诊断(没装 / 正在更新):harness 那一侧的事,原话给人看(#7103)。
    if (runContext.cli.kind === 'unresolved') throw new HarnessStartupError(runContext.cli.message);
    // The sandbox wraps the chat (ACP) leg only; a sandboxed session never becomes a terminal, and starts nothing if it does.
    if (await sessionSandboxed(session.id)) throw new HarnessStartupError(sessionHostCopy().sandbox.chatOnly);
    const executableCli = runContext.cli.path;
    mark('agent-executable');
    const compatibleRuntime = await this.probeStartupRuntime(attempt, executableCli, runContext);
    mark('runtime-compatible');
    // hook 在版本探针之后装:有的 hook 键只在某个 harness 版本之后才被认(HookSpec.sinceVersion),
    // 版本取自刚才对**这一次将要 spawn 的那个可执行文件**的探针,❌ 另探一次、❌ 默认按新版本写。
    // 写不写、写到哪由 descriptor 的 hooks.scope 决定(`session` 的家一个字节都不写,含 codex 那条
    // 会话级 `notify` 覆盖),❌ 这里不按 provider 名字另开例外。
    if (!hostOwnsEventModule) {
      await ensureHooksInstalled({
        providerId: session.providerId,
        sessionPath: this.sessionPath,
        harnessVersion: compatibleRuntime.harnessVersion,
      });
    }

    const startup = await this.prepareStartupPrompt(attempt, agentSession);
    const storageForkedProviderSessionId = await this.prepareStorageFork(attempt, runContext);
    // argv 上到底有没有续跑 flag:存档分叉之后是「续跑子会话」。
    const commandResuming = agentSession.isResuming || storageForkedProviderSessionId !== undefined;

    // #5331 台账:平台模型这一发从前是 sessionpage hook 的**参数表达式**,无法单独计时。
    const platformModelForSpawn = await sessionPlatformModel(session.id);
    mark('platform-model');
    // `@@@scripts-by-hand`: one that was there before starts by itself, when its page is there or a message comes; so does a
    // new one that an automation, an agent or an App made.
    const byItself = !attempt.byPerson && (isResuming || !!(session.automationRunId || session.spawnedBySessionId || session.spawnedByExtensionId));
    attempt.shellSetupHeld = !!this.shellSetup && byItself && await sandboxedAround(this.sessionPath) !== null;
    return {
      workspaceTrust, sessionpageHook, agentSession, runContext, executableCli, compatibleRuntime,
      ...startup, storageForkedProviderSessionId, commandResuming, platformModelForSpawn,
    };
  }

  private probeStartupRuntime(
    { session, plugin, spawnToken }: LocalStart,
    executableCli: string,
    runContext: AgentRunContext,
  ): Promise<RuntimeResolution> {
    // #6183 版本探针等进程退出,不设墙钟 ⇒ 这一步要看得见(会话页显示「正在检查 <引擎>」)、
    // 能取消(`stopSession` → supervisor abort 这次启动的信号 → 探针被收掉,原因写明等了多久)。
    events.emit(sessionStartStageChannel, {
      sessionId: session.id,
      stage: 'checking-executable',
      executable: executableCli,
      since: Date.now(),
    });
    return resolveSessionRuntimeCompatible({
      providerId: session.providerId,
      surface: 'tui',
      descriptor: plugin.capabilities.sessionBundle,
      executable: executableCli,
      versionLine: plugin.capabilities.hostDependency.versionLine,
      executionContext: this.ctx,
      runtimeExecutable: runContext.runtimeExecutable,
      // 经 node 起的家(pi)在 Windows 上要从 `.cmd` 壳读出 JS 入口再交给 node(#6390)。
      windowsShimReader: diskWindowsShimReader,
      signal: spawnToken.signal,
    }).finally(() => {
      events.emit(sessionStartStageChannel, { sessionId: session.id, stage: null });
    });
  }

  private async prepareStartupPrompt(attempt: LocalStart, agentSession: SessionCommandArgs) {
    const { session, plugin, initialPrompt, mark } = attempt;
    // 对话页「新建 Agent」的首句是**一条真的咕咕消息**(spec delivery-routing:聊天页新建 agent
    // 的人类首句对声明 startup channel 的非 Codex PTY provider 在 spawn 时消费 chat delivery
    // envelope,并以同一稳定 message id 写入聊天实体行)。所以在 buildCommand 之前先经宿主的
    // 注入器边界把 DM 开好、消息落库、标记已读,拿回同一份 route=chat 信封,再交给这一家自己的
    // 启动槽 —— ⇒ 模型收到的是启动那一刻的第一轮,聊天页有正常气泡,回复落回那条 DM。
    //
    // ⚠️ 信封只在 spawn 这一刻**临时构造**,❌ 不写进持久化的 `config.initialPrompt`
    //    (spec agent-create 原文);落库的一直是裸文本 + 稳定 message id。
    // ⚠️ 装了钩子却解析不出信封 ⇒ **抛**。❌ 不许悄悄退回裸文本:退回去那一轮会以「不是消息」
    //    的身份进模型,而用户在聊天页看到的仍是一条消息 —— 两边就此分叉,且不报错。
    // ⚠️ 这道闸必须**自己再判一次**「这一家真的吃启动 prompt 吗」,❌ 不能只信渲染进程当初的选路。
    //    反例是可达的:一条对话页会话建成时 provider 声明 `argv`(于是带上了 startupOrigin +
    //    initialMessageId),之后那一家的声明被改成 `keystroke`(本 PR 对 kimi 做的正是这种改动)——
    //    `restart-session.ts` 会原样保留 startupOrigin/initialMessageId 并重新给出 initialPrompt,
    //    于是 `planSystemBootstrap` 返回 `{ readyText: <信封> }`,**整个 route=chat 信封会被打进 pty**
    //    —— 正是本 PR 与 [[session-injection]]「禁止写 pty」要判死的那件事。
    //    ACP 腿早有对称的闸(main.ts:`initialMessageId && !startupOrigin` 即抛),PTY 腿补上。
    const chatPageFirstTurn = !agentSession.isResuming
      && (session.startupOrigin === 'chat-page' || Boolean(session.taskChatId))
      && Boolean(session.initialMessageId)
      && Boolean(initialPrompt?.trim());
    // 首句由宿主在就绪之后经 local-session 注入的家(`providerStartupTurnViaLocalSession`):那条注入就是
    // 这条腿平常收咕咕消息的那条路(对话页的后续消息同样是信封写进 pty),信封走它不是降级。
    const startupTurnViaLocalSession = providerStartupTurnViaLocalSession(
      plugin.capabilities.prompt,
      plugin.capabilities.sessionBundle.sessionpage['tui']?.messageTransport,
    );
    const renderEnvelope = chatPageFirstTurn ? await this.chatStartupEnvelope(attempt) : undefined;

    // Very large prompts (e.g. a full Linear issue + activity context) can blow
    // past OS argument limits and crash the underlying CLI. Spill them to a temp
    // markdown file and hand the agent a short pointer message instead (ENG-1546).
    // ⚠️ 对话页首轮只换**信封里的正文**:信封本身(「这是一条谁发来的咕咕消息」、消息 id)原样留着,
    //    聊天里那条消息也还是全文。
    if (!agentSession.isResuming && initialPrompt) {
      attempt.spill = await spillLargePrompt(initialPrompt, renderEnvelope);
    }
    mark('startup-envelope+spill');
    // A person's first line from the task page is a personal input, as each later line sent through sendMessage is,
    // and as the ACP leg's first turn is (enqueueCreationTurns): published to the owner's conversation with the
    // agent under the same input id, so the task is listed as soon as it starts. Only `session-page` starts carry a
    // person's line; automations and agent spawns do not, and an Agent card's first line lands as that card.
    if (isSessionAppPageFirstTurn(session, agentSession, initialPrompt)) {
      const context = await nativePublicationContext(session.id);
      if (context) queueNativeInput(context, session.id, creationMessageId(session, 0), new Date().toISOString(), db);
    }
    const effectiveInitialPrompt = attempt.spill?.prompt ?? initialPrompt;
    // 首句走 local-session 的家:❌ 不进启动参数,spawn 之后过了启动门再注入(见下面 `startupTurnText`)。
    const startupTurnText = !agentSession.isResuming && startupTurnViaLocalSession
      ? effectiveInitialPrompt
      : undefined;
    const bootstrap = planSystemBootstrap(
      agentSession.isResuming || startupTurnViaLocalSession ? undefined : effectiveInitialPrompt,
      plugin.capabilities.prompt.kind,
    );
    return { effectiveInitialPrompt, startupTurnText, bootstrap };
  }

  private chatStartupEnvelope({ session, plugin, initialPrompt }: LocalStart): ReturnType<EmdashPtyChatStartupEnvelope> {
    // 判据与新任务框锁「终端」那一头同一个函数(`providerTakesMessageStartupInPty`):框里给得出的,这里起得来。
    if (
      !providerTakesMessageStartupInPty(
        plugin.capabilities.prompt,
        plugin.capabilities.sessionBundle.sessionpage['tui']?.messageTransport,
      )
    ) {
      throw new Error(
        `chat-page first turn for ${session.id} carries a startup message id, but provider `
        + `${session.providerId} declares no argv/stdin startup channel `
        + `(prompt.kind=${plugin.capabilities.prompt.kind}) — refusing to keystroke the delivery envelope`
      );
    }
    const resolveChatStartupEnvelope = getEmdashPtyChatStartupEnvelope();
    if (!resolveChatStartupEnvelope) {
      throw new Error(
        `chat-page first turn for ${session.id} has no host envelope resolver installed`
      );
    }
    return resolveChatStartupEnvelope({
      sessionId: session.id,
      providerId: session.providerId,
      projectId: session.projectId,
      workspaceId: this.workspaceId,
      cwd: this.sessionPath,
      messageId: session.initialMessageId!,
      text: initialPrompt!,
      taskChatId: session.taskChatId,
    });
  }

  private async prepareStorageFork(attempt: LocalStart, runContext: AgentRunContext): Promise<string | undefined> {
    const { session, plugin, forkFromProviderSessionId, mark } = attempt;
    if (forkFromProviderSessionId && plugin.capabilities.sessions.childId === 'provider-minted') {
      // Claude mints the child id after the fork process starts and reports it with the first
      // prompt's hook. The intent records the source: a fork that exits before that prompt has no
      // child and is forked again from it (`unmintedForkSource`), and fork-capture can still bind a
      // child whose hook never reached the app.
      await recordProviderContinuationIntent({
        sessionPath: this.sessionPath,
        sessionId: session.id,
        sourceProviderSessionId: forkFromProviderSessionId,
      });
    }

    // 分叉由这一家在**自己的存档**上做(命令行上没有分叉参数的家,Antigravity `agy`,见
    // `ISessionsBehavior.forkSessionInStorage`):先复制出子会话、记成这条会话的原生 id,
    // 再按普通续跑(`resumeFlag <子 id>`)起进程 —— argv 上从头到尾不出现来源 id。
    // 首启失败后重试时子会话已经复制过(原生 id 已是它),❌ 再复制一份。
    let storageForkedProviderSessionId: string | undefined;
    const storageFork = plugin.behavior?.sessions?.forkSessionInStorage;
    if (forkFromProviderSessionId && storageFork) {
      const current = session.providerSessionId;
      if (current && current !== forkFromProviderSessionId && current !== session.id) {
        storageForkedProviderSessionId = current;
      } else {
        const forked = await storageFork({
          sourceProviderSessionId: forkFromProviderSessionId,
          cwd: this.sessionPath,
          // 与 spawn 同一份配置根(`GEMINI_HOME` 这类),存档跟着它挪。
          env: { ...runContext.env, ...runContext.configRootEnv },
          homeDir: homedir(),
        });
        const persisted = await setProviderSessionId(session.id, forked.providerSessionId);
        if (!persisted.success) {
          throw new Error(
            `failed to persist forked provider session id for ${session.id}: ${persisted.error.type}`
          );
        }
        session.providerSessionId = forked.providerSessionId;
        storageForkedProviderSessionId = forked.providerSessionId;
        if (session.forkedFrom?.sessionId) {
          await recordRuntimeForkOwnership({
            runtimeSessionId: session.id,
            sourceSessionId: session.forkedFrom.sessionId,
            provider: session.providerId,
            providerSessionId: forked.providerSessionId,
            workspaceId: this.workspaceId,
            cwd: this.sessionPath,
          });
        }
      }
      mark('storage-fork');
    }
    return storageForkedProviderSessionId;
  }

  private async preparePtyLaunch(attempt: LocalStart, preparation: LocalStartPreparation): Promise<PtyLaunch> {
    const { session, ptySessionId, tmuxEnabled, mark } = attempt;
    const { agentSession, sessionpageHook } = preparation;
    // Keep the recorded effort for the command and let the host narrow it when arming the platform model. A custom
    // model's is narrowed here: the command and a resumed thread's settings pass this value on as written.
    const launchEffort = session.customModel && session.effort
      ? await (await import('@main/core/agents/custom-models')).customModelArmedEffort(session.providerId, session.customModel, session.effort) ?? undefined
      : session.effort;
    const permissionMode = resolveSessionPermissionMode(session);
    if (permissionMode === 'ai-review') await this.ensureAiReviewAvailable(attempt, preparation);
    let agentCommand = this.buildTuiCommand(attempt, preparation, { launchEffort, permissionMode });
    // @@@sessionpage TASKPAGE-FUSION — session-page codex DIVERT (spec ④ native TUI + ⑧ control-channel
    // delivery). For a codex conversation, the gugu host starts a `codex app-server` (+ gugu MCP) and
    // returns `codex --remote <endpoint> resume <tid>`, so the visible TUI and the delivery channel
    // (Unix socket or Windows loopback WebSocket) are the SAME codex session (delivery never writes the pty). ?.()-guarded: hook unset or a
    // non-codex provider → null → the original buildCommand argv spawns unchanged (no regression).
    if (process.env.GUGU_DEBUG_AUTONOMY === '1') {
      autonomyDebugLogger.warn('durable session entering PTY hook', {
        sessionId: session.id,
        type: session.runtime,
        permissionMode: session.permissionMode,
        isResuming: agentSession.isResuming,
      });
    }
    // 接回还是新起,在钩子之前定下来:钩子要据此决定做不做新起才做的事(物化能力、重签平台票……)。
    // 与 tmux 启动行里 `has-session || new-session` 是同一个判据;tmux 调用失败就抛,❌ 当成「不在」去新起。
    const tmuxSessionName = tmuxEnabled ? makeTmuxSessionName(ptySessionId) : undefined;
    const start: 'fresh' | 'reattach' =
      tmuxEnabled && sessionsAliveInTmux(await listTmuxSessionNames(this.ctx)).has(session.id) ? 'reattach' : 'fresh';
    const sessionpageOverride = await sessionpageHook?.(this.sessionpageStartRequest(attempt, preparation, {
      start, agentCommand, launchEffort, permissionMode,
    }));
    if (start === 'fresh') attempt.releaseUnspawnedFiles = sessionpageOverride?.releaseTerminalFiles;
    mark('sessionpage-host');
    attempt.sessionpageHostLifecycleStarted = sessionpageHook !== null;
    // @@@2503 宿主 override 的 env **单独持有**,在 spawn env 的最后一层才合并(见下面 spawnLocalPty)。
    // 它从前并进 agentCommand.env,于是排在 customEnv(provider 设置里用户自己存的 env)和任务级
    // sessionEnvVars 前面 —— 一个老 BYOK 用户在 provider 设置里存过 ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL,
    // 平台会话就会实跑他自己的 Key,而界面上写着咕咕的模型。这层 env 是宿主的注入(平台中转、能力包、
    // rendezvous 通道),不是用户偏好,必须压过用户偏好。
    const sessionpageEnv = sessionpageOverride?.env ?? {};
    if (sessionpageOverride) {
      agentCommand = {
        ...agentCommand,
        command: sessionpageOverride.command,
        args: sessionpageOverride.args,
      };
    }
    return { agentCommand, sessionpageOverride, sessionpageEnv, tmuxSessionName, start };
  }

  private async ensureAiReviewAvailable(attempt: LocalStart, preparation: LocalStartPreparation): Promise<void> {
    const { session, plugin } = attempt;
    const { platformModelForSpawn, runContext } = preparation;
    const { probeHarnessModelCatalog } = await import('@main/core/agents/harness-model-catalog');
    const route = modelRoute.of(platformModelForSpawn);
    const catalog = await probeHarnessModelCatalog(session.providerId, 'tui',
      route !== 'platform' && !runContext.customModel ? runtimeModelId(session.model) : undefined);
    const available = runContext.autoReviewAllowed !== false && catalogAllowsAutoReview(plugin.capabilities.autoApprove.modes,
      { ...catalog, cliVersion: runContext.cliVersion },
      route === 'platform' ? 'platform' : route === 'own' ? runContext.customModel ? 'custom' : 'own' : 'unknown',
      platformModelForSpawn?.modelId ?? runtimeModelId(session.model) ?? (catalog.kind === 'ready' ? catalog.selected : null),
      // A gateway session's reviewer was resolved with its run context; that verdict replaces the main-model name rule.
      runContext.autoReviewAllowed !== undefined ? { ok: runContext.autoReviewAllowed } : undefined);
    if (!available) throw new Error('AI review is unavailable for this session executable and model');
  }

  private buildTuiCommand(
    { session, plugin, forkFromProviderSessionId }: LocalStart,
    preparation: LocalStartPreparation,
    { launchEffort, permissionMode }: {
      launchEffort: Session['effort'];
      permissionMode: ReturnType<typeof resolveSessionPermissionMode>;
    },
  ): AgentCommand {
    const {
      agentSession, executableCli, runContext, bootstrap, storageForkedProviderSessionId,
      commandResuming, compatibleRuntime, workspaceTrust, platformModelForSpawn,
    } = preparation;
    const model = runtimeModelId(session.model);
    let agentCommand = plugin.behavior.prompt!.buildCommand({
      cli: executableCli,
      extraArgs: runContext.extraArgs,
      // 档位与界面、聊天面板腿同一个答案,恒显式递到 argv:没有档位的记录(导入的)按编辑档再传。
      // ❌ 缺席就不传 —— 不加旗标不是任何一档,是 harness 自己挑(#7366)。
      permissionMode,
      initialPrompt: bootstrap.commandText,
      cliSessionId: agentSession.cliSessionId,
      providerSessionId: session.providerSessionId ?? undefined,
      forkFromProviderSessionId: storageForkedProviderSessionId ? undefined : forkFromProviderSessionId,
      isResuming: commandResuming,
      model: model ?? '',
      ownAccount: modelRoute.of(platformModelForSpawn) === 'own' && !runContext.customModel,
      effort: launchEffort ?? '',
      harnessVersion: compatibleRuntime.harnessVersion,
      fastMode: session.fastMode === true,
    });
    agentCommand = applySessionRuntimeCommand(agentCommand, {
      harnessExecutable: compatibleRuntime.executable,
      runtimeExecutable: compatibleRuntime.runtimeExecutable,
    });
    // 工作区信任走 argv 的家(`trust.channel = 'runtime-argv'`,mimocode 的 `--trust`)在这里
    // 追加到命令行尾部。追加要在 sessionpage hook 之前:各 host adapter 都以 baseArgs 为底,
    // 这样信任旗标在 divert / append 两种路径上都随行。没有的家是空数组。
    if (workspaceTrust.args.length > 0) {
      agentCommand = { ...agentCommand, args: [...agentCommand.args, ...workspaceTrust.args] };
    }
    // 关自更新走 argv 的家(`selfUpdate.kind = 'session-argv'`,#6186)同样追加在这里;env 那一种已在
    // runContext 里。整条替换 argv 的宿主(codex `--remote`)在自己的 argv 里读同一份声明。
    const selfUpdateArgs = harnessSelfUpdateLaunch(plugin.capabilities.sessionBundle).args;
    if (selfUpdateArgs.length > 0) {
      agentCommand = { ...agentCommand, args: [...agentCommand.args, ...selfUpdateArgs] };
    }
    // spec hook-status-derivation:记下这条 argv 上到底有没有 auto-approve flag。
    // 这是「一条 permission 通知算不算阻塞在人」唯一的判据来源 —— ❌ 别在下游按会话配置
    // 再推一遍那个决定,resume 跳过 flag / harness 没声明 flag 时两者会分叉。
    setSessionAutoApproved(session.id, agentCommand.autoApproved === true);
    return agentCommand;
  }

  private sessionpageStartRequest(
    { session, forkFromProviderSessionId, ptySessionId, tmuxEnabled, spawnToken }: LocalStart,
    preparation: LocalStartPreparation,
    launch: {
      start: PtyLaunch['start'];
      agentCommand: AgentCommand;
      launchEffort: Session['effort'];
      permissionMode: ReturnType<typeof resolveSessionPermissionMode>;
    },
  ): EmdashPtySessionpageStartInfo {
    const { agentSession, effectiveInitialPrompt, commandResuming, runContext, platformModelForSpawn } = preparation;
    const { start, agentCommand, launchEffort, permissionMode } = launch;
    return {
        sessionId: session.id,
        assertCurrentStart: spawnToken.assertCurrent,
        start,
        providerId: session.providerId,
        cwd: this.sessionPath,
        projectId: session.projectId,
        workspaceId: this.workspaceId,
        initialPrompt: agentSession.isResuming ? undefined : effectiveInitialPrompt,
        forkFromProviderSessionId,
        resumeProviderSessionId: agentSession.isResuming
          ? session.providerSessionId
          : undefined,
        // 换计费路的重开留下的分叉待办,只在它仍指着要续的这条时成立(见 session-config 同名字段)。
        ...(agentSession.isResuming && session.providerSessionId
          && session.forkOnStartProviderSessionId === session.providerSessionId
          ? { forkKeepsAgent: true }
          : {}),
        // #6264 TUI 住在 tmux 里 ⇒ 宿主把它的推理后台也放进 tmux(同名配对),活过宿主进程重启。
        ...(tmuxEnabled && process.platform !== 'win32'
          ? { tmuxSessionName: makeTmuxSessionName(ptySessionId) }
          : {}),
        onHarnessTitle: (title) => {
          void applyHarnessTitle(session.id, title).catch((error: unknown) => {
            log.warn('LocalSession: failed to apply the harness session title', {
              sessionId: session.id,
              error: String(error),
            });
          });
        },
        onProviderModel: (modelId, source) => {
          void recordReportedSessionModel(session.id, modelId, source).catch((error: unknown) => {
            log.error('LocalSession: failed to record the native session model', { sessionId: session.id, error: String(error) });
          });
        },
        onProviderSessionId: async (providerSessionId) => {
          const result = await setProviderSessionId(session.id, providerSessionId);
          if (!result.success) {
            throw new Error(
              `failed to persist provider session id for ${session.id}: ${result.error.type}`
            );
          }
          session.providerSessionId = providerSessionId;
          if (forkFromProviderSessionId && session.forkedFrom?.sessionId) {
            await recordRuntimeForkOwnership({
              runtimeSessionId: session.id,
              sourceSessionId: session.forkedFrom.sessionId,
              provider: session.providerId,
              providerSessionId,
              workspaceId: this.workspaceId,
              cwd: this.sessionPath,
            });
          }
        },
        baseCommand: agentCommand.command,
        baseArgs: agentCommand.args,
        // argv 里到底有没有续跑 flag —— 宿主要在它上面追加参数时必须知道。
        // ❌ 别让宿主从 resumeProviderSessionId 反推:名单外的家在「要续跑但还没拿到
        //    引擎自己的 session id」时,resumeProviderSessionId 是空的而 argv 已带 `-C`。
        //    存档分叉也是这个形状:生命周期仍是 fork(`forkFromProviderSessionId` 照递),argv 却是续跑子会话。
        isResuming: commandResuming,
        // A diverting host replaces the argv wholesale, so the user's picks have to travel separately —
        // otherwise the composer's model / effort controls silently do nothing on that path.
        model: runtimeModelId(session.model),
        effort: launchEffort ?? undefined,
        fastMode: session.fastMode === true,
        userSettingsProvided: (runContext.extraArgs ?? []).some((arg) => arg === '--settings' || arg.startsWith('--settings=')),
        permissionMode,
        // @@@2503 composer 选的模型来源(平台 / harness),按会话记的那条。存量会话没有记录 →
        // undefined,宿主照旧回退 agent 级配置。
        platformModel: platformModelForSpawn,
        // spec `mcp-session-toggle`:原样递,`[]` 也递 —— 归一成 undefined 会让
        // 「决定过、一台没关」与「从没碰过」同形。
        mcpDisabledServers: session.mcpDisabledServers,
    };
  }

  private spawnPreparedPty(
    attempt: LocalStart,
    preparation: LocalStartPreparation,
    launch: PtyLaunch,
    colorEnv: Awaited<ReturnType<typeof getTerminalColorEnv>>,
  ) {
    const {
      session, ptySessionId, spawnSize, tmuxEnabled, forkFromProviderSessionId, mark, startedAt, marks,
    } = attempt;
    const { agentSession, runContext, compatibleRuntime, storageForkedProviderSessionId, workspaceTrust } = preparation;
    const { agentCommand, sessionpageOverride, sessionpageEnv, tmuxSessionName, start } = launch;
    const resolved = resolveLocalPtySpawn({
      platform: process.platform,
      env: process.env,
      // 跳过的 Windows 壳里 `%PATH%` 等按 agent 真正拿到的那份展开(见 resolveLocalPtySpawn 的 childEnv)。
      childEnv: composeAgentSpawnEnv(runContext, { providerEnv: agentCommand.env, hostInjections: [this.sessionEnvVars] }),
      intent: {
        kind: 'run-command',
        cwd: this.sessionPath,
        command: { kind: 'argv', command: agentCommand.command, args: agentCommand.args },
        shellProfile: this.shellProfile,
        shellSetup: attempt.shellSetupHeld ? undefined : this.shellSetup,
        tmuxEnabled,
        tmuxSessionName,
        attachOnly: start === 'reattach',
        showEnd: true,
      },
    });

    logLocalPtySpawnWarnings('LocalSessionProvider', resolved.warnings, {
      sessionId: session.id,
      ptySessionId,
    });

    const ptyId = makePtyId(session.providerId, session.id);
    // Re-attaching to a live tmux session does not start an agent, so it must hand that PTY the
    // credentials the running agent already holds instead of minting ones it will never read.
    // #6264 After a host-process restart the map is empty, but the agent in tmux still holds the credentials
    // the previous process minted: the hook server kept them (hook-sources.json) and hands them back once.
    const hookSource = (tmuxEnabled
      ? this.hookSourcesByPtySession.get(ptySessionId) ?? agentHookService.takeRestoredSource(ptySessionId)
      : undefined)
      ?? agentHookService.createSource(ptyId, compatibleRuntime.harnessVersion);
    attempt.hookSource = hookSource;
    attempt.admission = this.openLocalSessionAdmission(attempt, preparation, hookSource);
    const port = agentHookService.getPort();
    const token = hookSource.token;
    // This start's `session` carries the native id this spawn reported: a fork mints a child id, and a provider that
    // learns its id only after spawn reports it the same way.
    const currentHookSourceId = hookSource.id;
    // 这一发 harness 的会话 id(会话在场文件按它找):续跑 / 存档分叉起的就是 argv 上那个 id;
    // fork 的子 id 由 harness 自己铸,等 hook 报上来 —— ❌ 用源会话的 id,那会找到源会话活着的那份文件。
    let harnessSessionId = storageForkedProviderSessionId
      ?? (forkFromProviderSessionId ? undefined : agentSession.cliSessionId);
    attempt.stopTrackingProviderSession = agentHookService.on('agent:session', (event) => {
      if (event.sessionId === session.id && event.sourceId === currentHookSourceId) {
        session.providerSessionId = event.providerSessionId;
        harnessSessionId = event.providerSessionId;
      }
    });
    mark('spawn-prepared');
    log.info('LocalSessionProvider:start stages', {
      sessionId: session.id,
      providerId: session.providerId,
      totalMs: Date.now() - startedAt,
      steps: Object.fromEntries(marks),
    });
    const spawnedAt = Date.now();
    // 叠放顺序全产品**只有一处**(#5702):底座 env(白名单 + 平台补偿 + 用户设置里的 env)
    // → 这一家自己的命令 env → 独立配置根 → 每次调用才有的宿主注入。
    // ❌ 别在这里重排 —— 从前终端腿与聊天腿各排各的,同一个变量两条腿能给出不同的值。
    const spawnEnv = composeAgentSpawnEnv(runContext, {
      providerEnv: agentCommand.env,
      hostInjections: [
        // 钩子端口/令牌按会话各不相同,所以它是注入而不是身份的一部分。
        buildAgentHookEnv(port > 0 ? { port, ptyId, token } : undefined),
        // 工作区信任走 env 的家(`trust.channel = 'runtime-env'`,claude)在这里带上它那几个变量。
        workspaceTrust.env,
        colorEnv,
        this.sessionEnvVars,
        // 最后一层:宿主的注入压过用户自定义 env(见上面 sessionpageEnv 的说明)。没有 override 时是空对象。
        sessionpageEnv,
        // 不经 Windows 壳直接起时,壳原本会设的变量(它的 SET 在一切之后执行)。
        resolved.env,
      ],
    });
    const pty = spawnLocalPty({
      id: ptySessionId,
      command: resolved.command,
      args: resolved.args,
      cwd: resolved.cwd,
      env: spawnEnv,
      cols: spawnSize.cols,
      rows: spawnSize.rows,
    });
    attempt.releaseUnspawnedFiles = undefined;
    const releaseTerminalFiles = sessionpageOverride?.releaseTerminalFiles;
    // For a direct launch only PTY exit proves death, not kill() or an invalidated supervisor token.
    if (!tmuxEnabled && releaseTerminalFiles) pty.onExit(() => {
      void releaseTerminalFiles().catch(error => log.error('Failed to remove terminal files', { error }));
    });
    // 宿主说「这条会话还没就绪」⇒ 门开之前写进这条 pty 的一切都等着(首句、排队的消息、用户刚发的)。
    // ⚠️ 只在这一发真的起了引擎时挂:tmux 重连只是接回一个早已就绪的会话,等不到第二次就绪信号;
    //    开了 tmux 的**首次**启动照样新起引擎,照样要等。
    if (sessionpageOverride?.startupGate && start === 'fresh') {
      setPtyStartupGate(pty, sessionpageOverride.startupGate);
    }
    return { pty, hookSource, spawnEnv, spawnedAt, readHarnessSessionId: () => harnessSessionId };
  }

  private openLocalSessionAdmission(
    { session, plugin, forkFromProviderSessionId }: LocalStart,
    { agentSession, storageForkedProviderSessionId, effectiveInitialPrompt }: LocalStartPreparation,
    hookSource: HookSource,
  ): LocalSessionAdmission | undefined {
    if (plugin.capabilities.sessionBundle.sessionpage['tui']?.messageTransport === 'local-session') {
      return new LocalSessionAdmission(
        session.id,
        hookSource.id,
        // The same fact the resume argv is built from: a fork mints a new child id, so only a
        // plain resume has a native session this spawn is required to come back on — or a storage
        // fork, whose child id was minted before spawn and is exactly what the argv resumes.
        (agentSession.isResuming && !forkFromProviderSessionId) || storageForkedProviderSessionId
          ? session.providerSessionId
          : undefined,
        firstTurnReportedByStart(session.providerId, agentSession.isResuming, effectiveInitialPrompt),
      );
    }
    return undefined;
  }

  private releaseStartupHookSource({ session, hookSource, ptySessionId, tmuxEnabled }: LocalStart): void {
    if (!hookSource) return;
    const registered = this.hookSourcesByPtySession.get(ptySessionId);
    if (registered !== hookSource) {
      // Never registered (this spawn was rejected) or already superseded: nothing else is using
      // these credentials, and the agent that held them is gone.
      hookSource.dispose();
      return;
    }
    // Under tmux the agent outlives the PTY that attached to it, so its credentials are revoked by
    // stopSession — the call that actually kills that session. Read the session's process fact, not
    // this spawn's closure: the setting can differ between two generations of one session.
    if ((sessionProcess(session.id)?.home ?? (tmuxEnabled ? 'tmux' : 'host')) === 'tmux') return;
    this.hookSourcesByPtySession.delete(ptySessionId);
    hookSource.dispose();
  }

  private watchPtyExit(attempt: LocalStart, pty: Pty): void {
    const { session, ptySessionId, tmuxEnabled, forkFromProviderSessionId } = attempt;
    const resumeProviderSessionId = session.providerSessionId;
    pty.onExit((info) => {
      attempt.stopPresence?.();
      attempt.stopFirstTurnWatch?.();
      this.releaseStartupHookSource(attempt);
      attempt.admission?.dispose();
      attempt.stopTrackingProviderSession?.();
      attempt.stopTrackingProviderSession = undefined;
      // The spilled context file is only needed while this process runs.
      void attempt.spill?.cleanup();
      const decision = this.supervisor.handleExit(ptySessionId, pty);
      if (decision.kind === 'stale') return;
      // Keep the offline binding so delivery stays pending until the next engine binds it.
      this.restoreDeliveryAfterPtyLoss(attempt);
      const sessionTmux = (sessionProcess(session.id)?.home ?? (tmuxEnabled ? 'tmux' : 'host')) === 'tmux';

      ptySessionRegistry.unregister(ptySessionId, { pty, exitInfo: info });
      this.ptysBySession.delete(ptySessionId);
      if (decision.kind === 'stopped') return;
      // 不在 tmux 里:pty 没了就是进程没了。
      if (!sessionTmux) forgetSessionProcess(session.id);
      if (forkFromProviderSessionId && !sessionTmux && this.stopIfForkChildIsMissing(attempt, forkFromProviderSessionId, info)) {
        return;
      }

      // A detached tmux client tells us nothing about whether its engine is still running.
      const settleEngineGone = () => this.settleExitedEngine(attempt, info, resumeProviderSessionId);
      if (sessionTmux) {
        this.inspectDetachedTmuxEngine(attempt, settleEngineGone);
        return;
      }
      settleEngineGone();
    });
  }

  private restoreDeliveryAfterPtyLoss({ session, plugin }: LocalStart): void {
    if (plugin.capabilities.sessionBundle.sessionpage['tui']?.messageTransport === 'local-session') {
      replaceLiveWithOfflineForSession(session.id);
    } else {
      unregisterLocalSessionDelivery(session.id);
    }
  }

  private stopIfForkChildIsMissing({ session, ptySessionId }: LocalStart, forkFromProviderSessionId: string, info: PtyExitInfo): boolean {
    try {
      resolveForkResumeCommandArgs(session, forkFromProviderSessionId);
    } catch (error) {
      this.supervisor.stop(ptySessionId);
      notifySessionpageEndedFromExit(session.id);
      // Shown where a failed spawn is, like a crash: nothing can resume this fork.
      emitSessionSpawnFailure(session, error);
      engineExited(session.id, info, error instanceof Error ? error : new Error(String(error)));
      return true;
    }
    return false;
  }

  /** Life decides what an ended engine means (rest, start again, or a failed start): nothing restarts here. */
  private settleExitedEngine(attempt: LocalStart, info: PtyExitInfo, resumeProviderSessionId: Session['providerSessionId']): void {
    const { session, ptySessionId } = attempt;
    this.supervisor.stop(ptySessionId);
    // @@@exit-settles-in-process (#6380) —— 进程真的没了,harness 不会再打回任何一条 hook 边沿 ⇒ 这一轮在不在跑
    // 交给唯一的写入者落 idle,与 stopSession 同一条进程内调用。
    void agentStatusWriter.settleSessionExited({ sessionId: session.id }).catch((error: unknown) => {
      log.error('LocalSessionProvider: agent exited but its status could not be settled', { sessionId: session.id, error: String(error) });
    });
    // @@@2503 Every ended engine tears its session-page side down, or its platform credential stays renewed forever.
    notifySessionpageEndedFromExit(session.id);
    if (!isUnexpectedPtyExit(info)) {
      engineExited(session.id, info, new Error(`The agent process exited (${info.signal !== undefined ? `signal ${String(info.signal)}` : `exit code ${info.exitCode ?? 'unknown'}`})`));
      return;
    }
    // A crash is shown where a failed spawn is, whether Life starts it again or rests it, and the open task page
    // gets the failure with its retry (its start already answered at the channel stage, before this exit).
    const failure = describeStartupExit(info, attempt, resumeProviderSessionId);
    emitSessionSpawnFailure(session, failure);
    events.emit(sessionDeliveryFailedChannel, { sessionId: session.id, projectId: session.projectId, message: failure.message });
    engineExited(session.id, info, failure);
  }

  private inspectDetachedTmuxEngine(attempt: LocalStart, settleEngineGone: () => void): void {
    const { session, ptySessionId } = attempt;
    // 退出的只是 attach 到 tmux 的那个 client;引擎在不在问 tmux(与接回同一个判据)。还在 = 只是断开,
    // 不 teardown;不在了 = 引擎死了(被杀、崩了、自己退了),与不在 tmux 里的退出走同一段。
    // 判定期间这条会话换了一代(重开、被停)就不再替旧的一代做决定。
    const exited = sessionProcess(session.id);
    void listTmuxSessionNames(this.ctx).then(
      (names) => {
        if (sessionProcess(session.id) !== exited || sessionsAliveInTmux(names).has(session.id)) return;
        forgetSessionProcess(session.id);
        void exited?.releaseTerminalFiles?.().catch(error => log.error('Failed to remove terminal files', { error }));
        // 它的 hook 凭据随它一起失效(在 tmux 里时 releaseStartupHookSource 为它留着)。
        const { hookSource } = attempt;
        if (hookSource && this.hookSourcesByPtySession.get(ptySessionId) === hookSource) {
          this.hookSourcesByPtySession.delete(ptySessionId);
          hookSource.dispose();
        }
        settleEngineGone();
      },
      (error: unknown) => {
        log.error('LocalSessionProvider: tmux attach exited and tmux cannot be read; engine state unknown', {
          sessionId: session.id,
          error: String(error),
        });
      },
    );
  }

  private discardRejectedPty(attempt: LocalStart, pty: Pty): void {
    const { session, plugin, ptySessionId } = attempt;
    this.releaseStartupHookSource(attempt);
    attempt.admission?.dispose();
    if (plugin.capabilities.sessionBundle.sessionpage['tui']?.messageTransport !== 'local-session') {
      unregisterLocalSessionDelivery(session.id);
    }
    // A rejected token never owned a delivery binding. In particular, an old spawn can return here
    // after stop()+start() has installed a replacement generation for the same conversation. Do not
    // demote that replacement's live owner to offline; the generation that owns the binding performs
    // its own exit/startup transition.
    attempt.stopTrackingProviderSession?.();
    attempt.stopTrackingProviderSession = undefined;
    try {
      pty.kill();
    } catch {}
    if (ptySessionRegistry.get(ptySessionId) === pty) {
      ptySessionRegistry.unregister(ptySessionId);
    }
  }

  private attachStartedPty(
    attempt: LocalStart,
    preparation: LocalStartPreparation,
    { start }: PtyLaunch,
    { pty, hookSource, spawnEnv, spawnedAt, readHarnessSessionId }: ReturnType<LocalSessionProvider['spawnPreparedPty']>,
  ): void {
    const { session, plugin, ptySessionId, spawnSize, tmuxEnabled } = attempt;
    const { compatibleRuntime } = preparation;
    ptySessionRegistry.register(ptySessionId, pty, {
      size: spawnSize,
      onProviderReviewGate: (gate) => {
        agentStatusWriter.reportProviderReviewGate({
          sessionId: session.id,
          projectId: session.projectId,
          gate,
        });
      },
      onProviderBlocker: (blocker) => {
        agentStatusWriter.reportProviderBlocker({
          sessionId: session.id,
          projectId: session.projectId,
          blocker,
        });
      },
      metadata: {
        providerId: session.providerId,
        ...(start === 'reattach' ? {} : { agentStartedAt: spawnedAt }),
      },
    });
    attempt.stopPresence = startPresenceInterrupt({
      start,
      reading: agentStatusWriter.currentReading(session.id)
        ?? (session.agentStatus ? { status: session.agentStatus, detail: session.agentStatusDetail ?? null } : null),
      plugin,
      harnessVersion: compatibleRuntime.harnessVersion,
      spawnEnv,
      harnessSessionId: readHarnessSessionId,
      sessionId: session.id,
      projectId: session.projectId,
      providerId: session.providerId,
    });
    this.watchStartupTurn(attempt, preparation, pty, hookSource);
    // Registered only now: a rejected spawn must not displace the live generation's entry, which
    // is the only handle stopSession has for revoking its credentials.
    this.hookSourcesByPtySession.set(ptySessionId, hookSource);
    // Under tmux the agent outlives this host process too (upgrade, crash): keep its credentials on disk (#6264).
    if (tmuxEnabled) hookSource.keepAcrossRestart(ptySessionId);
    this.ptysBySession.set(ptySessionId, pty);
  }

  private watchStartupTurn(
    attempt: LocalStart,
    { agentSession, effectiveInitialPrompt, compatibleRuntime }: LocalStartPreparation,
    pty: Pty,
    hookSource: HookSource,
  ): void {
    const { session, plugin, ptySessionId } = attempt;
    // 带着首句起的、这一家报得出回合开始:首句一进去就该有 hook 回来。一条都没有 ⇒ 屏上最后几行进日志、在会话页说出来
    // (owner 10-28 e4e174ec:没接住首句,事后只剩「找不到会话记录」)。
    if (firstTurnReportedByStart(session.providerId, agentSession.isResuming, effectiveInitialPrompt)) {
      const sourceId = hookSource.id;
      attempt.stopFirstTurnWatch = watchFirstTurnTaken({
        // 只认 harness 自己打回来的 hook:宿主替终端腿发的回合边沿也走 agent:event、带同一个 sourceId,那不算它接住了首句。
        onHook: (heard) => agentHookService.on('agent:hook', (hook) => { if (hook.sourceId === sourceId) heard(); }),
        // 退出时注册表先撤掉这一条(onExit):还挂着同一个 pty = 它还在。
        alive: () => ptySessionRegistry.get(ptySessionId) === pty,
        screenText: () => ptySessionRegistry.screenText(ptySessionId, SCREEN_LINES),
        report: ({ lines, alive }) => {
          log.error('LocalSessionProvider: the terminal harness did not take the first message', {
            sessionId: session.id,
            providerId: session.providerId,
            harnessVersion: compatibleRuntime.harnessVersion,
            alive,
            screen: lines,
          });
          events.emit(sessionDeliveryFailedChannel, {
            sessionId: session.id,
            projectId: session.projectId,
            message: firstTurnNotTakenMessage(plugin.metadata.name, lines),
          });
        },
      });
    }
  }

  private discardUnboundPty({ session, ptySessionId }: LocalStart, pty: Pty): void {
    if (this.ptysBySession.get(ptySessionId) === pty) {
      this.supervisor.stop(ptySessionId);
      this.ptysBySession.delete(ptySessionId);
      ptySessionRegistry.unregister(ptySessionId, { pty });
      replaceLiveWithOfflineForSession(session.id);
      try {
        pty.kill();
      } catch (killError) {
        log.warn('LocalSessionProvider: failed to stop unbound local-session PTY', {
          sessionId: session.id,
          error: String(killError),
        });
      }
    }
  }

  private deliverStartupTurn(
    { session }: LocalStart,
    { startupTurnText, bootstrap }: LocalStartPreparation,
    pty: Pty,
  ): void {
    if (startupTurnText) {
      // 与这条会话之后的每一条消息同一条路(local-session 注入),过同一道启动门。
      const startupMessageId = session.initialMessageId ?? randomUUID();
      void injectSessionMessageWhenReady({
        pty,
        session,
        message: { id: startupMessageId, text: startupTurnText },
      }).then(
        (result) => {
          if (result.status !== 'accepted') {
            log.warn('LocalSessionProvider: startup turn not delivered before the PTY exited', {
              sessionId: session.id,
              providerId: session.providerId,
            });
          }
        },
        (error: unknown) => {
          log.error('LocalSessionProvider: startup turn delivery failed', {
            sessionId: session.id,
            providerId: session.providerId,
            error: String(error),
          });
        },
      );
    }
    if (bootstrap.readyText) {
      void injectSystemBootstrapWhenReady({
        pty,
        session,
        text: bootstrap.readyText,
      });
    }
  }

  private failPtyStart(attempt: LocalStart, error: unknown): boolean {
    const { ptySessionId, spawnToken } = attempt;
    this.releaseStartupHookSource(attempt);
    attempt.admission?.dispose(error instanceof Error ? error : new Error(String(error)));
    attempt.stopTrackingProviderSession?.();
    // No PTY was created (or its onExit never fired), so clean up the temp file here.
    void attempt.spill?.cleanup();
    const failedCurrentSpawn = this.supervisor.failSpawn(ptySessionId, spawnToken);
    // A superseded terminal can only roll back its own documents, never tear down the new host by id.
    if (!failedCurrentSpawn && attempt.releaseUnspawnedFiles) attempt.sessionpageHostLifecycleStarted = false;
    if (!this.ptysBySession.has(ptySessionId)) this.restoreDeliveryAfterPtyLoss(attempt);
    return failedCurrentSpawn;
  }

  private async registerSessionpageLocalSessionDelivery(
    session: LifecycleSession,
    ptySessionId: string,
    pty: Pty,
    admission: LocalSessionAdmission,
  ): Promise<void> {
    for (let attempt = 0; attempt < ROSTER_BINDING_ATTEMPTS; attempt += 1) {
      if (this.ptysBySession.get(ptySessionId) !== pty) {
        throw new LocalSessionGenerationStaleError(
          `session-page local-session PTY became stale before identity binding for ${session.id}`,
        );
      }
      const agent = await localAgentForSession(session.id, process.env);
      if (agent?.gugu_user_id) {
        if (this.ptysBySession.get(ptySessionId) !== pty) {
          throw new LocalSessionGenerationStaleError(
            `session-page local-session PTY became stale before identity binding for ${session.id}`,
          );
        }
        const binding: Parameters<typeof registerLocalSessionDelivery>[1] = {
          sessionId: session.id,
          providerId: session.providerId,
          waitUntilReady: () => admission.waitUntilReady(),
          sendMessage: (message, beforeAdmission) => this.sendMessage(session, {
            id: message.id,
            text: message.text,
            kind: message.kind,
          }, beforeAdmission, admission),
        };
        registerLocalSessionDelivery(agent.gugu_user_id, binding);
        if (resolveSessionpageSessionIntegration(session.providerId, 'tui').nativeInput) {
          // A message that found the extension away stayed unread; when it polls again, this live edge pulls it.
          const forget = extensionInputChannels.track(admission.sourceId, () => {
            if (this.ptysBySession.get(ptySessionId) === pty) registerLocalSessionDelivery(agent.gugu_user_id!, binding);
          });
          pty.onExit(forget);
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, ROSTER_BINDING_POLL_MS));
    }
    const waitSeconds = ROSTER_BINDING_ATTEMPTS * ROSTER_BINDING_POLL_MS / 1_000;
    throw new Error(`session-page agent roster binding not found for ${session.id} after ${waitSeconds} seconds`);
  }

  private detachPty(ptySessionId: string): void {
    this.detachedPtySessionIds.add(ptySessionId);
    const pty = this.supervisor.stop(ptySessionId) ?? this.ptysBySession.get(ptySessionId);
    // Detach leaves the roster identity resumable. Without its offline binding, Contacts could route around the missing PTY.
    // Keep the recoverable identity mapped offline unless a different PTY generation owns it.
    if (!pty || this.ptysBySession.get(ptySessionId) === pty) {
      preserveLocalSessionDeliveryForSession(ptySessionId);
    }
    this.unregisterAndKillPty(ptySessionId, pty);
  }

  private unregisterAndKillPty(ptySessionId: string, pty: Pty | undefined): void {
    this.ptysBySession.delete(ptySessionId);
    ptySessionRegistry.unregister(ptySessionId);
    if (pty) {
      try {
        pty.kill();
      } catch (e) {
        log.warn('LocalAgentProvider: error killing PTY', {
          ptySessionId,
          error: String(e),
        });
      }
    }
  }

  async detachSession(sessionId: string): Promise<void> {
    const ptySessionId = makePtySessionId(this.projectId, sessionId, sessionId);
    this.detachPty(ptySessionId);
    const sessionTmux = sessionProcess(sessionId)?.home === 'tmux';
    if (!sessionTmux) {
      forgetSessionProcess(sessionId);
      this.knownPtySessionIds.delete(ptySessionId);
      this.supervisor.forget(ptySessionId);
    }
  }

  /** Whether this session has a PTY attached right now (its engine may still run in tmux without one). */
  hasPty(sessionId: string): boolean {
    return this.ptysBySession.has(makePtySessionId(this.projectId, sessionId, sessionId));
  }

  ownsSession(sessionId: string): boolean {
    return this.knownPtySessionIds.has(makePtySessionId(this.projectId, sessionId, sessionId));
  }

  private async finishStop(ptySessionId: string, sessionId: string, owner: ReturnType<typeof sessionProcess>): Promise<boolean> {
    const current = () => sessionProcess(sessionId) === owner && !this.supervisor.hasStartInFlight(ptySessionId);
    if (!current()) return false;
    if (owner?.home === 'tmux') {
      // Missing target and refused kill have the same exit code. A failed listing is not absence.
      const stopError = await killTmuxSession(this.ctx, makeTmuxSessionName(ptySessionId));
      if (!current()) return false;
      if (stopError) {
        const live = sessionsAliveInTmux(await listTmuxSessionNames(this.ctx));
        if (!current()) return false;
        if (live.has(sessionId)) throw new Error('Could not confirm terminal exit');
      }
      await owner.releaseTerminalFiles?.();
      if (!current()) return false;
    }
    this.knownPtySessionIds.delete(ptySessionId);
    // The agent process is gone either way now, so its hook credentials stop being valid here.
    this.hookSourcesByPtySession.get(ptySessionId)?.dispose();
    this.hookSourcesByPtySession.delete(ptySessionId);
    forgetSessionProcess(sessionId);
    this.supervisor.forget(ptySessionId);
    // @@@sessionpage TASKPAGE-FUSION — conversation truly ended → let the gugu host dispose the codex
    // app-server it started for this conversation (kill the process, drop the delivery registration). No-op
    // if this wasn't a diverted session-page codex conversation. detachSession does NOT call this (a detached
    // tab may reopen and reuse the same app-server/thread to preserve history).
    await notifyGuguPtySessionpageEnded(sessionId);
    await closeRuntimeForkOwnershipForRuntimeSession(sessionId);
    return true;
  }

  async stopSession(sessionId: string): Promise<void> {
    const ptySessionId = makePtySessionId(this.projectId, sessionId, sessionId);
    const owner = sessionProcess(sessionId);
    this.detachedPtySessionIds.delete(ptySessionId);
    const cancelledStartInFlight = this.supervisor.cancelStart(ptySessionId);
    log.info('LocalAgentProvider: stopSession', { ptySessionId, cancelledStartInFlight });
    const pty = this.supervisor.stop(ptySessionId) ?? this.ptysBySession.get(ptySessionId);
    // stopSession tears down transport only. The persisted session-page identity remains addressable until
    // identity removal releases it, so keep an offline blocker across both the PTY-present and no-PTY races.
    preserveLocalSessionDeliveryForSession(ptySessionId);
    this.unregisterAndKillPty(ptySessionId, pty);
    if (!await this.finishStop(ptySessionId, sessionId, owner)) return;
    // #6095 —— 进程是我们杀的,harness 因此打不回任何一条 stop 边沿。「这一轮在不在跑」交给它唯一的
    // 写入者(spec agent-status),**放在最后**:记下来的事实不能跑在现实前面。
    // 「还有没有运行时」❌ 不落成事实(#6546):进程在不在不是 agent 的事实,下一条消息会按原会话唤醒它。
    // detachSession / destroyAll ❌ 不走这里:前者只是把 tab 收起来(tmux 会话还活着),
    // 后者是整个 app 在退,由启动时写入者的 settleAfterRestart 负责。
    await agentStatusWriter.settleSessionExited({
      sessionId,
      projectId: this.projectId,
    });
  }

  async destroyAll(): Promise<void> {
    const ptySessionIds = Array.from(this.knownPtySessionIds);
    // 销毁 = 这些会话的属主放弃了它们:在飞的启动一并取消,否则独立进程组里的版本探针会活过应用退出(#6183)。
    for (const ptySessionId of ptySessionIds) {
      if (this.supervisor.cancelStart(ptySessionId)) this.supervisor.stop(ptySessionId);
    }
    const sessions = ptySessionIds.flatMap(ptySessionId => {
      const id = parsePtySessionId(ptySessionId)?.leafId;
      return id ? [{ ptySessionId, id, owner: sessionProcess(id) }] : [];
    });
    await this.detachAll();
    // Keep the offline delivery blockers installed by detachAll. A failed kill retains only
    // its own process and hook source for retry; let every other session settle first.
    const results = await Promise.allSettled(sessions.map(({ ptySessionId, id, owner }) => {
      this.detachedPtySessionIds.delete(ptySessionId);
      return this.finishStop(ptySessionId, id, owner);
    }));
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, 'Failed to stop all terminal sessions');
  }

  async detachAll(): Promise<void> {
    for (const [ptySessionId, pty] of this.ptysBySession) {
      this.detachedPtySessionIds.add(ptySessionId);
      // Keep every recognized local-session identity mapped offline across task/session unload.
      preserveLocalSessionDeliveryForSession(ptySessionId);
      this.supervisor.stop(ptySessionId);
      try {
        pty.kill();
      } catch {}
      ptySessionRegistry.unregister(ptySessionId);
    }
    this.ptysBySession.clear();
  }
}
