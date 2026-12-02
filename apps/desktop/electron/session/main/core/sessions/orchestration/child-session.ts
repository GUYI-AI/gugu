import { sessionNameFor } from '../session-name';
import { machineLocalProjectOf } from '../../projects/project-public-id';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { resolveSession, resolveWorkspace } from '@main/core/projects/utils';
import { sessionService } from '@main/core/sessions/session-service';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import type { BirthGroup } from '@shared/core/sessions/create-session';
import { admitCreationTurns, bindIdentityThenCreate } from '../session-life-creation';
import { provisionStartIdentity } from '@main/core/acp/runtime-process/host';
import { unbindSessionAgent } from '@main/core/sessionpage/sessionpage-session-agent';
import { createStageLedger } from '@main/lib/stage-ledger';
import type { Session, SessionRuntime } from '@shared/core/sessions/sessions';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { providerConsumesStartupPrompt } from '@gugu/session-core/agents/plugins';
import { platformOptionId } from '@shared/platform-model-id';
import { getPlugin } from '../../agents/plugin-registry';
import { resolveSessionParent } from '../session-family';
import { attachAgentToSession, type InternalSessionRelations } from '../attach-agent-to-session';
import { archiveSession } from '../archiveSession';
import { sessionPlatformModel } from '../platform-model-selection';
import {
  recordDeliveredSessionDirectMessage,
  sendMessage,
} from '../sendMessage';
import { storedParent } from '../utils';
import { UNATTENDED_SESSION_PERMISSION_MODE } from '../unattended-session-autonomy';
import type { DeliveryEnvelope, SessionRow } from './types';
import { setSpawnStartupState, stopSessionTransport } from '../session-transport-stop';
import { rememberActivitySource, withActivitySource } from './activity-link';

/**
 * #4320 —— spawn/唤醒链路的分段账本。
 *
 * 这条链路此前一行阶段日志都没有：owner 实测一次 `session_spawn` 的 `tools/call` 走了 69.6s，而
 * `gugu-main.log` 里只有 `sessionpage/provision enqueued` 孤零零一行，它前后各是一段几十秒的空白。
 * **那段空白不是「什么都没发生」，是本层从不开口**（而且这半边默认只落 warn、落的是另一个文件，
 * 见 `stage-ledger.ts` 抬头）—— 归因因此只能靠猜。
 *
 * 预算的取法不是拍脑袋：spec session-graph 写死了 `spawn` **不得阻塞在引擎启动上**（本函数确实是
 * `void startSpawnedSession(...)`），所以工具动作本身只剩本机 DB 往返；跑过 3s 就已经与那条契约
 * 不符，值得当场留下分段。后台启动那段则用 #4181 报 still-running 的同一个 30s 节拍。
 */
export const SPAWN_ACTION_BUDGET_MS = 3_000;
const SPAWN_STARTUP_BUDGET_MS = 30_000;

