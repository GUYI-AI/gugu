import { sessionLife } from './session-life';
import { sessionNameFor } from './session-name';
import { randomUUID } from 'node:crypto';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { NEW_SESSION_PERMISSION_MODE, type GuguPermissionMode } from '@gugu/session-core/acp';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { sessionCreatedChannel } from '@shared/core/sessions/sessionEvents';
import { sessionBorn } from './session-born';
import {
  type Session,
  type SessionOrigin,
  type SessionRuntime,
} from '@shared/core/sessions/sessions';
import { getPlugin } from '../agents/plugin-registry';
import { forkRuntimes } from '../agents/fork-legs';
import { buildSessionRow } from './build-session-row';
import {
  composerPlatformModel,
  inheritSessionPlatformModel,
  recordSessionPlatformModel,
} from './platform-model-selection';
import { mountSpawnedSession } from './spawn-session';
import { resolveSession } from '../projects/utils';
import { sandboxAtBirth, sessionSandboxed } from '../acp/sandbox-plan';

/**
 * 在**已有的工作区**里再起一条会话:分叉,和 `agent.create`(身份先在云端建好的 agent)。派活不走这里,它与人新建同一条
 * 创建链路(orchestration/child-session.ts)。
 *
 * ❌ 它**不在** RPC 面上(见 controller.ts):对外只有一个创建动词 `sessionCreate.createSession`。
 * 它一旦开成入口,用户就能从缝里造出没有首轮的空会话 —— 那正是 spec session-resume 要消灭的东西。
 * 详见 [[agent-creation]] 与 [[session-resume]]。
 */
type AttachAgentToSessionParams = {
  id?: string;
  projectId: string;
  /** 来源会话的工作区:新会话和它共用同一份工作副本。 */
  workspaceId: string;
  provider: AgentProviderId;
  /** 这条会话是怎么来的 —— 新建(必带首轮)/ 分叉。口径见 SessionOrigin。 */
  origin: SessionOrigin;
  permissionMode?: GuguPermissionMode;
  model?: string;
  effort?: string;
  /**
   * composer 里选中的「咕咕提供的模型」。三态,口径见 SessionPlatformModel:
   * 缺席 = 这条路径没有 composer(分叉),回落 agent 级;null = 明确选了 harness;
   * 对象 = 平台模型。
   */
  platformModel?: { modelId: string } | null;
  /** The name the caller chose for the task (session-name.ts); absent = the engine default. */
  agentDisplayName?: string;
  runtime?: SessionRuntime;
  /** spec session-fork-share: provider-native session id to fork from (pty only). */
  forkFromProviderSessionId?: string;
};

