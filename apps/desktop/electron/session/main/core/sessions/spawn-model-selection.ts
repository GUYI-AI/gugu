import { legacySubscriptionModelId } from '@gugu/core/shared/agentModelSelection';
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { platformModelIdFromOption } from '@shared/platform-model-id';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import { isHarnessModelChoice, listLocalModels } from '../agents/session-discovery';
import { listLocalPlatformModels } from '../agents/session-platform-model-catalog';

/** The same platform: prefix is used by session_list_models and both pickers. Check the actual
 * harness and transport catalogue so a platform-labelled choice cannot silently bill a BYOK key. */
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
  const platform = await listLocalPlatformModels(provider, transport);

  if (platformModelId) {
    const listed = platform.models.find((model) => model.id === requestedModel);
    // #7056 A listed model can still be unavailable to this account tier. Reject it before creating a session that would fail when issuing credentials.
    if (listed?.requires_membership) {
      throw new Error(
        `model '${requestedModel}' is not available to this account; pick a model without requires_membership from session_list_models`,
      );
    }
    if (listed) return { kind: 'gugu', modelId: platformModelId };
    const reason = platform.meta.available ? null : platform.meta.reason;
    throw new Error(
      reason
        ? `model '${requestedModel}' is not available for ${provider} on ${transport} sessions: ${reason}`
        : `model '${requestedModel}' is not in the Gugu model catalog for ${provider} on ${transport} sessions; pick one from session_list_models`,
    );
  }

  // #4366 Read receipts expose a bare platform id. Reusing it at spawn could spend the user's key without validation.
  // Probe the harness only for a bare id that collides with a platform option.
  // Only a name collision justifies probing the harness; other own-model aliases must not pay for a cold start on spawn.
  const asPlatformOption = platform.models.find((model) => platformModelIdFromOption(model.id) === requestedModel);
  // session_list_models exports this as source: harness. Its bare spelling must be accepted back when both lists contain it.
  if (asPlatformOption) {
    const catalog = await listLocalModels(provider, { transport });
    if (!isHarnessModelChoice(catalog, requestedModel)) {
      throw new Error(
        `'${requestedModel}' is a Gugu-provided model; pass it as '${asPlatformOption.id}' (the id session_list_models returns) — the bare id session_get reports would start a harness/BYOK session instead`,
      );
    }
  }
  return { kind: 'harness', model: requestedModel };
}

// #7199 Naming another harness does not choose a new billing route. Previously an assistant's child fell back to an unconfigured BYOK account.
/** A different harness can inherit the caller's platform option if its catalog lists it without a membership gate. */
export async function carriedPlatformModel(
  callerPlatformOptionId: string | null | undefined,
  provider: AgentProviderId,
  transport: SessionRuntime,
): Promise<{ kind: 'gugu'; modelId: string } | null> {
  const modelId = callerPlatformOptionId ? platformModelIdFromOption(callerPlatformOptionId) : null;
  if (!modelId) return null;
  const platform = await listLocalPlatformModels(provider, transport);
  const listed = platform.models.find((model) => model.id === callerPlatformOptionId);
  return listed && !listed.requires_membership ? { kind: 'gugu', modelId } : null;
}

// #6264 Phone and remote New Agent share this parser. The picker already classified a bare id into the harness group.
/** A bare choice in the harness picker is BYOK. An absent choice keeps the agent-level default. */
export async function resolveCreateModelChoice(
  provider: AgentProviderId,
  transport: SessionRuntime,
  requestedModel: string | null | undefined,
): Promise<{ model: string | null; platformModel: { modelId: string } | null } | undefined> {
  const option = requestedModel?.trim();
  if (!option) return undefined;
  const requested = provider === 'codex' ? legacySubscriptionModelId(option) ?? option : option;
  if (!requested.startsWith('platform:') && !customModelRefFromOption(requested)) {
    const catalog = await listLocalModels(provider, { transport });
    if (isHarnessModelChoice(catalog, requested)) return { model: requested, platformModel: null };
  }
  const selection = await resolveSpawnModelSelection(provider, transport, requested);
  return selection.kind === 'gugu'
    ? { model: null, platformModel: { modelId: selection.modelId } }
    : { model: selection.model ?? null, platformModel: null };
}
