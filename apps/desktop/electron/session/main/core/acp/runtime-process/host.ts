import { acpFailureReason } from '@gugu/session-core/acp';
import { runtimeModelId } from '@gugu/session-core/models/custom-model';
import {
  acpApiContract,
  acpErr,
  acpRuntimeApiContract,
  resolveSessionPermissionMode,
  type AcpApiContract,
  type AcpRuntimeApiContract,
  type GuguPermissionMode,
  type AgentRunContext,
  type PromptInput,
  type SessionNoticeCode,
} from '@gugu/session-core/acp';
import {
  exposeWireToWindows,
  forwardController,
  withValidation,
  type ContractClient,
} from '@gugu/session-wire/api';
import { lazyWorker, type WorkerHandle } from '@gugu/session-wire/worker';
import { app } from 'electron';
import { getHostIpc } from '@main/lib/host-ipc';
import { appScope } from '@main/app/app-scope';
import { resolveLocalAgentRunContext } from '@main/core/agents/agent-run-context';
import { withLaunchedReview, type ClaudeReviewRunContext } from '@main/core/agents/claude-reviewer';
import { setProviderSessionId } from '@main/core/sessions/set-session-id';
import { committedTurnsObserved, forgetRevertedTurns, observeCommittedTurn } from '@main/core/sessions/committed-turn-observer';
import { forgetInstructionsAfterCompaction, noteInstructionsCarried } from '@main/core/sessions/instructions-turns';
import { openNativeConversationPreviews } from '@main/core/sessions/session-conversation-live';
import { publishNativeMessagePreviewChanged } from '../../session-timeline/native-preview-events';
import { createHistoryReverter } from './history-revert';
import { commitLeftRunningTurns, keepLeftHeldTurnsWhole, revertJournal } from '@main/core/sessions/session-journal';
import { watchRunningTurns } from '../running-turns';
import { applyStartToAuthExpiry, applyTurnToAuthExpiry, type AuthExpiryWriter } from '@main/core/agent-config/auth-expiry-from-turns';
import { clearProviderSessionMissing, markProviderSessionMissing } from '@main/core/sessions/mark-provider-session-missing';
import { isResidentNeverRun } from '@main/core/sessions/never-run-session';
import { setSessionMcpServers } from '@main/core/sessions/set-session-mcp-servers';
import type { SessionAppDelivery } from '@shared/core/sessions/sessions';
import { mcpService } from '@main/core/mcp/services/McpService';
import { GUGU_MCP_SERVER_NAME } from '../../../../../foundation/gugu-mcp-name.mjs';
import { getSessions } from '@main/core/sessions/getSessions';
import {
  getEmdashMcpInjector,
  getEmdashIdentityProvisioner,
  type EmdashSessionIdentity,
  type EmdashSessionCapabilityInjection,
  type SessionPromptDelivery,
} from '@main/core/acp/emdash-mcp-injector';
import {
  getEmdashPlatformInjector,
  releaseEmdashPlatformSession,
} from '@main/core/acp/emdash-platform-injector';
import { sessionAgentDisplayName } from '@main/core/sessions/agent-display-name';
import {
  sessionPlatformModel,
} from '@main/core/sessions/platform-model-selection';
import {
  closeRuntimeForkOwnershipForRuntimeSession,
} from '@main/core/sessions/runtime-fork-ownership';
import { events } from '@main/lib/events';
import { recordAcpForkHandshake } from '@main/core/agents/fork-legs';
import { log } from '@main/lib/logger';
import { pushIdleCompactionSetting } from '../idle-compaction-setting';
import { sessionStartStageChannel } from '@shared/core/sessions/sessionEvents';
import { desktopWorkerPath, guguMcpStdioRelayEntryPath } from '@main/worker-manifest';
import { GUGU_MCP_STDIO_RELAY_ENTRY_ENV } from '@gugu/session-plugins/agents';
import { harnessWorkerHost } from '@main/harness-worker-host';
import { stripUntrustedSessionAuthority, trustedPlatformInputPatch } from './session-meta';
import { planSandbox, sessionSandboxed } from '../sandbox-plan';
import { withSessionBrowserEnv } from '../../pty/server-browser-env';
import { cancelAppSessionCalls, snapshotAppSessionCalls } from '../../sessions/app-session-calls';


import { withTerminalOutputNegotiation } from './terminal-output-negotiation';
import { dataPath } from '@gugu/core/local/state/localData';

const ACP_WIRE_CHANNEL = 'acp-wire';


/**
 * 两个注入器都要的、只有这一侧读得到的两个会话事实：composer 当初选的模型来源，以及**显式**给过的名字。
 *
 * #4320 —— 它们过去在同一次 start 里被各读一遍（4 次 DB 读换 2 个事实）。合成一次不只是省往返：
 * 两个注入器读到不同的值本来就是一种可能的错，而 @@@4007 记的正是「只给其中一条填名字」酿成的那次
 * 真机事故。一次读、两处用，那种分岔在结构上就不存在了。
 */
type SessionInjectionFacts = {
  platformModel: Awaited<ReturnType<typeof sessionPlatformModel>>;
  agentDisplayName: Awaited<ReturnType<typeof sessionAgentDisplayName>>;
  /**
   * 用户在 `/mcp` 里为这条会话关掉的那几台 server(spec `mcp-session-toggle`)。
   *
   * ⚠️ 它**住在会话记录的 `config` 里**,与上面两样各有各的家 —— 这一格是 grep 出来的,
   * 不是推的:此前这个函数只读平台模型与显示名,`config` 一眼都不看,
   * 于是「写进了记录」与「注入那一层会看它」是两件互不相干的事实。
   * ⇒ 放进这里而不是在注入器里另开一次读,是这个文件抬头那条「一次读、两处用」的同一条理由。
   */
  mcpDisabledServers: readonly string[] | undefined;
  /**
   * The persisted composer effort, armed as recorded for platform and own models alike (#6447);
   * runtime views inherit it from their source.
   */
  effort: string | null | undefined;
  fastMode: boolean;
  /**
   * 会话记录里**自己的模型**那一半(`config.model`,harness 自家 id)—— 启动时 runtime 断言的就是它(#6196)。
   *
   * 与 `sessionId` 同一条纪律:渲染进程也递一份(`acp-chat-store` 的 `conversation.model`),而那份会陈旧 ——
   * 会话中途换到平台模型后记录删了 `config.model`,陈旧的渲染端仍带着旧的自己的模型,runtime 就会把它断言回去。
   * ⇒ 以记录为准。记录里有平台决定(`platformModel` 非空)时这一半按定义为 `null` —— 两半是同一个决定。
   */
  model: string | null;
  /**
   * 这条会话**要续的那个 provider 会话 id**,取自会话记录 —— 它是这一格唯一的属主。
   *
   * ⚠️ 渲染进程也在启动入参里递一份(`acp-chat-store` 的 `_startInput`),而那一份**会陈旧**:
   * 坏掉那版里 `sessions.provider_session_id` 有多个写口,只有 `setSessionId` 会把改动广播给渲染进程,
   * 而编程腿首启那次(`hydrateSession`)是静默写。
   * 于是「本次 app 运行里新建的编程模式会话」在渲染端这一格恒为 `null`,切到通用模式时
   * 递出的就是 `null` ⇒ runtime 跳过 `session/load` 直接 `session/new` ⇒ 引擎铸一条空会话、
   * 把新 id 覆盖回记录,**该会话此前的全部上下文当场消失,而界面上一个字都不会说**
   * (#5869:mac1 实测 4/4 必现;切换前刷新一次页面就 1/1 不复现)。
   *
   * ⇒ 与 `effort` 同一条纪律(见下面 `trustedInput` 那段原注释),而且更硬:effort 读错只是跑偏一档,
   * 这一格读错**销毁整条历史**。启动入参里的 `sessionId` 一律以这份为准,❌ 不看渲染进程那份。
   */
  providerSessionId: string | null;
  /**
   * #7223 有原生会话可续、而它是建来常驻、一句没聊过的 agent ⇒ 引擎说没有这条时同一次启动里新开。
   * 只在有 id 可续时才读(首次启动本来就是新开);与上面那一格同源,❌ 不看渲染进程那份。
   */
  residentNeverRun: boolean;
};

