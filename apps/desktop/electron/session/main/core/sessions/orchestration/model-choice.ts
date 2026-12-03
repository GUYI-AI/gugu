import { sessionHostLocale } from '@main/core/host-locale';
import { DEFAULT_SESSION_VIEW } from '@shared/core/sessions/new-session-defaults';
import { rememberedProviderOf, resolveSessionProviderSelection, sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import type { NewSessionMemory } from '@shared/core/app-settings';
import { sessionpageLegOfView, type SessionRuntime } from '@shared/core/sessions/sessions';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { platformOptionId } from '@shared/platform-model-id';
import { resolveSpawnModelSelection } from '../spawn-model-selection';

export { carriedPlatformModel, resolveCreateModelChoice, resolveSpawnModelSelection } from '../spawn-model-selection';

// Read the same settings the new-session box writes.
// L11 复核 58 / 真源原则 13: the composer writes the only newSessionMemory. Never read it from the session hosting the page.
export async function newSessionMemory(): Promise<NewSessionMemory> {
  const { appSettingsService } = await import('@main/core/settings/settings-service');
  // Owner 10-28: new sessions use the common mode regardless of the remembered terminal toggle.
  return { ...(await appSettingsService.get('newSessionMemory')), sessionView: DEFAULT_SESSION_VIEW };
}

// Use the same provider selection rules and empty-state copy as the new-session box.
const NO_AGENT_INSTALLED: Record<string, string> = {
  'zh-CN': '这台电脑上尚未安装 agent。请先在「新建任务」中安装，然后重试。',
  'en-US': 'No agent is installed on this computer yet. Install one from New task, then try again.',
};

export async function newSessionEngine(memory: NewSessionMemory): Promise<AgentProviderId> {
  const [{ agentsController }, { appSettingsService }] = await Promise.all([
    import('@main/core/agents/controller'),
    import('@main/core/settings/settings-service'),
  ]);
  const [agents, statuses, defaultAgent] = await Promise.all([
    agentsController.list(),
    agentsController.listAgentInstallationStatus(),
    appSettingsService.get('defaultAgent'),
  ]);
  const leg = sessionpageLegOfView(memory.sessionView);
  const selection = resolveSessionProviderSelection({
    defaultProviderId: defaultAgent ?? null,
    providerOverride: null,
    rememberedProviderId: rememberedProviderOf(memory),
    knownProviderIds: agents.map((agent) => agent.id),
    sessionpageProviderIds: agents
      .filter((agent) => sessionpageLegFor(agent.capabilities.sessionpage, leg) !== null)
      .map((agent) => agent.id),
    installedProviderIds: statuses.filter((status) => status.status === 'available').map((status) => status.id),
    availabilityKnown: true,
  });
  if (!selection.providerId || selection.createDisabled) {
    throw new Error(NO_AGENT_INSTALLED[sessionHostLocale()] ?? NO_AGENT_INSTALLED['en-US']);
  }
  return selection.providerId;
}

// Explicit choices fail loudly. An unavailable remembered or factory model falls back to the harness.
export async function spawnModelSelection(
  provider: AgentProviderId,
  transport: SessionRuntime,
  requestedModel: string | undefined,
  last: NewSessionMemory['lastStarted'],
): Promise<Awaited<ReturnType<typeof resolveSpawnModelSelection>>> {
  if (requestedModel) return resolveSpawnModelSelection(provider, transport, requestedModel);
  const fallback = last ? (last.platformModel ? platformOptionId(last.platformModel) : last.model) : await newSessionModel(provider, transport);
  if (!fallback) return { kind: 'harness', model: undefined };
  return resolveSpawnModelSelection(provider, transport, fallback).catch(() => ({ kind: 'harness' as const, model: undefined }));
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
