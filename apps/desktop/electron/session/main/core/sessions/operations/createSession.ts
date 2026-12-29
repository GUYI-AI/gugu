import { NEW_SESSION_PERMISSION_MODE } from '@gugu/session-core/acp';
import { sessionNameFor } from '../session-name';
import { sandboxAtBirth } from '../../acp/sandbox-plan';
import { mcpLibraryService } from '@main/core/mcp-library/service';
import { assertTerminalModeAllowed } from '@main/core/settings/terminal-visibility';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { err, ok, type Result } from '@gugu/session-shared';
import {
  composerPlatformModel,
  sessionPlatformModel,
  type SessionPlatformModel,
  writeSessionPlatformModel,
} from '@main/core/sessions/platform-model-selection';
import { buildSessionRow, type InternalSessionRelations } from '@main/core/sessions/build-session-row';
import { bindBirthIdentity } from '@main/core/sessions/session-birth-identity';
import { sessionBorn } from '@main/core/sessions/session-born';
import {
  checkLocalHarnessAvailable,
} from '@main/core/sessions/impl/harness-availability';
import { resolveProjectFolder } from '@main/core/projects/operations/project-folders';
import { projectManager } from '@main/core/projects/project-manager';
import { db, type DrizzleTx } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { SessionRow } from '@main/db/schema';
import { events } from '@main/lib/events';
import { sessionCreatedChannel } from '@shared/core/sessions/sessionEvents';
import type {
  CreateSessionError,
  CreateSessionParams,
  CreateSessionSuccess,
} from '@shared/core/sessions/create-session';

type ConvInsert = typeof sessions.$inferInsert;

/**
 * @@@5173 建会话之前先确认引擎此刻起得来。
 *
 * 只对**本机**会话提问:判据用本机执行上下文,拿它去回答一个远端项目的问题会得到另一台机器的答案
 * (本机没装 = 挡掉一个在远端完全正常的会话)。远端项目维持既有行为。
 */
async function preflightCreation(
  ic: InitialSession, codexPreflightPassed: boolean, above?: InternalSessionRelations,
): Promise<Result<{ sandbox: true | undefined }, CreateSessionError>> {
  const unavailable = ic.origin?.kind === 'import' ? undefined
    : await preflightCodex(ic, codexPreflightPassed) ?? await unavailableHarness(ic.provider);
  if (unavailable) return err(unavailable);
  try {
    await assertTerminalModeAllowed(ic.type ?? 'pty');
    return ok({ sandbox: await sandboxAtBirth({
      providerId: ic.provider, runtime: ic.type ?? 'pty', asked: ic.sandbox, above: [above?.spawnedBySessionId, above?.parentSessionId],
    }) });
  } catch (error) {
    return err({ type: 'provision-failed', message: error instanceof Error ? error.message : String(error) });
  }
}

async function unavailableHarness(provider: string): Promise<CreateSessionError | undefined> {
  const unavailable = await checkLocalHarnessAvailable(provider);
  if (unavailable) return { type: 'harness-unavailable', ...unavailable };
}

async function preflightCodex(ic: InitialSession, alreadyPassed: boolean): Promise<CreateSessionError | undefined> {
  if (ic.provider !== 'codex' || alreadyPassed) return;
  const [{ resolveLocalAgentRunContext }, { AgentInstallFailedError }] = await Promise.all([
    import('../../agents/agent-run-context'), import('../../agents/ensure-agent-installed'),
  ]);
  try {
    await resolveLocalAgentRunContext('codex', { role: ic.type === 'acp' ? 'acp' : 'tui', startRuntime: { preflightOnly: true } });
  } catch (error) {
    if (!(error instanceof AgentInstallFailedError)) throw error;
    return { type: 'harness-unavailable', reason: 'install-failed', providerId: 'codex', harnessName: 'Codex', detail: error.message,
      // The kind and its facts for the wording; the tool's own words (cause, output) stay in the log.
      ...(!(error.cause instanceof Error) && { installError: JSON.parse(JSON.stringify(error.cause, (k, v) => k === 'cause' || k === 'output' ? undefined : v)) }) };
  }
}

type InitialSession = NonNullable<CreateSessionParams['sessionConfig']['initialSession']>;

/** What only the host may say about a creation, never a client (`CreateSessionParams`): a session made by a session or an App. */
type SessionLineage = {
  relations: InternalSessionRelations;
  /** Absent a choice of its own, it runs on this session's model decision. */
  inheritPlatformModelFrom?: string;
  /** It works in its caller's own folder, which need not be one of the project's (an assistant's directory, an old worktree). */
  sharesCallerFolder?: boolean;
};