export async function readSessionInjectionFacts(input: {
  sessionId: string;
  sourceSessionId?: string;
}): Promise<SessionInjectionFacts> {
  // 读**持久**那条：运行时分叉的 view id 没有行。
  const identitySessionId = input.sourceSessionId ?? input.sessionId;
  const [platformModel, agentDisplayName, session] = await Promise.all([
    sessionPlatformModel(identitySessionId),
    sessionAgentDisplayName(identitySessionId),
    getSessions().then((rows) => rows.find((row) => row.id === identitySessionId)),
  ]);
  // 运行时分叉续的是来源那条的原生会话,不是自己的 ⇒ 不归这里(identity 行不是它自己的那一行)。
  const residentNeverRun =
    session?.providerSessionId && identitySessionId === input.sessionId
      ? await isResidentNeverRun(input.sessionId)
      : false;
  const effort = session?.customModel && session.effort
    ? await (await import('@main/core/agents/custom-models')).customModelArmedEffort(session.providerId, session.customModel, session.effort)
    : session?.effort;
  return {
    residentNeverRun,
    platformModel,
    agentDisplayName,
    // 这一格交给 runtime 的 `set_config_option`,原样是记录里那一档(#6447);自定义模型除外,上面已按它给得出的档收过。
    // 平台模型按模型收窄在两处:
    // 选档时(composer = harness 清单 ∩ 目录里该模型的档),与签发之后的注入边界(物化进配置文档的那一档,
    // `platformArmedEffort`)。这里拿不到签发结果;活会话不认这一档时 runtime 已有「确认当前档、转录里说一行」
    // 的路径,codex 按目录逐模型的 catalog 就近落档。#6199 曾在这里按一张全局三档表过滤 —— 那会把用户在
    // GPT/Claude 上选的 xhigh/max 悄悄改回默认。
    effort,
    fastMode: session?.fastMode === true,
    model: platformModel ? null : (runtimeModelId(session?.model) ?? null),
    // 缺席(运行时视图没有自己的行,或行刚被删)= 没有可续的 provider 会话 ⇒ `null`,与「新开一条」同义。
    providerSessionId: session?.providerSessionId ?? null,
    // ⚠️ 原样带上,`[]` 也带 —— `[]` = 用户决定过、一台没关;缺席 = 从没碰过。
    mcpDisabledServers: session?.mcpDisabledServers,
  };
}

export type AcpAnnounceSessionInput = {
  sessionId: string;
  notice?: { code: SessionNoticeCode; detail: string; effectiveValue?: string };
  /** #6387 扩展的「附带」,见 SessionManager.announce。 */
  turnContext?: { key: string; text: string };
  voiceCallId?: string;
  voiceCallActive?: boolean;
  voiceCallPrompt?: string;
  /** #7103 咕咕拒了这一轮(取票被拒,或网关按积分回绝) / null 撤掉,见 SessionCell.noteCredentialRefusal。 */
  credentialRefusal?: { code: string; said: string } | null;
};

/** The private-contract calls both runtime clients carry on top of their public contract. */
type AcpRuntimePrivateCalls = {
  /**
   * 这条会话此刻attach的适配器进程(连接 key + pid)。**只在私有合同上**,渲染进程看不见进程身份;
   * 宿主转发出来是给会话重开当判据 —— 重开必须证明进程真的换了,而不是「我们调过 stop 了」。
   */
  adapterProvenance(input: {
    sessionId: string;
  }): Promise<{ connectionKey: string; pid: number | null; closing?: true } | null>;
  promptDetached(input: {
    sessionId: string;
    prompt: PromptInput;
    steerIfBusy?: boolean;
    noQueue?: boolean;
  }): Promise<{ requestId: string; queued: boolean; steered?: boolean; declined: boolean; missing?: true; busy?: true; reason?: string }>;
  waitPromptDetached(input: { requestId: string }): Promise<{ queued: boolean }>;
  /**
   * 告诉一条会话一件事:转录里一行 / agent 下一轮的开头(见 SessionManager.announce)。
   * 这条会话正在起 ⇒ 等它起完再送(宿主这一侧的事实往往就是在它起的那一秒里得出的)。
   */
  announceSession(input: AcpAnnounceSessionInput): Promise<{ delivered: boolean }>;
  /** #3005 Gugu's idle-compaction switch (see idle-compaction-setting.ts). */
  setIdleCompaction(input: { enabled: boolean }): Promise<Record<string, never>>;
};
export type AcpRuntimeClient = ContractClient<AcpApiContract> & AcpRuntimePrivateCalls;
type AcpRuntimeProcessClient = ContractClient<AcpRuntimeApiContract> & AcpRuntimePrivateCalls;
type AcpRuntimeProcessHandle = WorkerHandle<AcpRuntimeApiContract>;
type AcpRuntimeHandle = Omit<AcpRuntimeProcessHandle, 'client'> & {
  readonly client: AcpRuntimeClient;
};

const acpRuntimeScope = appScope.child('acp-runtime-host');

type AcpRuntimePorts = {
  authExpiryWriter: AuthExpiryWriter;
  revertBoundary(sessionId: string, anchor: string): Promise<number | null>;
};
let runtimePorts: AcpRuntimePorts | undefined;

export function setAcpRuntimePorts(ports: AcpRuntimePorts): void {
  runtimePorts = ports;
}

