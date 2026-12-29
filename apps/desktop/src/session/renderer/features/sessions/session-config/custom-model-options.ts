import { chatModel, customModelOptionId, matchCustomModel, numberSharedLabels, type CustomModelConnection, type ModelProtocol } from '@gugu/session-core/models/custom-model';
import type { ComposerModelOption } from '@gugu/session-ui/react/components';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import type { useSessionMessages } from '@renderer/localization/use-session-messages';
import { providerPresets, subscriptionPlans, type ProviderPreset } from '@gugu/session-core/models/provider-presets';
import type { SubscriptionPlanReading } from '@gugu/session-core/agents/plugins';
import { vendorName } from '@/i18n/vendorName';
import { getDomain, getDomainWithoutSuffix } from 'tldts';
import { modelProviderIcon } from './model-provider-icon';
import { resolveModelProvider } from './model-provider';
import { openCustomModelRouteRepair } from '@renderer/lib/open-shell-settings';

/** Vendor tag from the registrable domain (`api.deepseek.com` → `deepseek`), absent for IPs and local names. */
function vendorTag(baseUrl: string | undefined): string | undefined {
  return (baseUrl && getDomainWithoutSuffix(baseUrl)) || undefined;
}

const officialDomains = new Set(providerPresets.flatMap(({ endpoints }) => endpoints.map(({ baseUrl }) => getDomain(baseUrl))));

/** Coding plans keep their vendor; only relay addresses with a saved name replace the domain. */
export function connectionTag(preset: ProviderPreset | undefined, baseUrl: string | undefined, savedName?: string): string | undefined {
  if (preset?.group === 'coding-plan' && preset.vendor) return vendorName(preset.vendor);
  return (!officialDomains.has(getDomain(baseUrl ?? '')) && savedName?.trim()) || vendorTag(baseUrl);
}

/** What a harness's own sign-in reads as: the sign-in reading's kind, and the plan reading when there is one. */
type OwnSignIn = { credentialKind?: 'subscription' | 'api-key'; plan?: SubscriptionPlanReading | null };

/**
 * The tag on a harness's own models (owner 11-24 draft): signed in with a plan, the plan as the vendor sells it
 * (「ChatGPT Plus」「Claude Max 20x」), falling back to the vendor (「ChatGPT」「Claude」) while the tier cannot be read;
 * on a pay-as-you-go key, the official API's domain (openai / anthropic); pointed at another service, its domain,
 * or the address as read when it has no domain (an IP relay). Harnesses without a plan sign-in keep no tag.
 */
export function ownModelTag(agentId: string | null | undefined, signIn: OwnSignIn = {}): string | undefined {
  const plan = agentId ? subscriptionPlans[agentId] : undefined;
  if (!plan) return undefined;
  const reading = signIn.plan ?? undefined;
  if (reading?.payer === 'custom-endpoint') return vendorTag(reading.endpoint) ?? reading.endpoint;
  if (reading?.payer === 'api-key' || (reading?.payer !== 'subscription' && signIn.credentialKind === 'api-key')) {
    return vendorTag(providerPresets.find(({ id }) => id === plan.apiPreset)?.endpoints[0]?.baseUrl);
  }
  return reading?.payer === 'subscription' && reading.plan ? vendorName(reading.plan) : vendorName(plan.vendor);
}

type Translate = ReturnType<typeof useSessionMessages>['translate'];
type Availability = { harness: string; translate: Translate; repairMachine?: string | null;
  protocols: readonly ModelProtocol[]; accepted: readonly ModelProtocol[] };