interface PreparedCreateSession {
  params: CreateSessionParams;
  workspaceId: string;
  convInsert: ConvInsert;
  /** Created in a chat: the chat's answer (session-birth-identity.ts); null = created in no chat. */
  admitted: Promise<void> | null;
  /** The composer's model decision, written with the row; undefined = none was made. */
  modelChoice: SessionPlatformModel | undefined;
}

/**
 * Performs all async preparation for creating a session (project validation, workspace
 * resolution). Returns a `PreparedCreateSession` that can be committed synchronously
 * inside a Drizzle transaction via `commitCreateSession`.
 */
export async function prepareCreateSession(
  params: CreateSessionParams, codexPreflightPassed = false, lineage?: SessionLineage
): Promise<Result<PreparedCreateSession, CreateSessionError>> {
  if (!projectManager.getProject(params.projectId)) {
    return err({ type: 'project-not-found' });
  }
  const ic = params.sessionConfig.initialSession;
  // 建会话就是建它的首轮会话:没有它就没有可建的东西。这是调用方的错,不是用户能遇到的状态。
  if (!ic) throw new Error('createSession: a session is created together with its initial agent config');

  // @@@5173 引擎不可用时不要建出一条起不来的会话。
  // 这里是**唯一**的创建动词(见 sessions/controller.ts),而下面所有落库都在 commitCreateSession
  // 的事务里 —— 在这一步返回失败,库里一行都不会写,用户也就没有需要手动删的残骸。
  // 判据现场重跑,❌ 不读依赖探针那份启动时快照:快照回答的是「早些时候装没装」,而本 bug 正是
  // 运行中被换掉 —— 快照说可用,闸就放行了。
  const preflight = await preflightCreation(ic, codexPreflightPassed, lineage?.relations);
  if (!preflight.success) return preflight;

  const { workspaceId } = params.workspaceConfig.workspace;
  // #7341 会话只在这个项目自己的文件夹里开工:根目录,或挂在它下面的文件夹(会话就在那个文件夹的路径里跑,
  // 见 workspace-bootstrap-service)。从前这里照抄 id 不核对:抄进一个别的项目的工作区,会话就跑去那里。
  // ❌ 也不悄悄换成根目录 —— 用户点的是哪个文件夹,就得在哪个文件夹;不在这个项目里就说出来。
  const folder = lineage?.sharesCallerFolder || await resolveProjectFolder(params.projectId, workspaceId);
  if (!folder) {
    return err({
      type: 'provision-failed',
      message: `工作区 ${workspaceId} 不是项目 ${params.projectId} 的文件夹:既不是它的根目录,也没有挂在它下面`,
    });
  }

  const agentDisplayName = await sessionNameFor(ic.provider as AgentProviderId, ic.title);
  // Created in a chat: its identity is bound now and the chat answers while the creation goes on (session-birth-identity.ts).
  let admitted: Promise<void> | null = null;
  let agentUserId: string | undefined;
  if (params.birthGroup) {
    try {
      ({ admitted, agentUserId } = await bindBirthIdentity({
        sessionId: ic.id, providerId: ic.provider, projectId: params.projectId, workspaceId,
        displayName: agentDisplayName, runtime: ic.type ?? 'pty', birthGroup: params.birthGroup,
      }));
    } catch (error) {
      return err({ type: 'provision-failed', message: error instanceof Error ? error.message : String(error) });
    }
  }

  // @@@2503 composer 平台模型 — 首轮会话由 composer 拍板,选择记在会话上。和会话行同一个事务写下(commitCreateSession):编号已被占用的创建改不到已建好的那个。
  // 载荷里没有这个字段(自动化建的会话)= 没有 composer 决策 → 什么都不记,沿用 agent 级默认;派生的会话跟着源会话的记录走。
  const platformModel = composerPlatformModel(ic);
  const modelChoice = platformModel !== undefined ? platformModel : lineage?.inheritPlatformModelFrom ? await sessionPlatformModel(lineage.inheritPlatformModelFrom) : undefined;
  // 会话行只有一处构造(buildSessionRow):这里曾经抄着另一份,于是 config、出生状态、
  // session_id 三处各自漂移。闸也在那里 —— 新建不带首轮当场抛。
  const convInsert = buildSessionRow({
    id: ic.id,
    projectId: params.projectId,
    workspaceId,
    ...(params.sessionConfig.linkedIssue && { linkedIssue: params.sessionConfig.linkedIssue }),
    ...(params.automationRunId && { automationRunId: params.automationRunId }),
    agentDisplayName,
    agentUserId,
    provider: ic.provider as AgentProviderId,
    runtime: ic.type ?? 'pty',
    origin: ic.origin,
    permissionMode: ic.permissionMode ?? NEW_SESSION_PERMISSION_MODE,
    model: ic.model,
    effort: ic.effort,
    ...(ic.fastMode !== undefined ? { fastMode: ic.fastMode } : {}),
    contextChoice: ic.contextChoice,
    // 资源库 → MCP:每条新任务都带「默认启用」的那几台 —— 资源库的开关是唯一的控制点。
    libraryMcp: (await mcpLibraryService.list()).filter((server) => server.enabledByDefault).map((server) => server.name),
    initialPrompt: ic.initialPrompt,
    initialQueue: ic.initialQueue,
    startupOrigin: ic.startupOrigin,
    initialMessageId: ic.initialMessageId,
    taskChatId: ic.taskChatId,
    ...(params.birthGroup && { birthGroup: params.birthGroup }),
    ...(params.birthExpert && { birthExpert: params.birthExpert }),
    ...lineage?.relations,
    ...preflight.data,
    // 首启由 hydrateSession 做(工作区要先 provision 完),所以这一行落库时**不**认领
    // session_id —— 那把尺子留给 hydrate 用。
    claimsFirstSpawn: false,
  });

  return ok({ params, workspaceId, convInsert, admitted, modelChoice });
}