const acpWorker = lazyWorker(
  () => {
    return {
      name: 'acp',
      contract: acpRuntimeApiContract,
      entry: desktopWorkerPath('acp'),
      host: harnessWorkerHost,
      scope: acpRuntimeScope,
      env: {
        ...process.env,
        GUGU_ACP_ATTACHMENTS_DIR: dataPath(app.getPath('userData'), 'acp-attachments'),
        // 桥的入口不走 env:宿主按插件的 `acp.bridge` 声明解析好,随每次 start/resume 的
        // `AgentRunContext.acpAdapterEntry` 递进来(#6394;从前的 GUGU_CODEX_APP_SERVER_ACP_ENTRY 已删)。
      },
    };
  },
  {
    onSpawned: async (handle) => {
      handle.scope.add(
        await handle.client.promptSteered.subscribe(undefined, {
          onEvent: ({ sessionId }) => {
            void import('../../asks/human-tool-wait').then(({ yieldHumanToolWaits }) => yieldHumanToolWaits(sessionId))
              .catch((error: unknown) => log.error('Human tool steering notification failed', { sessionId, error: String(error) }));
          },
        })
      );
      handle.scope.add(
        await handle.client.agentAsked.subscribe(undefined, {
          onEvent: ({ sessionId, ask }) => {
            void import('../../sessions/agent-question').then(({ postHarnessQuestion }) => postHarnessQuestion(sessionId, ask))
              .catch((error: unknown) => log.error('A question the agent asked could not be shown', { sessionId, error: String(error) }));
          },
        })
      );
      handle.scope.add(
        await handle.client.sandboxHostAsked.subscribe(undefined, {
          onEvent: (event) => {
            void import('../sandbox-host-ask').then(({ onSandboxHostAsked }) => onSandboxHostAsked(event,
              (allow) => handle.client.answerSandboxHost({ requestId: event.requestId, allow })))
              .catch((error: unknown) => log.error('A host the sandbox asks about was not answered', { sessionId: event.sessionId, error: String(error) }));
          },
        })
      );
      handle.scope.add(
        await handle.client.formAsked.subscribe(undefined, {
          onEvent: (event) => {
            void import('../agent-form-ask').then(({ onFormAsked }) => onFormAsked(event,
              (answer) => handle.client.answerForm({ requestId: event.requestId, answer: typeof answer === 'string' ? answer : [...answer].map((one) => ({ ...one, selected: [...one.selected] })) })))
              .catch((error: unknown) => log.error('A question form of an agent was not answered', { sessionId: event.sessionId, error: String(error) }));
          },
        })
      );
      const withdrawForms = () => void import('../agent-form-ask').then(({ withdrawFormAsks }) => withdrawFormAsks());
      handle.scope.add(withdrawForms);
      handle.scope.add(handle.onRestarted(withdrawForms));
      const withdrawHostAsks = () => void import('../sandbox-host-ask').then(({ withdrawSandboxHostAsks }) => withdrawSandboxHostAsks());
      handle.scope.add(withdrawHostAsks);
      handle.scope.add(handle.onRestarted(withdrawHostAsks));
      handle.scope.add(
        await handle.client.forkHandshake.subscribe(undefined, {
          onEvent: ({ providerId, fork }) => recordAcpForkHandshake(providerId, fork),
        })
      );
      handle.scope.add(
        await handle.client.platformSessionClosed.subscribe(undefined, {
          onEvent: ({ sessionId, platformAccessSessionId }) => {
            void releaseEmdashPlatformSession(sessionId, platformAccessSessionId);
          },
        })
      );
      // A committed turn: what it means beyond the history (`observeCommittedTurn`), and the journal for what no record
      // holds. A failure here never reaches the runtime: a lost side effect must not stop the session.
      const runningTurns = await watchRunningTurns(handle.client);
      handle.scope.add(() => runningTurns.dispose());
      // Turns an ended host held for what their record may lack: kept whole (`@@@held-turn-copy`).
      void keepLeftHeldTurnsWhole().catch((error: unknown) => log.error('Held journal turns of an ended host were not kept', { error: String(error) }));
      handle.scope.add(await handle.client.turnCommitted.subscribe(undefined, {
        onEvent: event => {
          void observeCommittedTurn(event).catch((error: unknown) => log.error('Committed turn: its effects failed', { sessionId: event.sessionId, error }));
          if (runtimePorts) void applyTurnToAuthExpiry(event, runtimePorts.authExpiryWriter);
          void forgetInstructionsAfterCompaction(event).catch((error: unknown) =>
            log.error('Committed turn: a compaction was not noted for the owner instructions', { sessionId: event.sessionId, error }));
          void noteInstructionsCarried(event).catch((error: unknown) =>
            log.error('Committed turn: carried owner instructions were not noted', { sessionId: event.sessionId, error }));
          void runningTurns.committed(event).catch((error: unknown) =>
            log.error('Committed turn: could not finish saving it', { sessionId: event.sessionId, turnId: event.turn.id, error }));
        },
      }));
      const conversationPreviews = openNativeConversationPreviews(committedTurnsObserved);
      handle.scope.add(await handle.client.messagePreviewChanged.subscribe(undefined, {
        onEvent: ({ sessionId }) => publishNativeMessagePreviewChanged(sessionId),
      }));
      handle.scope.add(() => publishNativeMessagePreviewChanged());
      handle.scope.add(() => conversationPreviews.dispose());
      handle.scope.add(await handle.client.conversationActivity.subscribe(undefined, {
        onEvent: event => {
          void conversationPreviews.update(event).catch((error: unknown) => log.error('Failed to update personal conversation preview', { sessionId: event.sessionId, error }));
        },
      }));
      // #3005 The worker starts with idle compaction on; tell it the person's setting before any timer can fire.
      void pushIdleCompactionSetting(handle.client as AcpRuntimeProcessClient);
      handle.scope.add(
        handle.onRestarted(() => {
          void pushIdleCompactionSetting(handle.client as AcpRuntimeProcessClient);
          conversationPreviews.reset();
          publishNativeMessagePreviewChanged();
          // A restarted worker has no surviving adapter processes or session records.
          void releaseEmdashPlatformSession(null);
          // Nor the turns it was running: they never commit. A session starts on the restarted worker only after
          // (`acpWorkerLease`): a turn of it read before the line of the turn that died would have that turn stored
          // from its record alone, and drawn twice once the line came (`TurnFold.awaitsLine`).
          // Chained: after two restarts in a row, a lease waits for both commits, not only the last.
          leftTurnsCommitted = leftTurnsCommitted.then(() => commitLeftRunningTurns()).then(() => {},
            (error: unknown) => log.error('Running turns of the old worker were not committed', { error: String(error) }));
        })
      );
      // 起来之后才告诉订阅者:订阅者会再 `get()`,那要等这里返回 ⇒ 只排出去、❌ 在这里 await。
      for (const listener of spawnedListeners) queueMicrotask(() => listener(handle.process));
    },
  }
);

/**
 * 每起来一个 ACP 运行时就通知一次(开机那次、开机失败后被会话启动拉起的那次、之后任何一次重起)。
 * 订阅者据此接到**这一个**运行时上 —— 只在开机接一次的话,开机那次没起来(冷机超过就绪预算)
 * 就再也接不上,而稍后真正起来的那个运行时照常跑回合(#7199:云电脑醒来那一轮状态一直是 idle)。
 */
const spawnedListeners = new Set<(runtime: object) => void>();
/** `runtime` 只作身份用:同一个运行时(`initializeAcpRuntimeProcess()` 交回的 `process`)只接一次。 */
export function onAcpRuntimeSpawned(listener: (runtime: object) => void): () => void {
  spawnedListeners.add(listener);
  return () => {
    spawnedListeners.delete(listener);
  };
}