function unavailableFields(connection: CustomModelConnection, model: CustomModelConnection['models'][number],
  cause: ReturnType<typeof matchCustomModel>['reason'], { harness, translate, repairMachine, protocols, accepted }: Availability) {
  const protocolName = (protocol: ModelProtocol) => translate(`customModels.${protocol}`);
  const required = protocols.map(protocolName).join(' / ');
  const actual = connection.endpoints.map(({ protocol }) => protocolName(protocol)).join(' / ');
  const endpoint = connection.endpoints.find(({ protocol }) => accepted.includes(protocol));
  const route = connection.routes?.find(({ outgoing, modelId, baseUrl }) =>
    (!modelId || modelId === model.id) && accepted.includes(outgoing) &&
    (baseUrl || connection.endpoints.some(({ protocol }) => protocol === outgoing)));
  // A route converts to a protocol the engine accepts and needs an address that speaks it: with neither, only another engine helps.
  const routable = Boolean(endpoint ?? route);
  // A protocol this engine could use may only have gone unanswered when the connection was checked.
  const unconfirmed = connection.unconfirmedProtocols?.filter(protocol => accepted.includes(protocol)) ?? [];
  const protocolKey = routable
    ? connection.preset ? 'customModels.protocolPreset' : 'customModels.protocolCustom'
    : unconfirmed.length ? 'customModels.protocolUnconfirmed'
      : connection.preset ? 'customModels.protocolPresetSwitch' : 'customModels.protocolCustomSwitch';
  const reason = cause === 'unsupported' ? translate('customModels.unsupported', { harness })
    : cause === 'protocol' ? translate(protocolKey, { harness, required, actual, provider: connection.name, protocols: unconfirmed.map(protocolName).join(' / ') }) : undefined;
  const disabled = reason ? { disabled: true, disabledReason: reason } : {};
  const incoming = protocols[0];
  if (cause !== 'protocol' || !incoming || !routable || repairMachine === undefined) return disabled;
  const disabledAction: ComposerModelOption['disabledAction'] = {
    label: translate('customModels.addRouteForModel'),
    open: (onClose) => openCustomModelRouteRepair({ machine: repairMachine, connection, onClose,
      route: { incoming, outgoing: route?.outgoing ?? endpoint!.protocol, modelId: model.id, baseUrl: route?.baseUrl } }),
  };
  return { ...disabled, disabledAction };
}

export function customComposerOptions(
  connections: readonly CustomModelConnection[], agent: (Pick<AgentPayload, 'id' | 'name'> & { capabilities: Pick<AgentPayload['capabilities'], 'modelProtocols' | 'customModel'> }) | undefined,
  translate: Translate, repairMachine?: string | null,
): Record<string, ComposerModelOption> {
  const protocols = agent?.capabilities.modelProtocols ?? [];
  const convertFrom = agent?.capabilities.customModel?.convertFrom ?? [];
  const availability = { harness: agent?.name ?? '', translate, repairMachine, protocols, accepted: [...protocols, ...convertFrom] };
  const presetOf = (connection: CustomModelConnection) => providerPresets.find(({ id }) => id === connection.preset);
  const tagOf = (connection: CustomModelConnection) => connectionTag(presetOf(connection), connection.endpoints[0]?.baseUrl, connection.name);
  // Use Settings order and include connections whose keys are missing when numbering labels.
  const labels = numberSharedLabels(connections, connection => tagOf(connection) ?? connection.name);
  return Object.fromEntries(connections.filter(({ keySaved, pendingImport }) => keySaved && !pendingImport).flatMap((connection) => {
    const preset = presetOf(connection);
    const providerLabel = labels.get(connection)!;
    return connection.models.filter(chatModel).map((model) => {
      const { reason } = matchCustomModel({ connection, modelId: model.id, harness: agent?.id, nativeProtocol: protocols[0], protocols, convertFrom });
      const unavailable = unavailableFields(connection, model, reason, availability);
      return [customModelOptionId({ connectionId: connection.id, modelId: model.id }), {
        name: model.label || model.id,
        groupLabel: translate('customModels.apiTitle'),
        providerLabel,
        tag: providerLabel,
        // Presets use their logo, others use the model vendor or the generic menu icon.
        icon: modelProviderIcon(preset ? { id: preset.id, name: preset.name, iconKey: preset.icon } : resolveModelProvider(model.id, model.label)),
        ...unavailable,
        ...('contextWindow' in model ? { modelFeatures: {
          contextWindowSize: model.contextWindow,
          contextLengths: model.contextLengths,
          defaultContextLength: model.defaultContextLength,
          defaultEffortId: model.defaultEffort,
        } } : {}),
        ...('maxOutput' in model && model.maxOutput ? { facts: [{ label: translate('customModels.output'), value: model.maxOutput.toLocaleString() }] } : {}),
      } satisfies ComposerModelOption];
    });
  }));
}