/** The chat's answer to a creation in it, as a create result: a refusal carries the chat's reason. */
export async function creationAdmitted(prepared: PreparedCreateSession): Promise<Result<void, CreateSessionError>> {
  try {
    await prepared.admitted;
    return ok(undefined);
  } catch (error) {
    return err({ type: 'provision-failed', message: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Synchronously runs the session insert within the provided transaction.
 * Must be called with a `PreparedCreateSession` from `prepareCreateSession`. Returns the raw row;
 * call `finalizeCreateSession` after the transaction commits to build the result and emit
 * side-effect events.
 */
export function commitCreateSession(prepared: PreparedCreateSession, tx: DrizzleTx): SessionRow {
  const [convRow] = tx.insert(sessions).values(prepared.convInsert).returning().all();
  if (prepared.modelChoice !== undefined) writeSessionPlatformModel(tx, convRow!.id, prepared.modelChoice);
  return convRow;
}

/**
 * Builds the `CreateSessionSuccess` result and emits post-commit side-effect events.
 * Call this after the transaction that ran `commitCreateSession` has committed.
 */
export function finalizeCreateSession(
  prepared: PreparedCreateSession,
  convRow: SessionRow
): CreateSessionSuccess {
  // 出生排在这条会话的任何事件之前。新建带首轮 ⇒ 出生即 working,
  // ❌ 不再补发一条首句的 start:running 时 start 翻成空,它对读数从来不起作用。
  const session = sessionBorn(convRow, 'createSession');
  events.emit(sessionCreatedChannel, { session });
  return { session };
}

function commitPrepared(prepared: PreparedCreateSession): CreateSessionSuccess {
  let convRow!: SessionRow;
  db.transaction((tx) => {
    convRow = commitCreateSession(prepared, tx);
  });
  return finalizeCreateSession(prepared, convRow);
}

/** A creation that writes its row only: nothing to overlap with the chat's answer, so it waits before writing. */
export async function createSession(
  params: CreateSessionParams
): Promise<Result<CreateSessionSuccess, CreateSessionError>> {
  const prepared = await prepareCreateSession(params);
  if (!prepared.success) return prepared;
  const admitted = await creationAdmitted(prepared.data);
  if (!admitted.success) return admitted;
  return ok(commitPrepared(prepared.data));
}

/**
 * A creation whose caller starts it right away (createAndProvision, a spawn): the row is written now, and the chat's answer is
 * returned to await alongside the start. A refusal is the caller's to take back (withdrawRefusedCreation). In a chat its
 * creator saw full the answer has come first (bindBirthIdentity), so a refusal never reaches here.
 */
export async function createSessionStartingNow(
  params: CreateSessionParams, lineage?: SessionLineage
): Promise<Result<{ created: CreateSessionSuccess; admitted: Promise<Result<void, CreateSessionError>> }, CreateSessionError>> {
  const prepared = await prepareCreateSession(params, false, lineage);
  if (!prepared.success) return prepared;
  return ok({ created: commitPrepared(prepared.data), admitted: creationAdmitted(prepared.data) });
}