let rendererWireDispose: (() => void) | null = null;
/** The running turns of the workers before each restart, committed (`commitLeftRunningTurns`). */
let leftTurnsCommitted: Promise<void> = Promise.resolve();
/** How long a lease waits for those commits: one that hangs must not keep every session from starting. */
export const LEFT_TURNS_COMMIT_WAIT_MS = 5000;

/** Waits for the left turns' commits, at most `LEFT_TURNS_COMMIT_WAIT_MS`; past it, says so and goes on. */
async function awaitLeftTurnsCommitted(sessionId: string): Promise<void> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), LEFT_TURNS_COMMIT_WAIT_MS); });
  try {
    if (await Promise.race([leftTurnsCommitted.then(() => 'done' as const), late]) === 'late') {
      log.error('Running turns of the old worker not committed in time; the session starts without them', {
        sessionId, waitedMs: Date.now() - started });
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function initializeAcpRuntimeProcess(): Promise<AcpRuntimeHandle> {
  rendererWireDispose ??= exposeRendererWire();
  return decorateAcpRuntimeHandle(await acpWorker.get());
}

export async function getAcpRuntimeClient(): Promise<AcpRuntimeClient> {
  return (await initializeAcpRuntimeProcess()).client;
}

type AcpWorkerLease = {
  client: AcpRuntimeProcessClient;
  running(): boolean;
  onGone(listener: (cause: string) => void): () => void;
};

/**
 * The ACP worker as a session-life process lease: its raw client (no start-owning wrapper), whether its process is
 * running now, and the two facts that end every session it hosts — a restart, or an exit without restart. After a
 * restart it is handed out once the old worker's running turns are committed, or `LEFT_TURNS_COMMIT_WAIT_MS` passed.
 */
export async function acpWorkerLease(sessionId: string): Promise<AcpWorkerLease> {
  rendererWireDispose ??= exposeRendererWire();
  const handle = await acpWorker.get();
  await awaitLeftTurnsCommitted(sessionId);
  return {
    client: handle.client as AcpRuntimeProcessClient,
    running: () => handle.process.pid !== undefined,
    onGone(listener) {
      const restarted = handle.onRestarted(() => listener('ACP runtime restarted'));
      const exited = handle.process.onExit(exit => { if (!exit.willRestart) listener('ACP runtime exited'); });
      return () => { restarted(); exited(); };
    },
  };
}

/**
 * ACP 运行时**如果已经起着**的 client,否则 `null` —— 不顺手把它叫起来。
 *
 * 收尾路径专用(#4467):worker 没起 ⇒ 这个界面上一条 ACP 会话都不存在 ⇒ 没有令牌、没有 0600 文档、
 * 没有保活定时器要收。这时用 `getAcpRuntimeClient()` 会**为了收尾而先起一个进程**,那是收尾自己
 * 制造出要收的东西。
 */
/** The raw worker client only if the worker is up (#4467: cleanup never spawns a worker to clean up). */
export async function peekAcpWorkerClient(): Promise<AcpRuntimeProcessClient | null> {
  const handle = await acpWorker.peek();
  return handle ? handle.client as AcpRuntimeProcessClient : null;
}

/** Resource observation never initializes an idle worker. */
export async function peekAcpResourceHandle() {
  const handle = await acpWorker.peek();
  return handle ? { pid: handle.process.pid, client: handle.client as AcpRuntimeProcessClient } : null;
}

export async function peekAcpRuntimeClient(): Promise<AcpRuntimeClient | null> {
  const handle = await acpWorker.peek();
  return handle ? decorateAcpRuntimeHandle(handle).client : null;
}

export async function disposeAcpRuntimeProcess(): Promise<void> {
  rendererWireDispose?.();
  rendererWireDispose = null;
  // @@@2503 承载这些 Chat UI 会话的运行时整个没了 → 它们握着的平台令牌一个消费者都没有了。
  // 不结清的话,预留会一直占着额度窗口,直到 TTL 到期。
  // (null = 这个界面上的全部;终端会话那批不在此列,它们的进程活得好好的。)
  await releaseEmdashPlatformSession(null);
  await acpWorker.dispose();
}

function decorateAcpRuntimeHandle(handle: AcpRuntimeProcessHandle): AcpRuntimeHandle {
  return { ...handle, client: decorateRuntimeClient(handle.client) };
}

// @@@sessionpage TASKPAGE-FUSION — run the gugu-registered MCP injector at the MAIN-process ACP start
// boundary (this wrapper sees input.input before it is forwarded to the worker). The injector builds the
// gugu MCP server(s) with gugu's own token/identity (things the worker can't reach) and we ride them
// on the start input to the worker's buildNewSessionRequest. Fail-loud: an injector throw (e.g. gugu MCP
// bridge unavailable for a mapped session) rejects startSession rather than silently starting a
// send-less session. No injector installed → unchanged behavior. A plugin-carried MCP surface returns no protocol
// servers, but still carries trusted session metadata and keeps the same host-selected permission mode.
// 合并说明:`effort`(本 PR,起始推理档)与 `startupOrigin`/`initialMessageId`/`initialQueue`
// (dev #4612,聊天页首轮走信封)是两侧各自的纯新增,没有语义冲突 —— 取并集,❌ 别二选一。
export async function withEmdashMcpInjection<T extends { input: { sessionId: string; sourceSessionId?: string; projectId: string; workspaceId: string; providerId: string; cwd: string; providerSessionId?: string | null; forkFromProviderSessionId?: string; permissionMode?: GuguPermissionMode; effort?: string | null; startupOrigin?: 'chat-page' | 'session-page'; initialMessageId?: string; taskChatId?: string; initialQueue?: Array<{ text: string; hiddenContext?: string }> } }>(
  input: T,
  lifecycle: 'fresh' | 'fork' | 'resume',
  facts: SessionInjectionFacts,
  identity: EmdashSessionIdentity | null,
  firstTurnText?: string,
  applyMaterialization?: import('../emdash-mcp-injector').ApplyAcpMaterialization,
): Promise<{
  command: T;
  mcpServers?: EmdashSessionCapabilityInjection['mcpServers'];
  capabilitySpawnEnv?: Record<string, string>;
  capabilitySpawnArgs?: string[];
  sessionPrompt?: SessionPromptDelivery;
  sessionMeta?: Record<string, unknown>;
  platformConfigured?: boolean;
  platformModel?: string;
  platformAccessSessionId?: string;
  extensionDelivery?: SessionAppDelivery;
  firstTurn?: EmdashSessionCapabilityInjection['firstTurn'];
  awaitToolsListed?: () => Promise<void>;
  notices?: EmdashSessionCapabilityInjection['notices'];
}> {
  const injector = getEmdashMcpInjector();
  // ⚠️ 档位必须在**调注入器之前**解析：会话包是在 spawn 那一刻物化的，晚一步递过去
  // 就赶不上，`units.autonomy` 会拿到 null，四家（opencode/mimocode/qwen/copilot）
  // 刚接上的自治通道就变成一条永远不被喂的死代码。
  //
  // 解析与运行时 `applyConfiguredPermissionMode`、界面、终端腿是**同一个函数**(`resolveSessionPermissionMode`),
  // ❌ 别各写一套：两条路对同一个用户选择解释出不同档 = 界面显示的和实际跑的不是一回事。
  // 解析出的档写回 input,运行时拿到的一定是显式档。
  const permissionMode = resolveSessionPermissionMode(input.input);
  if (!injector) return { command: { ...input, input: { ...input.input, permissionMode } } };
  // 随 app 发的程序入口是应用级事实:聊天面板腿经配置文件中继送 MCP 的物化器(Antigravity)要把它写进托管配置,
  // 与终端腿(local-session)同一个登记。幂等,已有值不覆盖(打包产物或测试可以从外面钉死)。
  process.env[GUGU_MCP_STDIO_RELAY_ENTRY_ENV] ||= guguMcpStdioRelayEntryPath();
  const injection = await injector({
    sessionId: input.input.sessionId,
    sourceSessionId: input.input.sourceSessionId,
    projectId: input.input.projectId,
    workspaceId: input.input.workspaceId,
    providerId: input.input.providerId,
    cwd: input.input.cwd,
    lifecycle,
    // spec agent-provisioning:显式命名过就用那个名字开户。与 platformModel 同源同取法 ——
    // 都是创建时记在会话上、宿主自己够不着的事实,由 readSessionInjectionFacts 一次读出。
    platformModel: facts.platformModel,
    mcpDisabledServers: facts.mcpDisabledServers,
    agentDisplayName: facts.agentDisplayName,
    // ⚠️ permissionMode 不走 facts:它不是「会话上记着的事实」,而是本次启动**当场**解析出来的
    // 有效档(上面那一行)。混进 facts 会让它跟着会话被缓存,
    // 用户改了权限档却还按开会话时那一档跑。
    permissionMode,
    // 起始推理档 —— 与 permissionMode 同一条理由走这里,不进 facts。
    // 消费方按各家方言落成 spawn 参数(kimi:`KIMI_MODEL_THINKING_EFFORT`)。
    // 与下面 trustedInput 同一份:会话记录(经计费路过滤)为准,渲染进程那份只在没有记录时用。
    reasoningEffort: (facts.effort !== undefined ? facts.effort : input.input.effort) ?? null,
    fastMode: facts.fastMode,
    startupOrigin: input.input.startupOrigin,
    initialMessageId: input.input.initialMessageId,
    taskChatId: input.input.taskChatId,
    initialMessageText: firstTurnText,
    // @@@5004 行上有没有 provider session 是「首次 spawn / 重来」与「重开」的分水岭;注入器据此判
    // 「sessionId 为空却没带首句载荷」这种不一致,❌ 不再拿 lifecycle=fresh 当首次 spawn 用。
    //
    // ⚠️ 读 `facts`,❌ 不读 `input.input.sessionId`(#5869):后者是渲染进程递来的快照,会陈旧。
    // 这一格在这里**不只是记个 id**:它是「首次 spawn / 重开」的分水岭,还是 `main.ts` 那道
    // 「`sessionId === null` 却带着 initialMessageId 就抛」的 fail-loud 闸,并决定对话页那句开场白
    // 要不要再投一次 ⇒ 读错的后果是**开场白重投**或**启动被误拒**,而两者都不会指向真因。
    // 同一次 start 的两级注入必须看同一个值,❌ 不许一级读记录、另一级读渲染端。
    providerSessionId: facts.providerSessionId,
    ...(input.input.forkFromProviderSessionId ? { forkFromProviderSessionId: input.input.forkFromProviderSessionId } : {}),
  }, identity, applyMaterialization);
  if (process.env.GUGU_DEBUG_AUTONOMY === '1') {
    log.warn('autonomy-debug: ACP start input', {
      sessionId: input.input.sessionId,
      providerId: input.input.providerId,
      lifecycle,
      requestedPermissionMode: input.input.permissionMode,
      effectivePermissionMode: permissionMode,
    });
  }
  return {
    command: {
      ...input,
      input: {
        ...input.input,
        permissionMode,
      },
    },
    firstTurn: injection.firstTurn,
    mcpServers: injection.mcpServers,
    // #6264 咕咕 server 上:这条会话的 agent 打开网页,推给正看着它的桌面(server-browser-env.ts;桌面版上是空的)。
    capabilitySpawnEnv: withSessionBrowserEnv(input.input.sessionId, injection.spawnEnv),
    capabilitySpawnArgs: injection.spawnArgs,
    sessionPrompt: injection.sessionPrompt,
    sessionMeta: injection.sessionMeta,
    platformConfigured: injection.platformConfigured,
    platformModel: injection.platformModel,
    platformAccessSessionId: injection.platformAccessSessionId,
    extensionDelivery: injection.extensionDelivery,
    awaitToolsListed: injection.awaitToolsListed,
    notices: injection.notices,
  };
}

// @@@2503 平台额度注入 —— 与上面的 MCP 注入并列的第二道拦截:宿主按这条会话的 composer 选择签发中转
// 令牌。Claude 产出 session/new | session/load 的 `_meta`;Codex/OpenCode 产出只走 main→worker 的
// adapter spawn 信封,renderer 合约看不到后一种形状。
//
// **start 和 resume 两条路都要过这里**。resume(重开)那条路最容易漏:适配器的 loadSession 会把
// `_meta` 转给它内部的 createSession,也就是说重开时新起的 claude 进程完全靠这份信封才知道要打哪个
// 中转。漏掉它,重开后的会话退回用户自己的 settings —— 界面还写着咕咕的模型,请求却打到用户的网关,
// 而积分早已按平台会话预留。首轮完全正常,只在重开时发作。
//
// 钩子抛错就让 startSession 抛出去:选了平台模型却签不出令牌,这条会话本来就不该开。
/** How long a start waits to hear that the account has no room for another agent. */
const START_CONFIRM_MS = 1_500;

/**
 * An answer within the wait refuses the start. A slow or unreachable server does not hold it: the session runs on this
 * computer, and a refusal that arrives later leaves it without a cloud identity, so its next start asks again.
 */
async function confirmBriefly(confirm: () => Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const waited = new Promise<void>((resolve) => { timer = setTimeout(resolve, START_CONFIRM_MS); });
  try { await Promise.race([confirm(), waited]); } finally { clearTimeout(timer); }
}

/** The one identity step of a start (ACP, or a terminal's with `surface: 'tui'`); everything else reads its binding. */
export async function provisionStartIdentity(
  input: { sessionId: string; sourceSessionId?: string; providerId: string; projectId: string; cwd: string; surface?: 'tui' },
  lifecycle: 'fresh' | 'fork' | 'resume',
  facts: Pick<SessionInjectionFacts, 'agentDisplayName'>,
): Promise<EmdashSessionIdentity | null> {
  const identity = await getEmdashIdentityProvisioner()({
    sessionId: input.sessionId,
    sourceSessionId: input.sourceSessionId,
    providerId: input.providerId,
    projectId: input.projectId,
    cwd: input.cwd,
    displayName: facts.agentDisplayName,
    lifecycle,
    ...(input.surface ? { surface: input.surface, deferProvisionedEvent: true } : {}),
  });
  if (identity?.confirmStart) await confirmBriefly(identity.confirmStart);
  return identity;
}

function trustedSessionStartFacts(
  input: { forkFromProviderSessionId?: string; forkKeepsAgent?: boolean },
  facts: SessionInjectionFacts,
) {
  return {
    billingRoute: facts.platformModel === null ? 'own' : facts.platformModel ? 'platform' : 'unknown',
    // Renderer start payloads can be an older snapshot than the row created by the composer.
    // The conversation facts read above are the shared persisted source for every ACP injection
    // leg, so the provider receives the same effort that platformModelForSession materializes.
    ...(facts.effort !== undefined ? { effort: facts.effort } : {}),
    fastMode: facts.fastMode,
    // 同一条理由(#6196):要断言的「自己的模型」只由会话记录说了算,见 `SessionInjectionFacts.model`。
    model: facts.model,
    // 同一条理由,更硬的一格(#5869):要续哪个 provider 会话**只由会话记录说了算**。
    // ❌ 不写成「渲染进程给了就用它」—— 那正是坏掉的那版:陈旧的 `null` 会让 runtime 跳过
    //    `session/load` 去 `session/new`,悄悄把这条会话的历史换成空的。缺席与陈旧在线上同形,
    //    所以这里**无条件**覆盖,而不是只在渲染进程没给的时候补。
    providerSessionId: facts.providerSessionId,
    // #7223 同一份记录、同一条纪律:无条件以宿主读到的为准(缺席就是缺席),分叉不带 —— 换计费路的分叉除外:
    // 它续的就是这条会话,一句没聊过的原生会话在引擎里没有存档可分叉,与续接时同样缺的只是一次首启。
    freshIfProviderSessionMissing: (!input.forkFromProviderSessionId || input.forkKeepsAgent)
      && facts.residentNeverRun ? true : undefined,
  };
}

export async function withEmdashPlatformInjection<T extends { input: { sessionId: string; sourceSessionId?: string; forkFromProviderSessionId?: string; forkKeepsAgent?: boolean; projectId: string; workspaceId: string; providerId: string; cwd: string; effort?: string | null; providerSessionId?: string | null } }>(
  input: T,
  lifecycle: 'fresh' | 'fork' | 'resume',
  facts: SessionInjectionFacts,
  capabilityMcpServers?: EmdashSessionCapabilityInjection['mcpServers'],
  sessionPrompt?: SessionPromptDelivery,
  capabilitySessionMeta?: Record<string, unknown>,
  capabilitySpawnEnv?: Record<string, string>,
  capabilitySpawnArgs?: string[],
  capabilityPlatformConfigured = false,
  capabilityPlatformAccessSessionId?: string,
  capabilityPlatformModel?: string,
): Promise<{ command: T; injected: boolean; files?: readonly string[]; autoReview?: ClaudeReviewRunContext }> {
  // 无条件先剥掉入参里的 `sessionMeta` / `platform` / `mcpServers`。这些字段是**宿主签发**的注入信封:
  // `sessionMeta` 会被适配器摊成 claude 的 options.env 与 options.settings —— 也就是任意环境变量
  // 和任意 settings 文件路径。而 `sessionMeta` 就挂在 renderer 面向的 acpStartInputSchema 上,
  // renderer 递来的这些字段一律不能穿过；可信 MCP 结果即使是空数组也由上面的 adapter 结果重新写回。
  // BYOK/非平台会话若没有宿主信封，就保持无信封。
  // runtime-contract 里写的「renderer input can never carry a relay token」要成立,靠的就是这一步,
  // 而不是靠 renderer 自觉。
  const stripped = { ...input, input: stripUntrustedSessionAuthority(input.input) };
  const trustedInput = {
    ...stripped.input,
    ...trustedSessionStartFacts(input.input, facts),
    ...(capabilityMcpServers ? { mcpServers: capabilityMcpServers } : {}),
    // ⚠️ 展开成线上的两格**只有这一处**:载荷与载体在进程内一直捆着,到边界才拆。
    //    多一处展开就多一条它们能走散的路。
    ...(sessionPrompt
      ? {
          sessionPrompt: sessionPrompt.value,
          sessionPromptCarrier: sessionPrompt.carrier,
        }
      : {}),
    ...(capabilitySessionMeta ? { sessionMeta: capabilitySessionMeta } : {}),
    ...(capabilitySpawnEnv ? { capabilitySpawnEnv } : {}),
    ...(capabilitySpawnArgs ? { capabilitySpawnArgs } : {}),
    ...(capabilityPlatformAccessSessionId ? { platformAccessSessionId: capabilityPlatformAccessSessionId } : {}),
    ...(capabilityPlatformModel ? { platformModel: capabilityPlatformModel } : {}),
  };
  const trusted = { ...stripped, input: trustedInput };
  if (capabilityPlatformConfigured) return { command: reportUnpinnedPlatformModel(trusted) as T, injected: true };
  const injector = getEmdashPlatformInjector();
  if (!injector) return { command: trusted as T, injected: false };
  const injection = await injector({
    sessionId: input.input.sessionId,
    sourceSessionId: input.input.sourceSessionId,
    projectId: input.input.projectId,
    workspaceId: input.input.workspaceId,
    providerId: input.input.providerId,
    cwd: input.input.cwd,
    lifecycle,
    // composer 当初的选择存在这一侧的 kv 里,咕咕宿主够不着(两边分开打包)—— 所以由这里读出来递过去。
    platformModel: facts.platformModel,
    // @@@4007 这一格**不是可选的**:平台注入器自己也会 provision 身份(它要先有 agent 才能签平台令牌,
    // 见 main.ts 的 `ensureAgentUserId`)。两条路都读同一份 start info,只给其中一条填名字 ⇒ 选了平台
    // 模型的会话由这条先开户、开成 `Codex N`,后面那条幂等复用,名字再也改不回来。
    // 实测(2026-08-22,真机):同一条 spec 三跑两绿一红,红的那次会话标题是「小弟」而联系人是 `Codex 2`。
    // #4320 起两条路读的是**同一次**解析结果(readSessionInjectionFacts),分岔在结构上不再可能。
    mcpDisabledServers: facts.mcpDisabledServers,
    agentDisplayName: facts.agentDisplayName,
  });
  if (!injection) return { command: trusted as T, injected: false };
  // 信封落到哪一格由 trustedPlatformInputPatch 说了算(纯函数、有测试)——
  // 「送到了错的格子」类型系统看不见,见那边的抬头。
  const command = {
    ...trusted,
    input: {
      ...trusted.input,
      ...trustedPlatformInputPatch(injection, {
        sessionMeta: capabilitySessionMeta,
        spawnEnv: capabilitySpawnEnv,
        spawnArgs: capabilitySpawnArgs,
      }),
    },
  };
  const { autoReview, files } = injection.kind === 'session-meta' ? injection : {};
  return injection.platformAccessSessionId
    ? { command: reportUnpinnedPlatformModel(command) as T, injected: true, ...(files ? { files } : {}), ...(autoReview ? { autoReview } : {}) }
    : { command: command as T, injected: false };
}

/**
 * 上了平台却说不出钉的是哪个模型 ⇒ 续接会话时 runtime 断言不了它(#6196),harness 会跑它会话记忆里的那个。
 * 这是注入侧漏报,不是这条会话的错 —— 照常开,但响亮记一行,❌ 不静默跳过断言。
 */
function reportUnpinnedPlatformModel<C extends { input: { sessionId: string; providerId: string; platformModel?: unknown } }>(command: C): C {
  if (typeof command.input.platformModel !== 'string' || !command.input.platformModel) {
    log.error('platform injection named no pinned model; a resumed provider session cannot have it re-asserted', {
      sessionId: command.input.sessionId,
      providerId: command.input.providerId,
    });
  }
  return command;
}

async function stopAcpHumanToolWaits(sessionId: string): Promise<void> {
  const { stopHumanToolWaits } = await import('../../asks/human-tool-wait');
  stopHumanToolWaits(sessionId);
}

/** The worker's stop has its own deadline: a stop that does not answer in 12 s is a failed stop. */
async function stopAcpWorkerSession(
  client: ContractClient<AcpRuntimeApiContract>,
  input: Parameters<ContractClient<AcpRuntimeApiContract>['stopSession']>[0],
  meta?: Parameters<ContractClient<AcpRuntimeApiContract>['stopSession']>[1],
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      client.stopSession(input, meta as never),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('ACP worker stop timed out after 12000ms')), 12_000);
      }),
    ]);
  } catch (error) {
    log.warn('acp stop: worker teardown failed', { sessionId: input.sessionId, error: String(error) });
    return acpErr.stopFailed({ name: 'StopFailed', message: String(error) });
  } finally { if (timer) clearTimeout(timer); }
}

