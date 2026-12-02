import { sessionHostLocale } from '@main/core/host-locale';
import { DEFAULT_SESSION_VIEW } from '@shared/core/sessions/new-session-defaults';
import { rememberedProviderOf, resolveSessionProviderSelection, sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import type { NewSessionMemory } from '@shared/core/app-settings';
import {
  sessionpageLegOfView,
  type SessionRuntime,
} from '@shared/core/sessions/sessions';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { platformOptionId } from '@shared/platform-model-id';
import { resolveSpawnModelSelection } from '../spawn-model-selection';

export { carriedPlatformModel, resolveCreateModelChoice, resolveSpawnModelSelection } from '../spawn-model-selection';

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