export async function attachAgentToSession(
  params: AttachAgentToSessionParams
): Promise<Session> {
  const { origin } = params;
  const id = params.id ?? randomUUID();
  const sessionRuntime = params.runtime ?? 'pty';

  // spec session-fork-share:「任意会话可 fork」。两种 runtime 各有自己的分叉动作 ——
  // pty 走 `--resume <src> --fork-session --session-id <new>`(spawn 时当场用掉),
  // ACP 走 `session/fork`(懒启动,所以来源 id 要落进 config,见 buildSessionRow)。
  // 闸只管「这是不是一次真分叉」:没有来源会话 id、或这一家根本不支持分叉,就当场响亮地拒,
  // ❌ 不许静默开一条冒充分叉的新会话。
  if (origin.kind === 'fork') {
    if (!params.forkFromProviderSessionId) {
      throw new Error('fork needs the source provider session id');
    }
    if (!forkRuntimes(getPlugin(params.provider)).includes(sessionRuntime)) {
      throw new Error(`provider ${params.provider} does not support forking ${sessionRuntime} sessions`);
    }
  }

  // A fork runs as its source does; anything else is a new session (`agent.create`).
  const sandbox = origin.kind === 'fork'
    ? await sessionSandboxed(origin.forkedFrom.sessionId) || undefined
    : await sandboxAtBirth({ providerId: params.provider, runtime: sessionRuntime });

  // @@@2503 composer 平台模型 — 记在会话行**之前**落库:spawn 一发生,宿主的 pty 钩子就要按这条记录
  // 决定这次会话上不上平台中转,晚一步写等于第一次启动读不到选择。写失败就整单失败(此时还没有会话行,
  // 不会在界面上留下一个起不来的会话)。
  //
  // 分叉是零输入操作,照抄源会话,载荷里根本没有 composer 字段。所以这里替它把源会话的平台决策继承过来 ——
  // 否则一个跑在平台额度上的会话分叉出来会落进「从没决策过」,于是回退 agent 级、多半就是 BYOK,而 UI 上它自称
  // 继承了模型(#4366 的军训 case 就是这个形状)。源会话自己也没记录(存量会话)时继续什么都不记,回退语义原样传下去。
  // 派生路都走 `inheritSessionPlatformModel` 这一处(这里、派活的 prepareCreateSession、fork-capture 登记的引擎自开
  // 分叉),不是各自在调用点抄一份:抄第二份的那天,两处就开始分岔。
  // ❌ 不能写成 `composerPlatformModel(params) ?? 继承`:`??` 把「明确选了 harness」的 null 也当成
  // 空值,于是一个显式的 BYOK 选择会被源会话的平台记录顶掉。这里要分的正是 null 与 undefined。
  const agentDisplayName = await sessionNameFor(params.provider, params.agentDisplayName);
  const composerChoice = composerPlatformModel(params);
  if (composerChoice !== undefined) await recordSessionPlatformModel(id, composerChoice);
  else if (origin.kind === 'fork') await inheritSessionPlatformModel(id, origin.forkedFrom.sessionId);

  const [row] = await db
    .insert(sessions)
    .values(
      buildSessionRow({
        id,
        projectId: params.projectId,
        workspaceId: params.workspaceId,
        provider: params.provider,
        runtime: sessionRuntime,
        origin,
        permissionMode: params.permissionMode ?? NEW_SESSION_PERMISSION_MODE,
        model: params.model,
        effort: params.effort,
        agentDisplayName,
        forkFromProviderSessionId: params.forkFromProviderSessionId,
        sandbox,
        // 这条路自己就地 spawn(下面),所以落库即认领首次启动。
        claimsFirstSpawn: true,
      })
    )
    .returning();

  // 这条会话的运行时挂在它自己的 id 上:落行之后才挂得了。挂载失败 = 撤掉这一行再抛,❌ 留一条起不来的孤儿行。
  await mountSpawnedSession(params.projectId, id);

  // 出生在会话能开口(spawn)之前:之后的 hook 都排在它后面。
  const session = sessionBorn(row, 'attachAgentToSession');

  // ACP conversations start lazily on hydrateSession — no PTY session here.
  if (sessionRuntime !== 'acp') {
    /**
     * ⚠️ 首次启动失败时，这里**曾经**把刚落库的那一行整条删掉（withCompensation 的 compensate）。
     * 后果不是「回滚得干净」，而是**用户刚打的那句话连同这条会话一起凭空消失**：
     * 第一句话就存在这一行里（`initialPrompt` / `firstUtterance`），侧栏里什么都不剩、
     * 也没有任何提示（spec `session-always-openable`：「打不开」不是一种可接受的降级形态，
     * 而「连东西都没了」比打不开更坏）。
     *
     * 引擎起不来是**可以重来**的：PTY 腿有 `sessionStartupFailures` 账本 + 重试出口，
     * ACP 腿本来就是懒启动。所以这一行留着 —— 会话照常出现在列表里，带着那句话和一个重试。
     * 要不要删掉它是用户的决定，❌ 不由一次失败替他做。
     *
     * 失败仍然如实上抛（调用方据此写失败账本、界面据此给出重试），只是不再销毁证据。
     */
    const mounted = resolveSession(params.projectId, id);
    if (!mounted) throw new Error(`Session ${id} is not mounted`);
    try {
      // The first prompt and the fork source are on the row: Life starts a session it owns, the mechanism the rest.
      await sessionLife().startAndAwait(id);
    } catch (error) {
      log.error('attachAgentToSession: first spawn failed; keeping the session row for retry', {
        sessionId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      events.emit(sessionCreatedChannel, { session });
      throw error;
    }
  }

  events.emit(sessionCreatedChannel, { session });

  return session;
}