/**
 * The one ACP session stop: worker stop (with its deadline) and the tool waits on a person, then — only once the worker no longer
 * owns the process — fork ownership and the platform ticket. Throws while the worker still owns the process.
 * A worker whose process is gone owns nothing (it died first, e.g. the whole process tree got SIGTERM): it is not asked.
 */
export async function stopAcpSessionAndSettle(worker: Pick<AcpWorkerLease, 'client' | 'running'>, sessionId: string): Promise<void> {
  cancelAppSessionCalls(sessionId);
  const [result] = await Promise.all([
    worker.running() ? stopAcpWorkerSession(worker.client, { sessionId }) : null, stopAcpHumanToolWaits(sessionId)]);
  if (result && !result.success && worker.running() && await worker.client.adapterProvenance({ sessionId }) !== null) {
    throw new Error(`ACP session ${sessionId} did not stop: ${acpFailureReason(result.error)}`);
  }
  await closeRuntimeForkOwnershipForRuntimeSession(sessionId);
  await releaseEmdashPlatformSession(sessionId);
}

/**
 * The engine session was replaced after it went missing: the worker's lost record still pins the missing provider
 * session, and the next start would load it again. Never starts a worker: none running means no record.
 */
export async function forgetLostAcpSession(sessionId: string): Promise<void> {
  const client = await peekAcpWorkerClient();
  if (!client) return;
  const result = await stopAcpWorkerSession(client, { sessionId, forgetLost: true });
  if (!result.success) throw new Error(`ACP session ${sessionId} kept its lost record: ${acpFailureReason(result.error)}`);
}