async function startSpawnedSession(input: {
  /** The child's project — the caller's for a local spawn, the target project's for one sent from another machine. */
  projectId: string;
  session: Session;
  targetWorkspaceId: string;
  targetWorkspacePath: string;
  transport: SessionRuntime;
  initialPrompt?: string;
}): Promise<void> {
  // ACP: the creation turns are the session's first pending rows and session-life starts it. A startup failure is
  // the session's failed state with its stage and cause — the person's session is never archived for it.
  if (input.transport === 'acp') {
    await admitCreationTurns(input.session);
    return;
  }
  let transportStarted = false;
  const ledger = createStageLedger({
    scope: 'sessionpage/session-spawn',
    what: 'spawned session startup',
    fields: { sessionId: input.session.id, transport: input.transport },
    budgetMs: SPAWN_STARTUP_BUDGET_MS,
  });
  const mark = (stage: string, extra?: Record<string, unknown>) => ledger.mark(stage, extra);
  try {
    await sessionService.ensureSessionMounted(input.session.id);
    mark('session-mounted');
    const mounted = resolveSession(input.projectId, input.session.id);
    if (!mounted) throw new Error('spawned session workspace is not mounted');
    await mounted.sessions.startSession(
      input.session,
      undefined,
      false,
      input.initialPrompt,
      undefined,
    );
    transportStarted = true;
    mark('transport-started');

    await setSpawnStartupState(input.session.id, 'ready');
    mark('startup-state-ready');
    // A delegation left in the outbox goes out when the session turns live: each leg signals that at its own
    // boundary (spec delivery-routing「session-live 的产地」), so nothing is re-nudged here.
    ledger.settle({ outcome: 'started' });
  } catch (error) {
    ledger.settle({ outcome: 'failed' });
    const [row] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, input.session.id))
      .limit(1);
    if (row && transportStarted) {
      try {
        await stopSessionTransport(row);
      } catch (stopError) {
        log.error('spawn session failed to stop its started transport', {
          sessionId: input.session.id,
          error: stopError instanceof Error ? stopError.message : String(stopError),
        });
      }
    }
    if (row) {
      try {
        await archiveSession(input.projectId, input.session.id, { skipTransportStop: true, removeSocialIdentity: false });
      } catch (cleanupError) {
        log.error('spawn session failed to remove its session', {
          sessionId: input.session.id,
          error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        });
      }
    }
    log.error('spawned session startup failed after id was returned', {
      sessionId: input.session.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Who spawned a session, and whether it is listed under them — one rule for every spawn (session_spawn here and from
 * another machine, and an App's page an agent works, owner 10-14): the spawner is recorded always (who started it, and
 * 「连同子会话」 follows it). The already-authenticated spawner is the default parent; an explicit parent uses the same
 * ownership/cycle check as set_parent before creation. Project placement and spawn provenance remain separate.
 */
export async function spawnedBy(
  by: { localSessionId: string } | { deviceId: string; sessionId: string; agentUserId?: string; name?: string },
  parentId?: string | null,
): Promise<{ relations: Omit<InternalSessionRelations, 'spawnedByExtensionId'>; not_reached: string[] }> {
  const spawner = 'localSessionId' in by ? by : { deviceId: by.deviceId, sessionId: by.sessionId };
  const { parent, not_reached } = parentId === undefined
    ? { parent: spawner, not_reached: [] }
    : await resolveSessionParent(undefined, parentId);
  return {
    relations: { ...('localSessionId' in by ? { spawnedBySessionId: by.localSessionId } : { spawnedByRemote: by }), ...storedParent(parent) },
    not_reached,
  };
}

/** The `project` an agent named: a project id (its group; this machine's folder for it, project-public-id.ts) or a folder here. */
export async function namedPlacement(action: { project_id?: string; project_path?: string }) {
  if (action.project_id) return { project_id: await machineLocalProjectOf(action.project_id) };
  return action.project_path ? { project_path: action.project_path } : null;
}

/**
 * 项目 → 它的根工作区,child 就落在那里:与会话页「新建会话」、远端建会话同一步
 * (resolveProjectWorkspace:项目 id,或这台机器上的目录 —— 还不是项目的目录当场登记,不存在就说出来)。
 * 都不给 = 这台机器的隐式主目录项目。
 */
export async function projectRootPlacement(
  project: { project_id?: string; project_path?: string },
  what: string,
): Promise<{ projectId: string; workspaceId: string }> {
  const { resolveProjectWorkspace } = await import('../../session-timeline/create-session');
  const resolved = await resolveProjectWorkspace({ projectId: project.project_id, projectPath: project.project_path ?? '' });
  if (!resolved.ok) throw new Error(`${what} is not available: ${resolved.error.message}`);
  return { projectId: resolved.value.projectId, workspaceId: resolved.value.repositoryWorkspaceId };
}

/**
 * 建 child 的那一段 —— 本机 `session_spawn`、别的机器发来的 spawn(`runRemoteSessionAction`)与 App 的 `spawnAgent`
 * (`spawnSessionForApp`)共用。调用方已经把「在哪建、用哪家哪个模型、谁派的」全部定好并校验过;这里只做建:
 * 会话行 + 挂载 → 首句 → 起引擎。
 */
type CreateChildSessionInput = {
  /** ACP creation that needs its identity at once (an App spawn): bind it before the row exists. */
  bindIdentityFirst?: boolean;
  ledger: ReturnType<typeof createStageLedger>;
  projectId: string;
  /** child 在哪个工作区里干活。 */
  workspaceId: string;
  provider: AgentProviderId;
  transport: SessionRuntime;
  prompt: string;
  sourceLink?: string;
  title?: string;
  /** The first turn's envelope: the sending session's, or the App's. */
  envelope: DeliveryEnvelope;
  model: string | undefined;
  thinking?: string;
  platformModel: { modelId: string } | null | undefined;
  inheritPlatformModelFrom?: string;
  /** The chat it is born in (`chat_id`, an App's `chat`): joined when its identity is minted. */
  birthGroup?: BirthGroup;
  /** Answer once it has started (its identity is written then): an App names the agent by it. */
  awaitStart?: boolean;
  relations: InternalSessionRelations;
  signal?: AbortSignal;
};

async function resolveChildEffort(input: CreateChildSessionInput, thinking: string): Promise<string | undefined> {
  const { provider, transport } = input;
  const platform = input.platformModel ?? (input.platformModel === undefined && input.inheritPlatformModelFrom
    ? await sessionPlatformModel(input.inheritPlatformModelFrom) : null);
  const { resolveCreateEffort } = await import('../../session-timeline/create-session');
  const resolved = await resolveCreateEffort({
    harness: provider,
    sessionView: transport === 'pty' ? 'code' : 'general',
    model: platform ? platformOptionId(platform.modelId) : input.model,
    effort: thinking,
  });
  if (!resolved.ok) throw new Error(`${resolved.error.code}: ${resolved.error.message}`);
  return resolved.value ?? undefined;
}

function childStartupOf(input: CreateChildSessionInput, prompt: string) {
  const { provider, transport } = input;
  const sessionId = randomUUID();
  const messageId = randomUUID();
  const useProviderInitialPrompt =
    transport === 'pty' && providerConsumesStartupPrompt(
      getPlugin(provider).capabilities.prompt,
      transport,
    );
  const initialPrompt = useProviderInitialPrompt
    ? input.envelope(messageId, prompt)
    : undefined;
  // ACP startup prompts must enter the ACP cell so the provider turn is represented in the
  // task transcript. Claude ACP used to enqueue this as session-direct and then route it through
  // its rendezvous socket, bypassing the cell entirely (#4949). Keep the startup exception at the
  // declared ACP startup channel; subsequent messages use the same runtime prompt path.
  //
  // ⚠️ Every ACP harness, not only Claude (#6497). The startup queue is admitted when the runtime
  // record is created, so the cell never reads "ready, idle, empty" for a child that has a first
  // utterance. The outbox route used to deliver it only after start resolved; a chat opened during
  // spawn joins that same start, wakes up inside the gap, and the empty-cell guard (#4949) reported
  // a working child as "The engine could not start" (real Electron on dev: 4/4; the guard fired 37 ms
  // before the first turn began).
  const initialQueue = transport === 'acp'
    ? [{ text: input.envelope(messageId, prompt), origin: 'communication' as const, kind: 'session-direct' as const }]
    : undefined;
  return { sessionId, messageId, initialPrompt, initialQueue, needsOutbox: !initialPrompt && !initialQueue };
}

function attachChildForStartup(
  input: CreateChildSessionInput,
  startup: ReturnType<typeof childStartupOf>,
  details: { prompt: string; title: string | undefined; effort: string | undefined },
) {
  const { projectId, provider, transport } = input;
  const { sessionId, messageId, initialPrompt, initialQueue } = startup;
  const { prompt, title, effort } = details;
  // Providers whose declared prompt capability consumes the startup prompt (argv/stdin, not
  // `delivery-bridge`) receive the envelope at spawn time. Host-owned transports that declare
  // `startupDelivery: 'delivery-bridge'` — codex's app-server, opencode's serve/attach — have no argv
  // prompt slot and retain the durable startup outbox path below, delivering the first turn over their
  // own channel.
  //
  // 落行放在所有校验之后:任何一道校验抛了都不该留下一条会话。行落下之后当场挂载(挂不上就撤掉这一行再抛)。
  const attach = () => attachAgentToSession({
    id: sessionId,
    projectId,
    workspaceId: input.workspaceId,
    provider,
    // spec session-graph: an explicit title is the task's addressable name; absent = the engine default.
    agentDisplayName: title,
    permissionMode: UNATTENDED_SESSION_PERMISSION_MODE,
    model: input.model,
    effort,
    platformModel: input.platformModel,
    ...(input.inheritPlatformModelFrom ? { inheritPlatformModelFrom: input.inheritPlatformModelFrom } : {}),
    origin: { kind: 'create', firstUtterance: prompt },
    initialPrompt,
    initialQueue,
    ...(initialQueue ? { startupOrigin: 'session-page' as const, initialMessageId: messageId } : {}),
    ...(input.birthGroup ? { birthGroup: input.birthGroup } : {}),
    runtime: transport,
    deferStart: true,
  }, db, input.relations);
  return input.bindIdentityFirst && transport === 'acp'
    ? bindIdentityThenCreate(
      async () => {
        const cwd = (await resolveWorkspace(projectId, input.workspaceId))?.path;
        if (!cwd) throw new Error(`workspace ${input.workspaceId} is unknown`);
        const identity = await provisionStartIdentity({ sessionId, providerId: provider, projectId, cwd }, 'fresh', { agentDisplayName: title || undefined });
        if (!identity) throw new Error(`session ${sessionId} could not be given an identity`);
      },
      attach,
      () => unbindSessionAgent(sessionId, process.env))
    : attach();
}

/**
 * 建 child 的那一段 —— 本机 `session_spawn`、别的机器发来的 spawn(`runRemoteSessionAction`)与 App 的 `spawnAgent`
 * (`spawnSessionForApp`)共用。调用方已经把「在哪建、用哪家哪个模型、谁派的」全部定好并校验过;这里只做建:
 * 会话行 + 挂载 → 首句 → 起引擎。
 */
export async function createChildSession(input: CreateChildSessionInput): Promise<SessionRow> {
  const { ledger, projectId, provider, transport, signal } = input;
  const effort = input.thinking !== undefined ? await resolveChildEffort(input, input.thinking) : undefined;
  const prompt = withActivitySource(input.prompt, input.sourceLink);
  const mark = (stage: string, extra?: Record<string, unknown>) => ledger.mark(stage, extra);
  // Binding the identity first binds the name the task carries, so it is named here, by the one rule (session-name.ts).
  const title = input.bindIdentityFirst ? await sessionNameFor(provider, input.title) : input.title?.trim() || undefined;
  // A gugu-spawned child is a chat member, not a session-page session with a person present to answer
  // permission prompts. Its autonomy is therefore decided here, once, before either transport sees it.
  // Keep the session-page composer's durable choice unchanged; only this delegated child is fully automatic.

  const startup = childStartupOf(input, prompt);
  const { sessionId, messageId, initialPrompt, initialQueue, needsOutbox } = startup;
  signal?.throwIfAborted();
  const created = attachChildForStartup(input, startup, { prompt, title, effort });
  const session = await created.catch((error: unknown) => {
    ledger.settle({ outcome: 'failed' });
    throw error;
  });
  mark('child-session-created', { sessionId });
  try {
    signal?.throwIfAborted();
    if (input.sourceLink) await rememberActivitySource(sessionId, input.sourceLink);
    // ACP startup is session-life's own projection; only other runtimes keep this config flag (until ⑤).
    if (transport !== 'acp') await setSpawnStartupState(sessionId, 'starting');
  } catch (error) {
    await archiveSession(projectId, sessionId, { skipTransportStop: true, removeSocialIdentity: false });
    ledger.settle({ outcome: 'failed' });
    throw error;
  }
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
  if (!row) throw new Error('spawned session disappeared before startup');
  if (needsOutbox) {
    try {
      signal?.throwIfAborted();
      await sendMessage({
        projectId,
        sessionId,
        clientMessageId: messageId,
        text: input.envelope(messageId, prompt),
        kind: 'session-direct',
        // spawn 契约:child 结构上尚未 live,首消息使用唯一允许的 durable startup outbox 例外。
        queuedStartupDelegation: true,
      });
    } catch (error) {
      await archiveSession(projectId, sessionId, { skipTransportStop: true, removeSocialIdentity: false });
      ledger.settle({ outcome: 'failed' });
      throw error;
    }
  } else if (!initialQueue) {
    // Native argv/stdin delivery replaces the outbox transport, but the child conversation still
    // needs the durable entity row used by the chat/task transcript. Recording it is independent
    // from provider startup, so a failed spawn never erases what the caller sent. An ACP child's first
    // turn gets that row from its pending row (admitted below, with the same id): one writer only.
    recordDeliveredSessionDirectMessage(
      { sessionId },
      { id: messageId, text: initialPrompt! },
    );
  }
  if (needsOutbox) mark('delegation-enqueued', { sessionId });
  // Startup runs after the durable child + delegation are visible. Its result is observed by get
  // through the same runtime/PTY sources; this call is intentionally not awaited by the MCP action.
  const mounted = resolveSession(projectId, sessionId);
  if (!mounted) throw new Error('spawned session is not mounted');
  const started = startSpawnedSession({
    projectId,
    session,
    targetWorkspaceId: input.workspaceId,
    targetWorkspacePath: mounted.sessionPath,
    transport,
    initialPrompt,
  });
  if (input.awaitStart) await started;
  ledger.settle({ sessionId });
  return row;
}
