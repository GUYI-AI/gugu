import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { sessionHostLocale } from '@main/core/host-locale';
import { DEFAULT_SESSION_VIEW } from '@shared/core/sessions/new-session-defaults';
import { rememberedProviderOf, resolveSessionProviderSelection, sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import type { NewSessionMemory } from '@shared/core/app-settings';
import {
  sessionpageLegOfView,
  type SessionRuntime,
} from '@shared/core/sessions/sessions';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { platformModelIdFromOption, platformOptionId } from '@shared/platform-model-id';
import {
  listLocalModels,
  listLocalPlatformModels,
  isHarnessModelChoice,
  type SessionTransport,
} from '../../agents/session-discovery';

/**
 * 把 `session_list_models` 返回的一个 id 解释成一次模型选择。
 *
 * `platform:` 前缀是两组的唯一分界,与 composer 下拉、运行模型面板同一套编码 —— 所以 agent
 * 把列表里的 id 原样传回来就够了,不需要第二个参数、也不需要它自己判断这是哪一组。
 *
 * ❌ 平台 id 不在目录里时**不许**降级成 harness 自家模型:那正是「界面说咕咕、实际烧用户 Key」。
 * 平台组整个缺席时把产品自己那句定性原话当作拒绝理由 —— 空目录与「这条腿用不了咕咕模型」
 * 在返回值里长得一样,只有那句话说得清。
 */
export async function resolveSpawnModelSelection(
  provider: AgentProviderId,
  transport: SessionRuntime,
  requestedModel: string | undefined,
): Promise<{ kind: 'gugu'; modelId: string } | { kind: 'harness'; model: string | undefined }> {
  if (!requestedModel) return { kind: 'harness', model: undefined };
  const custom = customModelRefFromOption(requestedModel);
  if (custom) {
    const { validateCustomModelSelection } = await import('@main/core/agents/custom-models');
    await validateCustomModelSelection(provider, custom);
    return { kind: 'harness', model: requestedModel };
  }
  const platformModelId = platformModelIdFromOption(requestedModel);
  // 平台组先问一次。带前缀的只需平台目录；裸 id 只有在撞上平台同名项时，才需要再确认它
  // 是否也是这家 harness 自己明列的模型。这样普通的自家别名仍不因一次 spawn 而触发冷启探测。
  const platform = await listLocalPlatformModels(provider, transport as SessionTransport);

  if (platformModelId) {
    const listed = platform.models.find((model) => model.id === requestedModel);
    // 目录里有、但这个用户的会员档用不了(#7056):当场拒,❌ 起一条签发那一步才失败的会话。
    if (listed?.requires_membership) {
      throw new Error(
        `model '${requestedModel}' needs a Gugu membership; pick a model without requires_membership from session_list_models`,
      );
    }
    if (listed) {
      return { kind: 'gugu', modelId: platformModelId };
    }
    const reason = platform.meta.available ? null : platform.meta.reason;
    throw new Error(
      reason
        ? `model '${requestedModel}' is not available for ${provider} on ${transport} sessions: ${reason}`
        : `model '${requestedModel}' is not in the Gugu model catalog for ${provider} on ${transport} sessions; pick one from session_list_models`,
    );
  }

  // 裸的平台模型名 —— 几乎一定是从 `session_get` / `session_children` / spawn 回执上抄来的:
  // 那三处报的 `model.id` 是**裸**的(#4366 的合同:「`id` 就是它用的模型」),而这里的取值空间是
  // `session_list_models` 那套带前缀的。原样收下的后果是静默的:落成 harness 分支 ⇒ 明确 BYOK
  // ⇒ 一个不存在的 harness 模型,而 claude 对伪造 id 是原样透传、不报错的
  // (`harness-model-catalog.ts` 抬头实测)。⇒ 在这里响亮拦下,并把该传的那个值直接给出来。
  const asPlatformOption = platform.models.find(
    (model) => platformModelIdFromOption(model.id) === requestedModel,
  );
  if (asPlatformOption) {
    // 同一个裸字符串可以同时是 harness 自有模型和平台模型。列表里自有组优先：
    // `session_list_models` 已经把这条路径明确标成 source:'harness'，必须允许它原样回传。
    const catalog = await listLocalModels(provider, { transport: transport as SessionTransport });
    if (isHarnessModelChoice(catalog, requestedModel)) {
      return { kind: 'harness', model: requestedModel };
    }
    throw new Error(
      `'${requestedModel}' is a Gugu-provided model; pass it as '${asPlatformOption.id}' (the id session_list_models returns) — the bare id session_get reports would start a harness/BYOK session instead`,
    );
  }
  return { kind: 'harness', model: requestedModel };
}

/**
 * 点名了 harness、没点模型时,调用方的咕咕平台模型能不能跟过去(#7199)。
 *
 * 点名 harness 是「换一家干活」的决定,不是「改用用户自己的账号」的决定。从前这一步一律记成那家自家模型 ——
 * 云电脑上跑 Pi 的助理派 Claude Code 子 agent,子会话就落到这台机器上没登录的 Claude 账号,第一轮
 * `Authentication required`,而同一位助理不点 harness 时(继承)是好的。
 * 那家(同一会话形态)的平台目录列着同一个模型、且不要会员档,就沿用;否则 null,照旧用那家自己的默认模型。
 * `callerPlatformOptionId` 是 `session_list_models` 那套带 `platform:` 前缀的 id。
 */
export async function carriedPlatformModel(
  callerPlatformOptionId: string | null | undefined,
  provider: AgentProviderId,
  transport: SessionRuntime,
): Promise<{ kind: 'gugu'; modelId: string } | null> {
  const modelId = callerPlatformOptionId ? platformModelIdFromOption(callerPlatformOptionId) : null;
  if (!modelId) return null;
  const platform = await listLocalPlatformModels(provider, transport as SessionTransport);
  const listed = platform.models.find((model) => model.id === callerPlatformOptionId);
  return listed && !listed.requires_membership ? { kind: 'gugu', modelId } : null;
}

/**
 * 从一份「新建」界面的模型列表里**点**出来的 id → 这条会话的模型记录。
 * 手机「新建会话」和远端「新建 agent」(#6264,咕咕 server)都走这一处 —— 两条路各写一份的那天就开始分岔。
 *
 * 与 spawn 的差别只有一条:裸 id 在这家**自家那一组**里就是自家模型。spawn 那条「裸 id 撞上平台模型名就拒」
 * 的护栏是给 agent 抄错 id 用的;人是从列表里点的,不经它 —— 否则 codex 自家的 gpt-5.6-terra
 * (平台组恰好也有同名)永远选不上(2026-09-15 矩阵 E 组实撞)。
 *
 * 返回值的 `platformModel` 是三态里的两态:对象 = 平台模型;null = 明确选了自家模型。
 * 没给 id 时返回 undefined(调用方不写记录,回落 agent 级选择)。
 */
export async function resolveCreateModelChoice(
  provider: AgentProviderId,
  transport: SessionRuntime,
  requestedModel: string | null | undefined,
): Promise<{ model: string | null; platformModel: { modelId: string } | null } | undefined> {
  const requested = requestedModel?.trim();
  if (!requested) return undefined;
  if (!requested.startsWith('platform:') && !customModelRefFromOption(requested)) {
    const catalog = await listLocalModels(provider, { transport: transport as SessionTransport });
    if (isHarnessModelChoice(catalog, requested)) return { model: requested, platformModel: null };
  }
  const selection = await resolveSpawnModelSelection(provider, transport, requested);
  return selection.kind === 'gugu'
    ? { model: null, platformModel: { modelId: selection.modelId } }
    : { model: selection.model ?? null, platformModel: null };
}

/**
 * What the new-session box remembers on this computer (app setting `newSessionMemory`, its one copy — L11 复核 58): the
 * engine picked by hand, what was last started, the shape. The box writes it; main reads the same, never the session a
 * page sits in (真源原则 13).
 */
export async function newSessionMemory(): Promise<NewSessionMemory> {
  const { appSettingsService } = await import('@main/core/settings/settings-service');
  // 形态不再由新建框记,也不跟「终端」开关走:新会话一律通用(owner 10-28),与新建框同一条。
  return { ...(await appSettingsService.get('newSessionMemory')), sessionView: DEFAULT_SESSION_VIEW };
}

/**
 * The engine a new session gets when nothing is named: the new-session box's own choice (`resolveSessionProviderSelection`,
 * one function for both), fed the same facts — the memory (`rememberedProviderOf`), the default agent in settings, the
 * agents listed here on the remembered shape's leg and which are installed. Nothing usable here: said, as the box's
 * empty state.
 */
// Read by the person the App is working for, not an agent: what to do next, in the product's words and their language.
const NO_AGENT_INSTALLED: Record<string, string> = {
  'zh-CN': '这台电脑上尚未安装 agent。请先在「新建任务」中安装，然后重试。',
  'en-US': 'No agent is installed on this computer yet. Install one from New task, then try again.',
};

export async function newSessionEngine(memory: NewSessionMemory): Promise<AgentProviderId> {
  const [{ agentsController }, { appSettingsService }] = await Promise.all([
    import('@main/core/agents/controller'),
    import('@main/core/settings/settings-service'),
  ]);
  // The box's two reads: the listed agents (their session-page legs) and what is installed (`useEffectiveProvider`).
  const [agents, statuses, defaultAgent] = await Promise.all([
    agentsController.list(),
    agentsController.listAgentInstallationStatus(),
    appSettingsService.get('defaultAgent'),
  ]);
  const leg = sessionpageLegOfView(memory.sessionView);
  const selection = resolveSessionProviderSelection({
    defaultProviderId: (defaultAgent ?? null) as AgentProviderId | null,
    providerOverride: null,
    rememberedProviderId: rememberedProviderOf(memory),
    knownProviderIds: agents.map((agent) => agent.id as AgentProviderId),
    sessionpageProviderIds: agents
      .filter((agent) => sessionpageLegFor(agent.capabilities.sessionpage, leg) !== null)
      .map((agent) => agent.id as AgentProviderId),
    installedProviderIds: statuses.filter((status) => status.status === 'available').map((status) => status.id as AgentProviderId),
    availabilityKnown: true,
  });
  if (!selection.providerId || selection.createDisabled) {
    throw new Error(NO_AGENT_INSTALLED[sessionHostLocale()] ?? NO_AGENT_INSTALLED['en-US']);
  }
  return selection.providerId;
}

/**
 * The model a spawn names, else — on the engine last started — the one it started with, as the box restores it; else the
 * box's default for a new session (`defaultCreateModel`: the engine's factory Gugu model, so someone with no CLI sign-in
 * is not sent to a sign-in wall). A remembered model this computer no longer offers falls back to the engine's own
 * default (the box drops it too).
 */
export async function spawnModelSelection(
  provider: AgentProviderId,
  transport: SessionRuntime,
  requestedModel: string | undefined,
  last: NewSessionMemory['lastStarted'],
): Promise<Awaited<ReturnType<typeof resolveSpawnModelSelection>>> {
  if (requestedModel) return await resolveSpawnModelSelection(provider, transport, requestedModel);
  const fallback = last ? (last.platformModel ? platformOptionId(last.platformModel) : last.model) : await newSessionModel(provider, transport);
  if (!fallback) return { kind: 'harness', model: undefined };
  return await resolveSpawnModelSelection(provider, transport, fallback).catch(() => ({ kind: 'harness' as const, model: undefined }));
}

/** The new-session box's default model on this engine: the remote and phone create forms' one rule (`defaultCreateModel`). */
async function newSessionModel(provider: AgentProviderId, transport: SessionRuntime): Promise<string | undefined> {
  const [{ createModels }, { defaultCreateModel }] = await Promise.all([
    import('../../session-timeline/create-session'),
    import('../../../../../../shared/create-model-default'),
  ]);
  const models = await createModels({ harness: provider, sessionView: transport === 'pty' ? 'code' : 'general' });
  return (models.ok ? defaultCreateModel(models.value) : null) ?? undefined;
}