/**
 * The host's decoration of the worker client: the turn-side operations the host owns too (human-tool waits and
 * browser tools on cancel, stored history on revert). Starting and stopping a session is not here: session-life is
 * the only start owner and stopper, for persisted sessions and side chats alike.
 */
function decorateRuntimeClient(client: ContractClient<AcpRuntimeApiContract>): AcpRuntimeClient {
  const detachedClient = client as AcpRuntimeProcessClient;
  return {
    ...client,
    cancelTurn: async (input, meta) => {
      if (input.turnId !== undefined) {
        // A cancel bound to a turn: the calls and waits there are now, stopped only once the runtime says it stopped
        // that turn. Those a later turn opens are not in the snapshot; a turn that had ended stops nothing.
        const { snapshotHumanToolWaits } = await import('../../asks/human-tool-wait');
        const calls = snapshotAppSessionCalls(input.sessionId);
        const waits = snapshotHumanToolWaits(input.sessionId);
        const result = await client.cancelTurn(input, meta);
        if (result.success && !result.data?.alreadyEnded) { calls(); waits(); }
        return result;
      }
      // Snapshot the current calls before any async cleanup. A later turn's calls
      // must not be cancelled when this interruption eventually finishes.
      cancelAppSessionCalls(input.sessionId);
      const { stopHumanToolWaits } = await import('../../asks/human-tool-wait');
      stopHumanToolWaits(input.sessionId);
      return client.cancelTurn(input, meta);
    },
    revertSession: createHistoryReverter({
      boundary: async (sessionId, anchor) => {
        if (!runtimePorts) throw new Error('ACP history revert is not wired');
        return runtimePorts.revertBoundary(sessionId, anchor);
      },
      revert: client.revertSession,
      truncate: async (sessionId, from, anchor) => {
        await revertJournal(sessionId, anchor, from);
        if (from !== null) forgetRevertedTurns(sessionId, from);
      },
      finish: (sessionId) => detachedClient.finishHistoryRevert({ sessionId }),
    }),
    adapterProvenance: (input) => detachedClient.adapterProvenance(input),
    promptDetached: (input) => detachedClient.promptDetached(input),
    waitPromptDetached: (input) => detachedClient.waitPromptDetached(input),
    announceSession: (input) => detachedClient.announceSession(input),
    setIdleCompaction: (input) => detachedClient.setIdleCompaction(input),
  };
}

