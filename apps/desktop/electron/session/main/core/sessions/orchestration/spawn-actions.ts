import { machineLocalProjectsOf, machineOutwardProjectIds } from '../../projects/project-public-id';
import { getProjectById } from '../../projects/operations/getProjects';
import {
  sessionpageProjectGroupForSession,
} from '@main/core/sessionpage/sessionpage-session-agent';
import type { RemoteSessionCaller, AppSpawnAction } from '@gugu/session-core/session-record/contract';
import { appDeviceId } from '@shared/extensions/machine-call';
import { sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import { createStageLedger } from '@main/lib/stage-ledger';
import {
  sessionpageLegOfView,
  type SessionRuntime,
} from '@shared/core/sessions/sessions';
import { encodeTypedId } from '@gugu/core/shared/typedId.mjs';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { platformOptionId } from '@shared/platform-model-id';
import { getPlugin } from '../../agents/plugin-registry';
import { sessionPlatformModel } from '../platform-model-selection';
import { mapSessionRowToSession } from '../utils';
import type {
  DeliveryEnvelope,
  SessionAction,
  SessionCallerContext,
  SessionMessageRoute,
  SessionRow,
  SessionSnapshot,
} from './types';
import { sessionModel, snapshot, transportOf } from './rows';
import { envelopeOf, localEnvelopeSender, remoteEnvelopeSender } from './envelope';
import { assertOfferedHarness, assertSpawnableSurface, callerChildHarnessDefault } from './harness-gates';
import { carriedPlatformModel, newSessionEngine, newSessionMemory, resolveSpawnModelSelection, spawnModelSelection } from './model-choice';
import { SPAWN_ACTION_BUDGET_MS, createChildSession, namedPlacement, projectRootPlacement, spawnedBy } from './child-session';

type SpawnAction = Extract<SessionAction, { action: 'spawn' }>;

async function placementForLocalSpawn(
  context: SessionCallerContext,
  callerWorkspaceId: string,
  action: SpawnAction,
) {
  // #5665 child 是一条独立会话,这里选的只是它的工作目录:缺省和调用者共用同一份工作副本;点名了项目就落那个
  // 项目的根工作区(与会话页新建会话同一步)。
  const named = await namedPlacement(action);
  if (named) return projectRootPlacement(named, `project ${action.project_path ?? action.project_id}`);
  return { projectId: context.projectId, workspaceId: callerWorkspaceId };
}

async function modelForLocalSpawn(
  context: SessionCallerContext,
  caller: SessionRow,
  action: SpawnAction,
  transport: SessionRuntime,
  signal?: AbortSignal,
) {
  const callerSession = mapSessionRowToSession(caller);
  // #7199 没传 harness:先看发起这个 agent 自己配的「子 agent 默认 harness」,配了且与自己不同就当作点名了它
  // (模型随之按「点名了 harness」那条规则走:平台模型那家也有就跟过去);没配才继承调用方。
  const requestedHarness = action.harness?.trim() || (await callerChildHarnessDefault(caller.id, callerSession.providerId));
  const requestedModel = action.model?.trim() || undefined;
  const provider = requestedHarness
    ? assertOfferedHarness(requestedHarness)
    : callerSession.providerId;
  await assertSpawnableSurface(provider, transport);
  // 选中的模型是哪一组 —— `platform:` 前缀是唯一的分界(与 composer 下拉、运行模型面板同一套编码)。
  // 平台那一条必须在**同一 (harness, transport)** 的目录里,不然就是「界面说咕咕、实际烧用户 Key」那类错账。
  signal?.throwIfAborted();
  // 点名了 harness、没点模型:调用方的平台模型那家也有就跟过去(carriedPlatformModel)。
  const callerPlatform = requestedHarness && !requestedModel ? await sessionPlatformModel(context.sessionId) : null;
  const selection =
    (callerPlatform ? await carriedPlatformModel(platformOptionId(callerPlatform.modelId), provider, transport) : null)
    ?? (await resolveSpawnModelSelection(provider, transport, requestedModel));
  return {
    provider,
    selectionKind: selection.kind,
    // With no override, preserve the caller's native model. Selecting a model explicitly is a new model
    // decision; naming only a harness keeps the caller's platform model when that harness offers it
    // (carriedPlatformModel), otherwise it is that harness's own default.
    //
    // 选了咕咕平台模型时 `model` 必须留空:模型由网关签发的 token 钉死,再往会话行上写一个
    // harness 自家的模型只能与它矛盾(composer 那侧同一口径 —— 选中平台模型时 harness model 恒为 null)。
    model: selection.kind === 'gugu'
      ? undefined
      : selection.model ?? (requestedHarness ? undefined : callerSession.model),
    platformModel:
      selection.kind === 'gugu'
        ? { modelId: selection.modelId }
        : requestedHarness || requestedModel
          ? null
          : undefined,
  };
}

function localSpawnMessageRoute(
  childId: string,
  projectGroup: Awaited<ReturnType<typeof sessionpageProjectGroupForSession>>,
  sameProject: boolean,
): SessionMessageRoute {
  const childAddress = encodeTypedId('session', childId);
  // child 是本项目里生出来的，因此和 caller 同属这个群（[[agent-provisioning]] 的入群是它 session
  // start 的一步）。点名了别的项目时 child 入的是那个项目的群，caller 不在里面 ⇒ 只有点对点。
  //
  // 收件人用 child 的 **typed session 地址**，不是它的 user id —— 后者要到它自己 session start 才
  // 铸出来，而 spec 写死 `spawn` 的返回不得阻塞在引擎启动上。`to_user_ids` 收这一形并在**发送
  // 那一刻**解析（#4631 把「收件人怎么写」统一成 typed address，这一格是最后并进来的一个）。
  // ⚠️ 少了这一格这条路由就是错的：群里无寻址的发言**唤不醒**任何人（`agentInboxReader` 的广播分支
  // 要求发信人不是 agent），而 im 那道裸名守卫只在正文点了名字时才响 —— 那就成了「发成功了、没人醒」。
  return projectGroup.kind === 'group' && sameProject
    ? {
        tool: 'message_send',
        chat_id: projectGroup.groupChatId,
        to_user_ids: [childAddress],
      }
    : { tool: 'session_message', to: [childAddress] };
}

export async function spawnSession(
  context: SessionCallerContext,
  action: SpawnAction,
  caller: SessionRow,
  signal?: AbortSignal,
): Promise<SessionSnapshot> {
  signal?.throwIfAborted();
  const ledger = createStageLedger({
    scope: 'sessionpage/session-spawn',
    what: 'session spawn action',
    fields: { callerSessionId: context.sessionId },
    budgetMs: SPAWN_ACTION_BUDGET_MS,
  });
  const mark = (stage: string, extra?: Record<string, unknown>) => ledger.mark(stage, extra);
  const prompt = action.prompt.trim();
  if (!prompt) throw new Error('prompt is required');

  if (!caller.workspaceId || caller.workspaceId !== context.workspaceId) {
    throw new Error('current session workspace is not ready');
  }

  const { projectId, workspaceId } = await placementForLocalSpawn(context, caller.workspaceId, action);
  signal?.throwIfAborted();

  // Shape is the caller's unless the agent asked for the other one — the same inheritance the provider,
  // model and autonomy below already follow.
  const transport: SessionRuntime = action.transport ?? transportOf(caller);
  const { provider, selectionKind, model, platformModel } =
    await modelForLocalSpawn(context, caller, action, transport, signal);
  mark('model-selection-resolved', { source: selectionKind });
  signal?.throwIfAborted();

  // 回执里的通道由这一格决定，所以在建出任何东西之前就把它读定：读失败要在这里 fail loud，
  // ❌ 不能在 child 已经建好之后才炸，更不能吞掉错误悄悄退回点对点——那正是本来的 bug。
  // 读的是本机花名册文件，不进云端、不等引擎启动（spec:`spawn` 的返回不得阻塞在引擎启动上）。
  const projectGroup = await sessionpageProjectGroupForSession(context.sessionId, process.env);
  mark('project-group-resolved', {
    // ❌ 别折成一个 hasGroup:false —— 「这条会话本来就没项目」与「压根查不到它的花名册记录」
    // 落地都是退回点对点,但只有前者是对的,归因得能分开(见 SessionpageProjectGroup 的抬头)。
    group: projectGroup.kind === 'group' ? 'yes' : projectGroup.reason,
  });
  signal?.throwIfAborted();

  const { relations, not_reached } = await spawnedBy({ localSessionId: context.sessionId }, action.parent_session_id);
  const row = await createChildSession({
    ledger,
    projectId,
    workspaceId,
    provider,
    transport,
    prompt,
    title: action.title,
    thinking: action.thinking,
    sourceLink: action.source_link,
    envelope: envelopeOf(await localEnvelopeSender(caller)),
    // 带 chat_id 开的子会话是派出去干活的:任务座位(不发入群提示)。
    ...(action.chat_id ? { birthGroup: { chatId: action.chat_id, asTask: true } } : {}),
    model,
    platformModel,
    // #4366 「child 照常继承 caller 的模型」是**两条**事实，不是一条。`sessions.model` 只记
    // harness 自家的模型；caller 跑在咕咕平台模型上时那一列**故意是空的**（模型由网关签发的 token
    // 钉死，见 build-create-session-params），说明模型的是那条 per-session 平台决策。只抄前者，等于
    // 对着平台会话抄了个 null：child 回退 agent 级配置，而一个刚 provision 出来的身份没有那份配置
    // —— 落地就是 BYOK，也就是 owner 在军训 case 里看到的「总教官跑 gpt-5.6-luna，派出去的 agent
    // 跑 harness 默认模型」。派生路径共用 attachAgentToSession 那一处继承，这里只说源是谁。
    inheritPlatformModelFrom: context.sessionId,
    relations,
    signal,
  });
  return {
    ...snapshot(row, {}, await sessionModel(row), await machineOutwardProjectIds()),
    ...(not_reached.length ? { not_reached } : {}),
    message_route: localSpawnMessageRoute(row.id, projectGroup, projectId === context.projectId),
  };
}

/**
 * `gugu.dispatch(prompt, { to: { new: true }, spawn })`: an App starts a session of its own as the
 * person starts one — where it names (`project`: an id, or a folder here; none: this machine's home project), on what it
 * names (`harness`, `model`, `transport`, the words `session_spawn` takes), else as the person's new session would be
 * (`newSessionEngine`, `newSessionMemory`); born in `chat` when it names one. The one spawn core `session_spawn` uses; the first turn is
 * the App's envelope, and the row records the App (`spawnedByExtensionId`: its `own` agents). `bySession`: the session of
 * the agent that works the App's page (owner 10-14) — recorded as who spawned it, by the rule session_spawn's are.
 */
type AppSessionSpawnInput = AppSpawnAction['spawn'] & {
  extensionId: string;
  extensionName?: string;
  bySession?: string;
  envelope: DeliveryEnvelope;
  prompt: string;
};

async function modelForAppSpawn(input: AppSessionSpawnInput) {
  const requestedHarness = input.harness?.trim() || undefined;
  const requestedModel = input.model?.trim() || undefined;
  // A harness named is that one, offered here — as session_spawn takes it; none named is the new-session box's answer.
  const memory = await newSessionMemory();
  const provider = requestedHarness ? assertOfferedHarness(requestedHarness) : await newSessionEngine(memory);
  // The box's shape on that engine's own legs; on the engine it last started, the model it started with.
  const transport: SessionRuntime = input.transport
    ?? (sessionpageLegFor(getPlugin(provider).capabilities.sessionBundle.sessionpage, sessionpageLegOfView(memory.sessionView)) === 'acp' ? 'acp' : 'pty');
  await assertSpawnableSurface(provider, transport);
  const last = !requestedHarness && memory.lastStarted?.provider === provider ? memory.lastStarted : null;
  const selection = await spawnModelSelection(provider, transport, requestedModel, last);
  return {
    provider,
    transport,
    model: selection.kind === 'gugu' ? undefined : selection.model,
    platformModel: selection.kind === 'gugu' ? { modelId: selection.modelId } : requestedHarness || requestedModel || last ? null : undefined,
  };
}

export function spawnSessionForApp(input: AppSessionSpawnInput & { device?: undefined }): Promise<SessionRow>;
export function spawnSessionForApp(input: AppSessionSpawnInput): Promise<SessionRow | { agentId: string }>;
export async function spawnSessionForApp(input: AppSessionSpawnInput): Promise<SessionRow | { agentId: string }> {
  if (input.device !== undefined) {
    const deviceId = appDeviceId(input.device);
    const { otherMachines } = await import('../session-family');
    if (!(await otherMachines().isThisDevice(deviceId))) {
      if (!input.extensionName) throw new Error('App spawn needs the installed App name');
      const { title, harness, model, transport, project, chat } = input;
      return await otherMachines().appSpawn({ extensionId: input.extensionId, extensionName: input.extensionName }, deviceId, {
        action: 'spawn', prompt: input.prompt, spawn: { title, harness, model, transport, project, chat },
      });
    }
  }
  const ledger = createStageLedger({
    scope: 'sessionpage/session-spawn',
    what: 'App spawn',
    fields: { extensionId: input.extensionId },
    budgetMs: SPAWN_ACTION_BUDGET_MS,
  });
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error('prompt is required');
  const project = input.project?.trim();
  const { projectId, workspaceId } = await projectRootPlacement(
    project ? (/[/\\~]/.test(project) ? { project_path: project } : { project_id: project }) : {},
    project ? `project ${project}` : 'this machine\'s home project',
  );
  const { provider, transport, model, platformModel } = await modelForAppSpawn(input);
  const row = await createChildSession({
    ledger,
    projectId,
    workspaceId,
    provider,
    transport,
    prompt,
    title: input.title,
    envelope: input.envelope,
    model,
    platformModel,
    ...(input.chat ? { birthGroup: { chatId: input.chat, asTask: false } } : {}),
    awaitStart: true,
    bindIdentityFirst: true,
    relations: {
      ...(input.bySession ? (await spawnedBy({ localSessionId: input.bySession })).relations : { parentSessionId: null }),
      spawnedByExtensionId: input.extensionId,
    },
  });
  return row;
}

async function placementForRemoteSpawn(caller: RemoteSessionCaller, action: SpawnAction) {
  const named = await namedPlacement(action);

  // 跨机默认与人在项目里选设备一样,按同一项目群找本机项目,落在根工作区。
  // 没有关联仍走原任务工作区,但回执要说清原因与关联入口。
  let matchedProjectId: string | undefined;
  if (!named && caller.groupChatId) {
    [matchedProjectId] = await machineLocalProjectsOf(caller.groupChatId);
  }
  const { projectId, workspaceId } = await projectRootPlacement(
    named ?? (matchedProjectId ? { project_id: matchedProjectId } : {}),
    named ? `project ${action.project_path ?? action.project_id} on this machine` : 'default project on this machine',
  );
  let projectNote: string | undefined;
  if (!named) {
    const project = await getProjectById(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    projectNote = matchedProjectId
      ? `Project "${project.name}" (root workspace, matched the caller's project group).`
      : caller.groupChatId
        ? `Task workspace "${project.name}": this device has no local project associated with the caller's project group. Use project_add_device to associate a folder first.`
        : `Task workspace "${project.name}" (no caller project group supplied).`;
  }
  return { projectId, workspaceId, projectNote };
}

function harnessForRemoteSpawn(caller: RemoteSessionCaller, action: SpawnAction) {
  // #7199 没传 harness:先用发起方 agent 配的子 agent 默认(随自述带来,与本机 spawn 同一条规则),没配才继承。
  const configuredHarness = action.harness?.trim() ? undefined : caller.childHarness?.trim() || undefined;
  const requestedHarness = action.harness?.trim() || configuredHarness;
  const inheritedHarness = caller.harness?.trim() || undefined;
  const harnessId = requestedHarness ?? inheritedHarness;
  if (!harnessId) {
    throw new Error('the calling session has no harness to inherit; pass harness from session_list_harnesses with device');
  }
  // 继承来的 / 配置来的 harness 是另一台机器的事实,这台未必提供 ⇒ 同样过「提供」这道闸,并说清从哪来的。
  try {
    return { provider: assertOfferedHarness(harnessId), requestedHarness };
  } catch {
    const source = configuredHarness
      ? " (the calling agent's default for sub-agents)"
      : requestedHarness ? '' : ' (inherited from the calling session)';
    throw new Error(
      `harness '${harnessId}'${source} is not offered on this machine; `
      + 'pick one from session_list_harnesses with the same device',
    );
  }
}

async function modelForRemoteSpawn(
  caller: RemoteSessionCaller,
  action: SpawnAction,
  provider: AgentProviderId,
  transport: SessionRuntime,
  requestedHarness: string | undefined,
) {
  // 模型:显式给了按本机规则解释;没给就继承 —— 平台模型在这台机器的目录里再核一遍(❌ 悄悄落成 BYOK)。
  const requestedModel = action.model?.trim() || undefined;
  const inheritModel = !requestedHarness && !requestedModel;
  const modelToResolve = requestedModel ?? (inheritModel ? caller.platformModel ?? undefined : undefined);
  // 点名了 harness、没点模型:发起方的平台模型这台机器上那家也有就跟过去(carriedPlatformModel)。
  const carried = requestedHarness && !requestedModel
    ? await carriedPlatformModel(caller.platformModel, provider, transport)
    : null;
  const selection = carried ?? (await resolveSpawnModelSelection(provider, transport, modelToResolve));
  return {
    model: selection.kind === 'gugu'
      ? undefined
      : selection.model ?? (inheritModel ? caller.model ?? undefined : undefined),
    platformModel: selection.kind === 'gugu' ? { modelId: selection.modelId } : inheritModel && !caller.model ? undefined : null,
  };
}

export async function spawnForRemoteCaller(
  caller: RemoteSessionCaller,
  action: SpawnAction,
  signal?: AbortSignal,
): Promise<SessionSnapshot> {
  const ledger = createStageLedger({
    scope: 'sessionpage/session-spawn',
    what: 'remote session spawn action',
    fields: { callerSessionId: caller.sessionId, callerDeviceId: caller.deviceId },
    budgetMs: SPAWN_ACTION_BUDGET_MS,
  });
  const prompt = action.prompt.trim();
  if (!prompt) throw new Error('prompt is required');
  const { projectId, workspaceId, projectNote } = await placementForRemoteSpawn(caller, action);
  signal?.throwIfAborted();

  const transport: SessionRuntime = action.transport ?? caller.transport;
  const { provider, requestedHarness } = harnessForRemoteSpawn(caller, action);
  await assertSpawnableSurface(provider, transport);

  const { model, platformModel } = await modelForRemoteSpawn(caller, action, provider, transport, requestedHarness);
  signal?.throwIfAborted();

  // 与本机同一条默认(spawnedBy):挂在发起会话下面(它在别的机器上,记在 config 里),点没点名项目都一样。
  const { relations, not_reached } = await spawnedBy({
    deviceId: caller.deviceId,
    sessionId: caller.sessionId,
    ...(caller.agentUserId ? { agentUserId: caller.agentUserId } : {}),
    ...(caller.name ? { name: caller.name } : {}),
  }, action.parent_session_id);
  const row = await createChildSession({
    ledger,
    projectId,
    workspaceId,
    provider,
    transport,
    prompt,
    title: action.title,
    thinking: action.thinking,
    sourceLink: action.source_link,
    envelope: envelopeOf(remoteEnvelopeSender(caller)),
    ...(action.chat_id ? { birthGroup: { chatId: action.chat_id, asTask: true } } : {}),
    model,
    platformModel,
    relations,
    signal,
  });
  return {
    ...snapshot(row, {}, await sessionModel(row), await machineOutwardProjectIds()),
    ...(projectNote ? { project_note: projectNote } : {}),
    ...(not_reached.length ? { not_reached } : {}),
    // 保留跨机 child 的点对点回信入口。
    message_route: { tool: 'session_message', to: [encodeTypedId('session', row.id)] },
  };
}