/**
 * #5681 —— 这次会话跑哪一份 CLI,由主进程定,随 start / resume 交给 worker。
 *
 * 终端腿一直读用户在 Agents 设置里选的那份;Chat UI 腿过去由 worker 自己探,而 worker 读不到那份选择,
 * 只会拿到 PATH 上赢的那一份 —— 选了 wrapper(如切账号的 `claude2`)或自定义路径的用户,两条腿跑成两个
 * 程序、两个账号。每次都现解析(❌ 不缓存):用户在设置里换了拷贝,下一次开会话就该生效。
 *
 * 解析失败不在这里抛:它作为 `unresolved` 带着解析器的诊断原文进 worker,由会话边界照常报成
 * 「起不来」—— 与从前 worker 自己找不到时用户看到的是同一条路,只是消息换成了真正的原因。
 */
export async function withHostResolvedCli<T extends { input: { providerId: string; sessionId: string; sourceSessionId?: string; providerSessionId?: string | null; forkFromProviderSessionId?: string; cwd: string; sessionMeta?: unknown; capabilitySpawnEnv?: Record<string, string> } }>(
  command: T,
  /** What this start's platform launch armed for Claude's Auto mode; it replaces the catalog's verdict. */
  launchedReview?: ClaudeReviewRunContext,
  signal?: AbortSignal,
  /** The files Gugu wrote for this start's platform model; null = it is on none. */
  platformFiles: readonly string[] | null = null,
): Promise<T & { input: T['input'] & { runContext: AgentRunContext } }> {
  const sessionId = command.input.sessionId;
  const sandboxed = await sessionSandboxed(sessionId, command.input.sourceSessionId);
  // 这一家配对的桥接还在下载(#6394,只在用户的 CLI 升级后第一次)就等它 —— 这时 worker 还没开始起会话,
  // 启动进度里没有这一步,所以由这里经宿主的启动步骤事件报出去;命中随包 / 缓存时一条都不发。
  const runContext = await resolveLocalAgentRunContext(command.input.providerId, {
    role: 'acp',
    // Runtime-only forks have no database row; inherit the persistent source's credential binding.
    sessionId,
    sourceSessionId: command.input.sourceSessionId,
    cwd: command.input.cwd,
    ...(sandboxed ? { sandboxed } : {}),
    startRuntime: { signal },
    bridgeWait: {
      onWaiting: (bridge) =>
        events.emit(sessionStartStageChannel, {
          sessionId,
          stage: 'preparing-adapter',
          executable: bridge,
          since: Date.now(),
        }),
      onSettled: () => events.emit(sessionStartStageChannel, { sessionId, stage: null }),
    },
  });
  if (sandboxed) Object.assign(runContext, await planSandbox(command.input, runContext, platformFiles));
  return { ...command, input: { ...command.input,
    runContext: launchedReview && command.input.providerId === 'claude' ? withLaunchedReview(runContext, launchedReview) : runContext } };
}

export async function callSessionStart<T extends { success: boolean }>(
  start: () => Promise<T>,
  sessionId: string,
  credentialInjected: boolean,
  providerId?: string,
): Promise<T> {
  try {
    const result = await start();
    if (!result.success && runtimePorts) await applyStartToAuthExpiry({ providerId, sessionId, hostCredentials: credentialInjected,
      failure: 'error' in result ? result.error : undefined }, runtimePorts.authExpiryWriter);
    if (credentialInjected && !result.success) {
      await releaseEmdashPlatformSession(sessionId);
    }
    return result;
  } catch (error) {
    if (credentialInjected) await releaseEmdashPlatformSession(sessionId);
    throw error;
  }
}
/**
 * 把「这条会话起进程那一刻被带上哪几台 MCP server」写进会话记录(spec `mcp-session-toggle`)。
 *
 * ⚠️ 这是**事实**那一半。面板另有**意图**那一半(`用户当下的配置 ∖ 关闭集合`),
 * 两者会分岔,而分岔的方向都是界面撒谎 —— 见 `set-session-mcp-servers.ts` 抬头。
 *
 * ⚠️ 快照在**会话起来之后**取,而不是在 spawn 之前:这一条本身就是个近似
 * (咕咕读的是用户配置文件,不是 harness 报回来的装载结果),但**分岔窗口是亚秒级**,
 * 而它要防的那两种撒谎是**分钟到小时级**的。⇒ 这一格如实写在字段名与注释里,
 * ❌ 不把它叫成「已装载」——那是一句我们没有证据的话。
 *
 * 失败只 warn:它跑在启动成功之后,抛出去会把一次成功的启动变成失败,而写丢了只是
 * 面板这一次退回用意图算,下次重开自愈。代价不对称。
 */
export async function persistSessionMcpServers(
  sessionId: string,
  providerId: string,
  cwd: string,
  disabled: readonly string[] | undefined,
  appDelivery: SessionAppDelivery | undefined
): Promise<void> {
  try {
    // 按这条会话的目录读:分目录的那几层(Claude 的本地级 / 项目级)也是它起进程时带上的。
    const configured = await mcpService.listForAgent(providerId, cwd);
    const off = new Set(disabled ?? []);
    const names = configured
      .map((server) => server.name)
      // 咕咕自己那台不进面板,也不进这份事实 —— 面板与事实的可见域必须一致,
      // 否则用户会在"这条会话里有哪几台"里看到一台他从没装过、也关不掉的东西。
      .filter((name) => name !== GUGU_MCP_SERVER_NAME && !off.has(name));
    await setSessionMcpServers(sessionId, names, appDelivery);
  } catch (error) {
    log.warn('ACP runtime failed to record the session MCP server snapshot', {
      sessionId,
      error: String(error),
    });
  }
}

export async function persistReturnedProviderSessionId(sessionId: string, providerSessionId: string): Promise<void> {
  const result = await setProviderSessionId(sessionId, providerSessionId);
  // Unwritten, the session would run on while it is read without its agent's record, and the next start would open a
  // new agent session instead of resuming this one: the start fails, as a terminal session's does (`local-session.ts`).
  if (!result.success) {
    throw new Error(`ACP session ${sessionId} started, but its agent's session id ${providerSessionId} could not be written: ${result.error.type}`);
  }
  // 起来了 ⇒「引擎那边没有这条」不再成立(#7223:没聊过的常驻 agent 被同一个引擎新开了)。
  if (await clearProviderSessionMissing(sessionId, providerSessionId)) {
    log.info('ACP runtime cleared a stale missing mark after the session started', { sessionId });
  }
}

export async function persistProviderSessionMissing(
  sessionId: string,
  providerSessionId: string
): Promise<void> {
  const marked = await markProviderSessionMissing(sessionId, providerSessionId);
  if (!marked) {
    log.warn('ACP runtime did not mark a stale provider session as missing', {
      sessionId,
      providerSessionId,
    });
  }
}

/**
 * 渲染层的 `acp-wire:connect` 在开机那一刻就挂上,不等运行时起来:每次 connect 都先 `get()`。
 * 运行时第一次没起来 ⇒ 这次 connect 带着原始错误失败;界面上的 Try again 再 connect 一次,就是重新起它的那一次。
 */
function exposeRendererWire(): () => void {
  const hostIpc = getHostIpc();
  return exposeWireToWindows(
    {
      ipcMain: hostIpc.ipcMain,
      createMessageChannel: (event) => hostIpc.createMessageChannel(event),
    },
    () => acpWorker.get(),
    (handle) =>
      withTerminalOutputNegotiation(withValidation(acpApiContract, forwardController(acpApiContract, personStops(decorateRuntimeClient(handle.client))), runtimeWireValidationPolicy()), forwardController(acpRuntimeApiContract, handle.client)),
    { channel: ACP_WIRE_CHANNEL }
  );
}

/** A window's Stop retires insert cancellation attempts, not queued messages. */
function personStops(client: AcpRuntimeClient): AcpRuntimeClient {
  return {
    ...client,
    cancelTurn: async (input, meta) => {
      const { sessionLife } = await import('@main/core/sessions/session-life');
      sessionLife().stopTurn(input.sessionId);
      return client.cancelTurn({ ...input, personStop: true }, meta);
    },
  };
}

function runtimeWireValidationPolicy() {
  return import.meta.env.DEV ? 'full' : 'inputs';
}

export async function announceAgentVoiceCall(sessionId: string, active: boolean, voiceCallId: string, prompt?: string): Promise<boolean> {
  const client = await getAcpRuntimeClient();
  return (await client.announceSession({ sessionId, voiceCallId, voiceCallActive: active, ...(prompt ? { voiceCallPrompt: prompt } : {}) })).delivered;
}
