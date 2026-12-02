import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { contextTierChoice } from '@gugu/session-core/models/context-threshold';
import { CatalogModelFields, CustomModelCatalog } from './CustomModelCatalog';
import { INPUT_LIMITS, OUTPUT_LIMITS, capMaxContext, contextPresets, formatTokenLimit, leftForSave, maxContextOf, parseTokenLimit, type LimitKey } from './token-limits';
import {
  CONVERSION_PREFERENCE, CUSTOM_MODEL_EFFORT_LEVELS, CUSTOM_MODEL_PROBE_DEADLINE_MS, CUSTOM_MODEL_KEY_CHANNEL, FAST_PROTOCOLS, customModelApiUrl, customModelAcceptsImages, customModelCatalogLevels, customModelRouteSchema,
  customModelThinks, modelProtocolSchema, normalizeModelBaseUrl, proposedDefaultEffort,
  type CustomModelConnection, type CustomModelEffortLevel, type CustomModelEntry, type CustomModelMeta, type CustomModelRoute, type ModelProtocol,
} from '@gugu/session-core/models/custom-model';
import { providerPresets, type ProviderPreset } from '@gugu/session-core/models/provider-presets';
import { vendorName } from '@/i18n/vendorName';
import { Button } from '@renderer/lib/ui/button';
import { Checkbox } from '@renderer/lib/ui/checkbox';
import { Input } from '@renderer/lib/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/lib/ui/select';
import { Dialog, DialogContent, DialogContentArea, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import {
  Combobox, ComboboxTrigger, ComboboxContent, ComboboxInput, ComboboxList, ComboboxGroup,
  ComboboxCollection, ComboboxItem, ComboboxEmpty,
} from '@renderer/lib/ui/combobox';
import { getAgentConfigRuntimeClient, type AgentConfigRuntimeRpcClient } from '@renderer/lib/agent-config/runtime-client';
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages';
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link';
import { errorText } from '@renderer/features/settings/subscriptions/subscription-queries';
import { ModelNameField, useConnectionModelList, probeModelList, type ConnectionModelSource, type ModelList } from '@renderer/features/settings/subscriptions/ConnectionModelPicker';
import type { CustomModelProtocolProbe } from '@gugu/session-core/workspace-server/agent-config';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import { connectionProbeMessageKey } from '@renderer/features/settings/subscriptions/connection-probe-messages';
import { customModelEffortCatalog, customModels } from '@renderer/features/sessions/session-config/custom-models';
import { modelProviderIcon } from '@renderer/features/sessions/session-config/model-provider-icon';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { retryOf, useReplica, valueOf } from '@/lib/replica';
import { SubscriptionConnections } from '@renderer/features/settings/subscriptions/SubscriptionConnections';
import { Unknown } from '@/components/ui/Unknown';
import { AppIcon } from '@renderer/lib/components/app-icon';
import { Check, ChevronDownIcon, Eye, EyeOff, Sparkles, X } from '@/lib/icons';
import { IconButton } from '@/components/ui/IconButton';
import { SettingsNote } from './SettingsPrimitives';
import './ModelSettings.css';
import { rendererLogger } from '../../lib/log';

const log = rendererLogger('settings/custom-model');

/** What the dialog's advanced configuration holds; `customProtocol` shows the connection's protocol routes. */
type Advanced = Required<Pick<CustomModelEntry, 'toolCall' | 'image' | 'thinking' | 'thinkingOnly' | 'thinkingOptional' | 'fast'>> & {
  customProtocol: boolean;
  efforts: CustomModelEffortLevel[];
  /** null = Automatic: the request carries no level. */
  defaultEffort: CustomModelEffortLevel | null;
};

/** Choosing another provider puts the advanced configuration back to this. */
const advancedReset = (): Advanced => ({
  toolCall: true, image: false, thinking: false, thinkingOnly: false, thinkingOptional: false, fast: false,
  customProtocol: false, efforts: [], defaultEffort: null,
});
/** Turning thinking on starts it from this. */
const THINKING_ON = { thinkingOnly: false, thinkingOptional: true, defaultEffort: null } satisfies Partial<Advanced>;

function advancedOf(entry: CustomModelEntry | undefined, routes: readonly CustomModelRoute[]): Advanced {
  if (!entry) return { ...advancedReset(), thinking: true, ...THINKING_ON, efforts: [], customProtocol: routes.length > 0 };
  const efforts = entry.efforts ?? customModelCatalogLevels(entry.effortCatalog);
  return {
    toolCall: entry.toolCall ?? true,
    image: customModelAcceptsImages(entry),
    thinking: customModelThinks(entry),
    thinkingOnly: entry.thinkingOnly ?? false,
    thinkingOptional: entry.thinkingOptional ?? true,
    fast: entry.fast ?? false,
    customProtocol: routes.length > 0,
    efforts: [...efforts],
    defaultEffort: entry.efforts ? entry.defaultEffort ?? null : proposedDefaultEffort(efforts) ?? null,
  };
}

const CUSTOM_PROVIDER = 'custom';

type ConnectionTest = { kind: 'idle' } | { kind: 'testing' } | { kind: 'ok' } | { kind: 'failed'; message: string };

/** How long saving waits for its own check of the address; past it the connection is saved unverified (owner 2026-11-27). */
const SAVE_CHECK_MS = 6_000;
/** How long saving waits for the settings process to answer at all before saying it did not, instead of turning forever. */
const SAVE_ANSWER_MS = 20_000;
const LATE = Symbol('late');
function within<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

type UnlistedReason = Extract<ModelList, { kind: 'unlisted' }>['reason'];
/** Why a check that found no protocol carrying the model came back empty: the address's own word first. */
function uncheckedReason(probe: CustomModelProtocolProbe): 'model-not-found' | 'answered' | Exclude<UnlistedReason, 'no-list'> {
  if (probe.unserved?.length) return 'model-not-found';
  if (probe.refused?.length || probe.failures.some(({ reason }) => reason === 'unauthorized')) return 'unauthorized';
  const reading = probeModelList(probe);
  // It answered (listed its models, or answered without a list) and still refused every request for this model.
  return reading.kind === 'unlisted' && reading.reason !== 'no-list' ? reading.reason : 'answered';
}

/** The settings process's own (English) refusals a save can meet, each with the copy that says what to do next. */
const SAVE_REFUSALS: readonly (readonly [string, SessionMessageLookupKey])[] = [
  ['Add a new connection to change this API address', 'customModels.saveRefused.addressInUse'],
  ['The custom model no longer exists', 'customModels.saveRefused.gone'],
  ['An API key is required on this device', 'customModels.saveRefused.keyMissing'],
  ['API key is unavailable on this device', 'customModels.saveRefused.keyMissing'],
];

/** The key a check or a save reads with: the one typed here, else the one the saved connection holds. */
type KeySource = { apiKey: string } | { connectionId: string };

/** Fast is a request field of the OpenAI protocols: whether what an address speaks carries it. */
const fastCarried = (known: CustomModelMeta['endpoints']) => known.some(({ protocol }) => FAST_PROTOCOLS.includes(protocol));

/** A model as it is saved: without the models.dev levels read alongside it. */
const stored = ({ effortCatalog: _catalog, ...rest }: CustomModelEntry) => rest;

/** What Test connection asks: a custom address which protocols it takes, else the provider's endpoints; either about the checked model. */
function connectionTestRequest(keySource: KeySource, address: string | null, endpoints: CustomModelMeta['endpoints'], modelId: string | undefined) {
  const named = modelId ? { modelId } : {};
  return address
    ? { kind: 'detect' as const, input: { ...keySource, baseUrl: address, ...named } }
    : { kind: 'test' as const, input: { ...keySource, endpoints, ...named } };
}

/** What saving asks an address no check has answered yet: about the model it saves (`modelId` is there even when unset). */
const saveCheckRequest = (keySource: KeySource, baseUrl: string, modelId: string | undefined) => ({ ...keySource, baseUrl, modelId });

/**
 * What a save keeps of its own check of the address: the protocols it took; else, unverified, the first path that answered
 * refusing the key or the model (it exists), or OpenAI Chat at the address as typed, with why it stays unverified.
 */
function checkedOnSave(found: CustomModelProtocolProbe | null, address: string, modelId: string | undefined): {
  endpoints: CustomModelMeta['endpoints']; unverifiedReason?: NonNullable<CustomModelMeta['unverifiedReason']>;
} {
  const endpoints = found?.endpoints ?? [];
  if (endpoints.length) return { endpoints };
  return {
    endpoints: [found?.unserved?.[0] ?? found?.refused?.[0] ?? { protocol: 'openai-chat-completions', baseUrl: address }],
    unverifiedReason: { reason: found ? uncheckedReason(found) : 'unchecked', modelId },
  };
}

/** The dialog as Save reads it, once the endpoints it saves are known. */
type SaveForm = {
  connection: CustomModelConnection | undefined;
  preset: ProviderPreset | undefined;
  /** The connection's models are set together (managing them, or a new connection) rather than one model's. */
  catalog: boolean;
  address: string | null;
  /** What a check found the address takes, else the form's own endpoints. */
  endpoints: CustomModelMeta['endpoints'];
  unverified: boolean | undefined;
  unverifiedReason: NonNullable<CustomModelMeta['unverifiedReason']> | undefined;
  typedKey: string;
  advanced: Advanced;
  routes: CustomModelRoute[];
  editedModel: CustomModelEntry | undefined;
  model: string;
  limits: Record<LimitKey, number | undefined>;
  limitText: Record<LimitKey, string>;
  enabledModels: string[];
  modelEdits: ReadonlyMap<string, CustomModelEntry>;
  catalogEntries: ReadonlyMap<string, CustomModelEntry>;
  limitDrafts: Partial<Record<LimitKey, string>>;
};

function routesToSave({ advanced, routes, catalog, model, editedModel, endpoints: saved }: SaveForm, translate: SessionTranslate) {
  // Unchecking the custom protocol only hides the routes; saving while it is unchecked removes them (said under its box).
  const savedRoutes = (advanced.customProtocol ? routes : []).map((route) => customModelRouteSchema.parse({
    ...route,
    baseUrl: route.baseUrl?.trim() || undefined,
    modelId: !catalog && route.modelId === editedModel?.id ? model : route.modelId,
  }));
  if (savedRoutes.some(({ outgoing, baseUrl }) => !baseUrl && !saved.some(endpoint => endpoint.protocol === outgoing))) {
    throw new Error(translate('customModels.routeAddressRequired'));
  }
  return savedRoutes;
}

function modelToSave({ advanced, editedModel, model, limits, limitText, connection, endpoints: saved }: SaveForm, translate: SessionTranslate) {
  const { customProtocol: _shown, efforts, defaultEffort, ...declared } = advanced;
  declared.fast = declared.fast && fastCarried(saved);
  if (Object.values(limitText).some(text => parseTokenLimit(text) === null)) throw new Error(translate('customModels.limitInvalid'));
  // The menu offers 300K / 600K / 900K under the window plus the window itself, 300K first (owner 11-27 02:35).
  const { maxContext } = limits;
  if (capMaxContext(maxContext, limits.contextWindow) !== maxContext) {
    throw new Error(translate('customModels.maxContextOverInput', { limit: formatTokenLimit(limits.contextWindow) }));
  }
  const context = maxContext ? contextTierChoice(maxContext) : undefined;
  const entry = {
    ...(editedModel && stored(editedModel)), ...declared, id: model,
    efforts: advanced.thinking ? efforts : undefined,
    defaultEffort: advanced.thinking ? defaultEffort ?? undefined : undefined,
    contextWindow: limits.contextWindow ?? maxContext, maxOutput: limits.maxOutput,
    contextLengths: context?.contextLengths, defaultContextLength: context?.defaultContextLength,
  };
  // The edited model keeps its place; the connection's other models are saved as they are.
  const models = (connection?.models ?? []).flatMap(item => item.id === editedModel?.id ? [entry] : item.id === model ? [] : [stored(item)]);
  return { entry, models };
}

function catalogModelsToSave({ catalog, limitDrafts, catalogEntries, enabledModels, modelEdits, endpoints: saved }: SaveForm, translate: SessionTranslate) {
  // Managing the connection: the models on, in the order chosen, and the rest kept off with their settings.
  if (catalog && Object.values(limitDrafts).some(text => parseTokenLimit(text) === null)) throw new Error(translate('customModels.limitInvalid'));
  // A model whose settings were changed here is checked as one model's form checks them; the rest are kept as saved.
  const catalogStored = (id: string) => {
    const item = stored(catalogEntries.get(id) ?? { id });
    if (!modelEdits.has(id)) return item;
    const max = maxContextOf(item);
    if (capMaxContext(max, item.contextWindow) !== max) throw new Error(translate('customModels.maxContextOverInput', { limit: formatTokenLimit(item.contextWindow) }));
    return { ...item, contextWindow: item.contextWindow ?? max, fast: item.fast && fastCarried(saved) };
  };
  const catalogModels = enabledModels.map(catalogStored);
  const catalogDisabled = [...catalogEntries.keys()].filter(id => !enabledModels.includes(id)).map(catalogStored);
  if (catalog && !catalogModels.length && !catalogDisabled.length) throw new Error(translate('subscriptions.connections.modelsRequired'));
  return { catalogModels, catalogDisabled };
}

/**
 * What Save sends, or the first thing it refuses (thrown in the person's words), checked in this order: a route that needs
 * its own address, a limit it cannot read, a max context over the input limit, then a connection's models.
 */
function buildCustomModelRequest(form: SaveForm, translate: SessionTranslate): Parameters<AgentConfigRuntimeRpcClient['saveCustomModel']>[0] {
  const { connection, preset, catalog, address, endpoints: saved, unverified, unverifiedReason, typedKey, editedModel } = form;
  const savedRoutes = routesToSave(form, translate);
  const { entry, models } = modelToSave(form, translate);
  const { catalogModels, catalogDisabled } = catalogModelsToSave(form, translate);
  return {
    ...(connection ? { id: connection.id } : {}),
    name: connection?.name || preset?.name || new URL(saved[0]!.baseUrl).host,
    preset: preset?.id ?? null, endpoints: saved,
    ...(catalog && connection ? { apiUrl: address ?? customModelApiUrl(connection) } : {}),
    routes: savedRoutes,
    harnessProtocols: connection?.harnessProtocols,
    ...(unverified === undefined ? {} : { unverified }),
    ...(unverifiedReason ? { unverifiedReason } : {}),
    ...(typedKey ? { apiKey: typedKey } : {}),
    models: catalog ? catalogModels : editedModel ? models : [entry, ...models],
    ...(catalog ? { disabledModels: catalogDisabled } : {}),
  };
}

type CustomModelDialogProps = {
  machine: string | null; connection?: CustomModelConnection; group?: 'coding-plan' | 'api' | 'custom';
  /** The model of `connection` this dialog edits; its other models are kept as they are. */
  modelId?: string;
  /** Edits the whole saved connection instead of one model: which of its models are on, and their settings together. */
  manageCatalog?: boolean;
  initialAccount?: 'claude' | 'codex' | 'antigravity'; initialRoute?: Omit<CustomModelRoute, 'id'>; onClose: () => void;
};

function renderLimitField(
  key: LimitKey, presets: readonly (readonly [string, number])[], hint: string | undefined,
  { translate, limitText, setLimitText, limits, setLimits, adjusted, setAdjusted }: { translate: SessionTranslate } & Omit<ReturnType<typeof useModelLimits>, 'fromCodexConfig'>,
) {
  const label = translate(key === 'contextWindow' ? 'customModels.inputLimit' : key === 'maxOutput' ? 'customModels.outputLimit' : 'customModels.maxContext');
  // The max context follows the input limit once a value is settled (the field is left, or a preset pressed), never in
  // mid-typing; a lowered value is said beside the field until the next edit.
  const settle = (input: number | undefined, maxContext: number | undefined) => {
    const capped = capMaxContext(maxContext, input);
    if (capped === maxContext) return;
    setLimits(current => ({ ...current, maxContext: capped }));
    setLimitText(current => ({ ...current, maxContext: formatTokenLimit(capped) }));
    setAdjusted(capped);
  };
  const choose = (text: string, value: number | undefined | null) => {
    setLimitText(current => ({ ...current, [key]: text }));
    setLimits(current => ({ ...current, [key]: value ?? undefined }));
    if (key !== 'maxOutput') setAdjusted(undefined);
  };
  const choices = key === 'maxContext' ? contextPresets(limits.contextWindow) : presets;
  const description = key === 'contextWindow' ? translate('customModels.inputLimitHint') : key === 'maxContext'
    ? limits.contextWindow ? translate('customModels.maxContextHintCapped', { limit: formatTokenLimit(limits.contextWindow) }) : translate('customModels.maxContextHint')
    : undefined;
  return <label className="gg-model-field">
    <span className="gg-model-field-label">{label}</span>
    <Input type="text" inputMode="numeric" spellCheck={false} data-testid={`custom-model-${key}`} placeholder={translate('customModels.limitDefault')} value={limitText[key]}
      aria-invalid={parseTokenLimit(limitText[key]) === null ? true : undefined}
      onChange={(event) => choose(event.target.value, parseTokenLimit(event.target.value))}
      onBlur={key === 'maxOutput' ? undefined : event => { if (!leftForSave(event)) settle(limits.contextWindow, limits.maxContext); }} />
    <span className="gg-model-limit-presets">
      {choices.map(([text, value]) => <Button key={text} type="button" size="sm" variant="ghost" aria-pressed={limits[key] === value}
        onClick={() => { choose(text, value); if (key === 'contextWindow') settle(value, limits.maxContext); }}>{text}</Button>)}
    </span>
    {description && <span className="gg-model-hint">{description}</span>}
    {key === 'maxContext' && adjusted && <span className="gg-model-hint" data-tone="warning" data-testid="custom-model-maxContext-adjusted">
      {translate('customModels.maxContextAdjusted', { limit: formatTokenLimit(adjusted) })}</span>}
    {hint && <span className="gg-model-hint">{hint}</span>}
  </label>;
}

function checkbox(testId: string, label: string, checked: boolean, onChange: (checked: boolean) => void) {
  return <label className="gg-model-check" data-testid={testId}><Checkbox checked={checked} onCheckedChange={onChange} />{label}</label>;
}

function renderRoutes({
  advanced, routes, routeAddresses, routeAddressPlaceholder, updateRoute, setRoutes, addRoute,
  catalog, enabledModels, model, connection, editedModel, translate, protocolLabel,
}: {
  advanced: Advanced; routes: CustomModelRoute[]; routeAddresses: boolean;
  routeAddressPlaceholder: (outgoing: ModelProtocol) => string | undefined;
  updateRoute: (id: string, patch: Partial<CustomModelRoute>) => void;
  setRoutes: Dispatch<SetStateAction<CustomModelRoute[]>>; addRoute: () => void;
  catalog: boolean; enabledModels: string[]; model: string; connection: CustomModelConnection | undefined;
  editedModel: CustomModelEntry | undefined; translate: SessionTranslate; protocolLabel: (protocol: ModelProtocol) => string;
}) {
  return <>
    {advanced.customProtocol && <fieldset className="gg-model-routes" data-testid="custom-model-routes">
      <legend className="gg-model-field-label">{translate('customModels.routing')}</legend>
      {routes.map((route, index) => (
        <div key={route.id} className={`grid items-end gap-2 ${routeAddresses
          ? 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.15fr)_auto]'
          : 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1fr)_auto]'}`}>
          <label className="gg-model-route-cell">{translate('customModels.incoming')}
            <Select value={route.incoming} onValueChange={(value) => { if (value) updateRoute(route.id, { incoming: value }); }}>
              <SelectTrigger className="w-full" data-testid={`custom-model-route-incoming-${index}`}><SelectValue>{route.incoming === 'any' ? translate('customModels.anyProtocol') : protocolLabel(route.incoming)}</SelectValue></SelectTrigger>
              <SelectContent><SelectItem value="any">{translate('customModels.anyProtocol')}</SelectItem>
                {modelProtocolSchema.options.map(protocol => <SelectItem key={protocol} value={protocol}>{protocolLabel(protocol)}</SelectItem>)}
              </SelectContent>
            </Select>
          </label>
          <span className="self-end pb-2 text-foreground-muted" aria-hidden="true">→</span>
          <label className="gg-model-route-cell">{translate('customModels.outgoing')}
            <Select value={route.outgoing} onValueChange={(value) => { if (value) updateRoute(route.id, { outgoing: value }); }}>
              <SelectTrigger className="w-full" data-testid={`custom-model-route-outgoing-${index}`}><SelectValue>{protocolLabel(route.outgoing)}</SelectValue></SelectTrigger>
              <SelectContent>
                {modelProtocolSchema.options.map(protocol => <SelectItem key={protocol} value={protocol}>{protocolLabel(protocol)}</SelectItem>)}
              </SelectContent>
            </Select>
          </label>
          <label className="gg-model-route-cell">{translate('customModels.applicableModel')}
            <Select value={route.modelId ?? ''} onValueChange={(value) => updateRoute(route.id, { modelId: value || undefined })}>
              <SelectTrigger className="w-full" data-testid={`custom-model-route-model-${index}`}><SelectValue>{route.modelId ?? translate('customModels.allModels')}</SelectValue></SelectTrigger>
              <SelectContent><SelectItem value="">{translate('customModels.allModels')}</SelectItem>
                {(catalog ? [...new Set([...enabledModels, ...(route.modelId ? [route.modelId] : [])])] : [...new Set([...(model ? [model] : []), ...(connection?.models ?? []).map(({ id }) => id).filter(id => id !== editedModel?.id)])])
                  .map(id => <SelectItem key={id} value={id}>{id}</SelectItem>)}
              </SelectContent>
            </Select>
          </label>
          {routeAddresses && <label className="gg-model-route-cell">{translate('customModels.routeAddressColumn')}
            <Input type="url" aria-label={translate('customModels.routeAddress', { index: index + 1 })}
              data-testid={`custom-model-route-address-${index}`} value={route.baseUrl ?? ''}
              placeholder={routeAddressPlaceholder(route.outgoing)}
              onChange={(event) => updateRoute(route.id, { baseUrl: event.target.value })} />
          </label>}
          <IconButton size="sm" aria-label={translate('customModels.removeRoute', { index: index + 1 })}
            onClick={() => setRoutes(current => current.filter(({ id }) => id !== route.id))}><X aria-hidden className="size-4" /></IconButton>
        </div>
      ))}
      <Button type="button" size="sm" variant="outline" className="self-start" disabled={routes.length >= 100} onClick={addRoute}>{translate('customModels.addRoute')}</Button>
    </fieldset>}
  </>;
}

function renderProviderPicker({
  translate, group, preset, accountProvider, presetId, accountCreating, busy, providerIds, labelOf, chooseProvider, providerLabel,
}: {
  translate: SessionTranslate; group: NonNullable<CustomModelDialogProps['group']>; preset: ProviderPreset | undefined;
  accountProvider: ReturnType<typeof useModelProvider>['accountProvider']; presetId: string; accountCreating: boolean;
  busy: 'save' | null; providerIds: string[]; labelOf: (id: string) => string; chooseProvider: (id: string) => void;
  providerLabel: (id: string) => ReactNode;
}) {
  return <div className="gg-model-field">
    <span className="gg-model-field-label flex items-center justify-between">{translate(group === 'coding-plan' ? 'customModels.plan' : 'customModels.provider')}{(preset || accountProvider) && <Button type="button" size="sm" variant="link" className="gg-model-provider-link" onClick={() => openExternalLinkInBrowser(accountProvider === 'antigravity' ? 'https://antigravity.google/docs/plans' : accountProvider === 'claude' ? 'https://claude.ai/upgrade' : accountProvider === 'codex' ? 'https://chatgpt.com/pricing' : preset!.docsUrl)}>{translate(accountProvider ? 'customModels.purchasePlan' : 'customModels.docs')} ↗</Button>}</span>
    <Combobox
      value={presetId}
      disabled={accountCreating || !!busy}
      items={[{ label: null, items: providerIds }]}
      itemToStringLabel={labelOf}
      onValueChange={(id) => { if (id && id !== presetId) chooseProvider(id); }}
    >
      <ComboboxTrigger
        data-testid="custom-model-provider"
        aria-label={translate(group === 'coding-plan' ? 'customModels.plan' : 'customModels.provider')}
        className="gg-model-select-trigger flex w-full items-center justify-between rounded-md border border-border-1 bg-transparent text-left text-sm hover:border-border-2"
      >
        {providerLabel(presetId)}
        <ChevronDownIcon aria-hidden="true" className="pointer-events-none size-4 text-foreground-muted" />
      </ComboboxTrigger>
      <ComboboxContent className="min-w-(--anchor-width)">
        <ComboboxInput showTrigger={false} placeholder={translate('customModels.searchProviders')} />
        <ComboboxList>
          {(items: { label: string | null; items: string[] }) => <ComboboxGroup key={items.label ?? 'providers'} items={items.items} label={items.label}>
            <ComboboxCollection>
              {(id: string) => <ComboboxItem key={id} value={id}>{providerLabel(id)}</ComboboxItem>}
            </ComboboxCollection>
          </ComboboxGroup>}
        </ComboboxList>
        <ComboboxEmpty>{translate('customModels.noProviders')}</ComboboxEmpty>
      </ComboboxContent>
    </Combobox>
  </div>;
}

function renderModelAccount({
  accountProvider, accountAgent, agentsError, agentsReading, agents, machine, onClose, setAccountCreating, translate,
}: Pick<ReturnType<typeof useModelProvider>, 'accountAgent' | 'agentsError' | 'agentsReading' | 'agents'> & {
  accountProvider: NonNullable<ReturnType<typeof useModelProvider>['accountProvider']>;
  machine: string | null; onClose: () => void; setAccountCreating: (busy: boolean) => void; translate: SessionTranslate;
}) {
  return accountAgent ? <SubscriptionConnections key={accountProvider} agent={accountAgent} machine={machine} modelAccount={{ onClose, onBusyChange: setAccountCreating }} /> : agentsError ? <SettingsNote tone="danger" role="alert">{errorText(agentsError)} <Button size="sm" variant="outline" onClick={retryOf(agentsReading)}>{translate('common.retry')}</Button></SettingsNote> : agents ? <SettingsNote tone="danger">{translate('customModels.accountUnavailable')}</SettingsNote> : <Unknown className="h-9 w-full" />;
}

function renderModelAddress({
  preset, translate, endpoints, setAddress, recognized,
}: {
  preset: ProviderPreset | undefined; translate: SessionTranslate; endpoints: CustomModelMeta['endpoints'];
  setAddress: (baseUrl: string) => void; recognized: string;
}) {
  return !preset && <label className="gg-model-field"><span className="gg-model-field-label">{translate('customModels.address')}</span><Input data-testid="custom-model-address-0" type="url" required spellCheck={false} placeholder={translate('customModels.addressPlaceholder')} value={endpoints[0]?.baseUrl ?? ''} onChange={(event) => setAddress(event.target.value)} />{recognized && <span className="gg-model-hint" data-testid="custom-model-recognized">{recognized}</span>}</label>;
}

function renderModelKey({
  connection, keyInput, keyShown, keyRevealable, apiKey, source, keyProblem, setApiKey, toggleKey, translate, test, setTest, busy, testConnection,
}: Pick<ReturnType<typeof useModelKey>, 'keyInput' | 'keyShown' | 'keyRevealable' | 'apiKey' | 'setApiKey'> & {
  connection: CustomModelConnection | undefined; source: ConnectionModelSource | null; keyProblem: string; test: ConnectionTest;
  setTest: Dispatch<SetStateAction<ConnectionTest>>; toggleKey: () => Promise<void>; translate: SessionTranslate;
  busy: 'save' | null; testConnection: () => Promise<void>;
}) {
  return <div className="gg-model-field">
    <label className="gg-model-field-label" htmlFor="custom-model-key">API Key</label>
    <div className="gg-model-key-row">
      <span className="relative flex min-w-0 flex-1 items-center"><Input id="custom-model-key" ref={keyInput} data-testid="custom-model-key" type={keyShown ? 'text' : 'password'} className={keyRevealable ? 'pr-9' : undefined} required={!connection?.keySaved} autoComplete="off" spellCheck={false} value={apiKey} aria-invalid={test.kind === 'failed' ? true : undefined} placeholder={connection?.keySaved ? `••••••••${connection.discovered?.keyLast4 ?? ''}` : translate('customModels.keyPlaceholder')} onChange={(event) => { setApiKey(event.target.value); setTest({ kind: 'idle' }); }} />
        {keyRevealable && <IconButton size="sm" className="absolute right-1 top-1/2 -translate-y-1/2" aria-label={translate(keyShown ? 'customModels.hideKey' : 'customModels.showKey')} aria-pressed={keyShown} onClick={() => { void toggleKey(); }}>{keyShown ? <Eye aria-hidden className="size-4" /> : <EyeOff aria-hidden className="size-4" />}</IconButton>}</span>
      <Button type="button" variant="outline" data-testid="custom-model-test" disabled={!source || test.kind === 'testing' || !!busy} onClick={() => { void testConnection(); }}>
        {translate(test.kind === 'testing' ? 'customModels.testing' : 'customModels.test')}
      </Button>
    </div>
    {test.kind === 'ok' && <p className="gg-model-test-ok" role="status" data-testid="custom-model-test-result"><Check aria-hidden className="size-3" />{translate('customModels.testOk')}</p>}
    {test.kind === 'failed' && <p className="subscription-error" role="alert" data-testid="custom-model-test-result">{test.message}</p>}
    {test.kind === 'idle' && keyProblem && <p className="subscription-error" role="alert" data-testid="custom-model-key-problem">{keyProblem}</p>}
  </div>;
}

function renderModelSelection({
  catalog, reading, enabledModels, catalogEntries, setEnabledModels, listFrom, modelName, setModelName, setTest, translate,
}: Pick<ReturnType<typeof useCatalogDraft>, 'enabledModels' | 'catalogEntries' | 'setEnabledModels'> & {
  catalog: boolean; reading: ModelList; listFrom: string; modelName: string; setModelName: (name: string) => void;
  setTest: Dispatch<SetStateAction<ConnectionTest>>; translate: SessionTranslate;
}) {
  return catalog ? <CustomModelCatalog list={reading} enabled={enabledModels} entries={catalogEntries} onChange={setEnabledModels}
    allowManual={reading.kind === 'failed' || reading.kind === 'unlisted'} /> : <label className="gg-model-field gg-model-field-spaced"><span className="gg-model-field-label">{translate('customModels.modelName')}</span>
    <ModelNameField list={reading} from={listFrom} value={modelName} placeholder={translate('customModels.modelNamePlaceholder')} onChange={(name) => { setModelName(name); setTest({ kind: 'idle' }); }} />
  </label>;
}

function renderCatalogFields({
  enabledModels, protocolRow, routesFieldset, fastSupported, catalogEntries, limitDrafts, setLimitDrafts, setModelEdits,
}: Pick<ReturnType<typeof useCatalogDraft>, 'enabledModels' | 'catalogEntries' | 'limitDrafts' | 'setLimitDrafts' | 'setModelEdits'> & {
  protocolRow: ReactNode; routesFieldset: ReactNode; fastSupported: boolean;
}) {
  return enabledModels.length > 0 ? <div className="gg-model-advanced-fields">
    <CatalogModelFields entries={enabledModels.map(id => catalogEntries.get(id))} protocolControl={<>{protocolRow}{routesFieldset}</>} fastSupported={fastSupported}
      limitDrafts={limitDrafts} onLimitDraft={(key, text) => setLimitDrafts(({ [key]: _replaced, ...rest }) => text === undefined ? rest : { ...rest, [key]: text })}
      onChange={patch => setModelEdits(current => {
        // Only the field changed here is written to every model on; what each had otherwise stays its own.
        const next = new Map(current);
        for (const id of enabledModels) {
          const entry = current.get(id) ?? catalogEntries.get(id);
          next.set(id, { ...entry, ...(typeof patch === 'function' ? patch(entry) : patch), id });
        }
        return next;
      })} />
  </div> : <div className="gg-model-checks">{protocolRow}{routesFieldset}</div>;
}

function renderThinkingFields({
  advanced, setAdvanced, effortLabel, checkEffort, translate,
}: {
  advanced: Advanced; setAdvanced: Dispatch<SetStateAction<Advanced>>; effortLabel: (level: CustomModelEffortLevel | null) => string;
  checkEffort: (level: CustomModelEffortLevel, checked: boolean) => void; translate: SessionTranslate;
}) {
  return advanced.thinking && <div className="gg-model-thinking" data-testid="custom-model-thinking-levels">
    {!advanced.efforts.length && <p className="gg-model-hint" data-testid="custom-model-effort-hint">{translate('customModels.effortHint')}</p>}
    <div className="gg-model-field">
      <span className="gg-model-field-label" id="custom-model-default-effort-label">{translate('customModels.defaultEffort')}</span>
      <Select value={advanced.defaultEffort ?? 'auto'} onValueChange={(value) => setAdvanced(current => ({ ...current, defaultEffort: value === 'auto' || !value ? null : value as CustomModelEffortLevel }))}>
        <SelectTrigger className="w-full" data-testid="custom-model-default-effort" aria-labelledby="custom-model-default-effort-label"><SelectValue>{effortLabel(advanced.defaultEffort)}</SelectValue></SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start" sideOffset={9}>
          <SelectItem value="auto">{effortLabel(null)}</SelectItem>
          {advanced.efforts.map(level => <SelectItem key={level} value={level}>{effortLabel(level)}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    <div className="gg-model-field">
      <span className="gg-model-field-label">{translate('customModels.supportedEfforts')}</span>
      <div className="gg-model-levels">
        {CUSTOM_MODEL_EFFORT_LEVELS.map(level => <span key={level}>{checkbox(`custom-model-effort-${level}`, effortLabel(level), advanced.efforts.includes(level), checked => checkEffort(level, checked))}</span>)}
      </div>
    </div>
  </div>;
}

function renderSingleModelFields({
  advanced, check, checkThinking, fastCheckbox, protocolRow, routesFieldset, setAdvanced, effortLabel, checkEffort, fromCodexConfig, limits, editedModel, limitField, translate,
}: Parameters<typeof renderThinkingFields>[0] & {
  check: (key: 'toolCall' | 'image' | 'thinkingOnly' | 'thinkingOptional' | 'fast', checked: boolean) => void; checkThinking: (checked: boolean) => void;
  fastCheckbox: ReactNode; protocolRow: ReactNode; routesFieldset: ReactNode; fromCodexConfig: boolean; limits: SaveForm['limits'];
  editedModel: CustomModelEntry | undefined; limitField: (key: LimitKey, presets: readonly (readonly [string, number])[], hint?: string) => ReactNode;
}) {
  return <>
    <div className="gg-model-checks">
      {checkbox('custom-model-tool-call', translate('customModels.toolCall'), advanced.toolCall, checked => check('toolCall', checked))}
      {checkbox('custom-model-image', translate('customModels.image'), advanced.image, checked => check('image', checked))}
      {checkbox('custom-model-thinking', translate('customModels.thinking'), advanced.thinking, checkThinking)}
      {advanced.thinking && checkbox('custom-model-thinking-only', translate('customModels.thinkingOnly'), advanced.thinkingOnly, checked => check('thinkingOnly', checked))}
      {advanced.thinking && checkbox('custom-model-thinking-optional', translate('customModels.thinkingOptional'), advanced.thinkingOptional, checked => check('thinkingOptional', checked))}
      {fastCheckbox}
      {protocolRow}
    </div>
    {routesFieldset}
    {renderThinkingFields({ advanced, setAdvanced, effortLabel, checkEffort, translate })}
    <div className="gg-model-limits">
      {limitField('contextWindow', INPUT_LIMITS)}
      {limitField('maxOutput', OUTPUT_LIMITS)}
    </div>
    <div className="gg-model-limits">
      {limitField('maxContext', [], fromCodexConfig && limits.maxContext === editedModel?.contextWindow ? translate('customModels.contextFromCodex') : undefined)}
    </div>
  </>;
}

function renderDialogFooter({
  accountProvider, failure, busy, onClose, translate, formId, catalog, catalogChanged, typedKey, endpoints, connection, routes, advanced,
}: Pick<SaveForm, 'catalog' | 'typedKey' | 'endpoints' | 'connection' | 'routes' | 'advanced'> & {
  accountProvider: ReturnType<typeof useModelProvider>['accountProvider']; failure: string; busy: 'save' | null;
  onClose: () => void; translate: SessionTranslate; formId: string; catalogChanged: boolean;
}) {
  return !accountProvider && <div className="gg-model-dialog-footer">
    {/* Beside the button that was pressed: a long form (thinking levels, context lengths) puts its bottom out of view. */}
    {failure && <p className="subscription-error gg-model-dialog-failure" role="alert" data-testid="custom-model-save-failure">{failure}</p>}
    <Button type="button" variant="outline" disabled={!!busy} onClick={onClose}>{translate('common.cancel')}</Button>
    <Button type="submit" form={formId} data-testid="custom-model-save" disabled={!!busy || (catalog && !catalogChanged && !typedKey &&
      endpoints === connection?.endpoints && routes === (connection?.routes ?? routes) && advanced.customProtocol === Boolean(connection?.routes?.length))}>{translate(busy === 'save' ? 'subscriptions.connections.saving' : 'common.save')}</Button>
  </div>;
}

function useModelProvider({
  group, connection, initialAccount, translate,
}: Pick<CustomModelDialogProps, 'connection' | 'initialAccount'> & {
  group: NonNullable<CustomModelDialogProps['group']>; translate: SessionTranslate;
}) {
  const initialPreset = group === 'custom' ? undefined : providerPresets.find(preset => preset.group === group);
  const accountPreset = initialAccount === 'antigravity' ? 'antigravity-subscription' : initialAccount === 'codex' ? 'chatgpt-subscription' : 'claude-subscription';
  const [presetId, setPresetId] = useState(connection ? connection.preset ?? CUSTOM_PROVIDER : group === 'coding-plan' ? accountPreset : initialPreset?.id ?? CUSTOM_PROVIDER);
  const preset = providerPresets.find(({ id }) => id === presetId);
  const accountProvider = presetId === 'antigravity-subscription' ? 'antigravity' : presetId === 'claude-subscription' ? 'claude' : presetId === 'chatgpt-subscription' ? 'codex' : null;
  const agentsReading = useAgents();
  const agents = valueOf(agentsReading);
  const agentsError = agentsReading.state === 'error' ? agentsReading.error : null;
  const accountAgent = agents?.find(agent => agent.id === accountProvider);
  const providerIds = group === 'coding-plan'
    ? ['claude-subscription', 'chatgpt-subscription', 'antigravity-subscription', ...providerPresets.filter(item => item.group === group).map(item => item.id)]
    : [...providerPresets.filter(item => item.group === 'api').map(item => item.id), CUSTOM_PROVIDER];
  const labelOf = (id: string) => providerDisplayName(id, translate);
  const providerLabel = (id: string) => <span className="gg-model-provider-option">{providerIcon(id)}<span>{labelOf(id)}</span></span>;
  return { initialPreset, presetId, setPresetId, preset, accountProvider, agentsReading, agents, agentsError, accountAgent, providerIds, labelOf, providerLabel };
}

function providerDisplayName(id: string, translate: SessionTranslate) {
  return id === 'antigravity-subscription' ? 'Antigravity' : id === 'claude-subscription' ? translate('customModels.claudeAccount') : id === 'chatgpt-subscription' ? translate('customModels.codexAccount') : (name => name ? vendorName(name) : translate('customModels.custom'))(providerPresets.find(item => item.id === id)?.name);
}

function providerIcon(id: string) {
  if (id === 'antigravity-subscription') return <AppIcon id="antigravity" size={16} />;
  if (id === 'claude-subscription' || id === 'chatgpt-subscription') return <AppIcon id={id === 'claude-subscription' ? 'claude' : 'codex'} size={16} />;
  const item = providerPresets.find(entry => entry.id === id);
  if (!item) return <Sparkles aria-hidden className="size-4 shrink-0" />;
  const icon = modelProviderIcon({ id: item.id, name: item.name, iconKey: item.icon });
  return icon && <span className="gg-model-provider-icon" aria-hidden="true">{icon}</span>;
}

function useModelKey(machine: string | null, connection: CustomModelConnection | undefined) {
  const [apiKey, setApiKey] = useState('');
  const keyInput = useRef<HTMLInputElement>(null);
  // A key this computer holds is read into the field only when the eye is pressed, and only in its own window; the key
  // of a connection on another device never leaves it. The field still holding that key is not a new key.
  const [heldKey, setHeldKey] = useState('');
  const [keyShown, setKeyShown] = useState(false);
  const keyReadable = machine === null && !!window.electronAPI;
  // A typed key can always be shown; a saved one only where this device can read it back.
  const keyRevealable = !!apiKey || !connection?.keySaved || keyReadable;
  const typedKey = apiKey !== heldKey ? apiKey : '';
  const toggleKey = async (setFailure: (message: string) => void) => {
    if (!keyShown && !apiKey && connection?.keySaved && keyReadable) {
      try {
        const key = await window.electronAPI!.invoke(CUSTOM_MODEL_KEY_CHANNEL, connection.id) as string;
        setHeldKey(key); setApiKey(key);
      } catch (error) { setFailure(errorText(error)); return; }
    }
    setKeyShown(!keyShown);
  };
  return { keyInput, keyRevealable, keyShown, apiKey, setApiKey, typedKey, toggleKey };
}

function useModelLimits(connection: CustomModelConnection | undefined, editedModel: CustomModelEntry | undefined) {
  // A window read from Codex's config.toml (model_context_window) is this model's max context until the person changes it.
  const fromCodexConfig = Boolean(connection?.discovered?.source.startsWith('codex') && editedModel?.contextWindow && !editedModel.contextLengths?.length);
  // 「最大上下文」 stands for the lengths the menu offers; a record saved with a list shows its largest (owner 11-27 02:38).
  const savedMaxContext = editedModel?.contextLengths?.length ? Math.max(...editedModel.contextLengths) : fromCodexConfig ? editedModel?.contextWindow : undefined;
  const [limits, setLimits] = useState({ contextWindow: editedModel?.contextWindow, maxOutput: editedModel?.maxOutput, maxContext: savedMaxContext });
  const [limitText, setLimitText] = useState({
    contextWindow: formatTokenLimit(editedModel?.contextWindow), maxOutput: formatTokenLimit(editedModel?.maxOutput), maxContext: formatTokenLimit(savedMaxContext),
  });
  // The max context the form lowered to the input limit, said beside the field until the person edits a limit again.
  const [adjusted, setAdjusted] = useState<number>();
  return { fromCodexConfig, limits, setLimits, limitText, setLimitText, adjusted, setAdjusted };
}

function useModelConnectionSource({
  endpoints, translate, preset, typedKey, connection, catalog, modelName, machine,
}: Pick<SaveForm, 'endpoints' | 'preset' | 'typedKey' | 'connection' | 'catalog'> & {
  translate: SessionTranslate; modelName: string; machine: string | null;
}) {
  let normalized: CustomModelMeta['endpoints'] | null = null;
  let addressProblem = '';
  try { normalized = endpoints.map((endpoint) => ({ ...endpoint, baseUrl: normalizeModelBaseUrl(endpoint.baseUrl) })); }
  // The address's own rule is worded in English by the shared parser; said here in the person's language.
  catch { addressProblem = translate('customModels.addressInvalid'); }
  // A custom address, whether its key is typed here or held by the connection: the host recognizes which protocols it
  // speaks while it reads the models, and saving keeps what it found.
  const address = !preset && normalized?.[0] ? normalized[0].baseUrl : null;
  const keySource = typedKey ? { apiKey: typedKey } : connection?.keySaved ? { connectionId: connection.id } : null;
  // The check asks about the model named here, once the person has named one (gugu-dev#1617).
  // Managing a whole connection, the check asks about its first model, as editing that model does.
  const namedModel = catalog ? connection?.models[0]?.id ?? '' : modelName.trim();
  const source: ConnectionModelSource | null = !keySource || !normalized ? null
    : address ? { ...keySource, baseUrl: address, ...(namedModel ? { modelId: namedModel } : {}) } : { ...keySource, endpoints: normalized };
  const list = useConnectionModelList(machine, source);
  // The address and key the list is read for; naming a model asks again, and the list read so far stays offered meanwhile.
  const listFrom = JSON.stringify(source && { ...source, modelId: undefined });
  return { normalized, addressProblem, address, keySource, source, list, listFrom };
}

function connectionKeyProblem(list: ModelList, connection: CustomModelConnection | undefined, typedKey: string, preset: ProviderPreset | undefined, translate: SessionTranslate) {
  // What the background read found wrong with the key or address, until the person's own test replaces it. A preset has no
  // address field, so an address reason is said as what is known rather than "check this address" (B7-F03).
  return list.kind !== 'unlisted' || list.reason === 'no-list' ? ''
    : connection?.keySaved && !typedKey && list.reason === 'unauthorized' ? translate('customModels.heldKeyRefused')
      : translate(connectionProbeMessageKey(list.reason, Boolean(preset)));
}

type TestedModelList = { source: string; reading: ModelList };

function savedEndpointsAt(connection: CustomModelConnection | undefined, address: string | null) {
  return connection && address && normalizeModelBaseUrl(connection.endpoints[0]?.baseUrl ?? '') === address ? connection.endpoints : [];
}

function modelConnectionReading(
  { source, list, address, normalized }: ReturnType<typeof useModelConnectionSource>,
  connection: CustomModelConnection | undefined,
  tested: TestedModelList | null,
) {
  // What the address is known to take (gugu-dev#1617): the latest check of it, the person's own test or else the background
  // one. A protocol the saved connection recorded stays while no check has decided it (none finished yet, or it ran out of
  // time or could not reach the address), so a slow relay never makes the line, or a save, lose what the address takes.
  const reading = tested?.source === JSON.stringify(source) ? tested.reading : list;
  const fresh = reading.kind === 'listed' || reading.kind === 'unlisted' ? reading : null;
  const confirmed = fresh?.endpoints ?? [];
  const savedEndpoints = savedEndpointsAt(connection, address);
  const kept = savedEndpoints.filter(({ protocol }) => !confirmed.some(entry => entry.protocol === protocol) && (!fresh || fresh.undecided?.includes(protocol)));
  const checked = fresh ? [...confirmed, ...kept] : [];
  const probed = address ? [...confirmed, ...kept] : normalized ?? [];
  const routeEndpoints = probed.length ? probed : normalized ?? [];
  return { reading, checked, probed, routeEndpoints };
}

function modelRouteControls({
  routes, routeEndpoints, normalized, address, probed, translate, locale, setRoutes,
}: {
  routes: CustomModelRoute[]; routeEndpoints: CustomModelMeta['endpoints']; normalized: CustomModelMeta['endpoints'] | null;
  address: string | null; probed: CustomModelMeta['endpoints']; translate: SessionTranslate; locale: string;
  setRoutes: Dispatch<SetStateAction<CustomModelRoute[]>>;
}) {
  // The address column appears for a route that has its own upstream address or needs one: its outgoing protocol is not
  // one the main address answers.
  const routeAddresses = routes.some(({ baseUrl, outgoing }) => baseUrl || (routeEndpoints.length > 0 && !routeEndpoints.some(({ protocol }) => protocol === outgoing)));
  const routeAddressPlaceholder = (outgoing: ModelProtocol) => {
    const endpoint = routeEndpoints.find(({ protocol }) => protocol === outgoing);
    return endpoint?.baseUrl === normalized?.[0]?.baseUrl ? translate('customModels.sameApiAddress') : endpoint?.baseUrl;
  };
  const protocolLabel = (protocol: ModelProtocol) => translate(`customModels.${protocol}`);
  // Routing is automatic (owner 2026-11-27 03:17): the person sees one line of what the address takes, most preferred first.
  const recognized = address && probed.length ? translate('customModels.recognized', {
    protocols: new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' }).format([...new Set(probed.map(({ protocol }) => protocol))]
      .sort((a, b) => CONVERSION_PREFERENCE.indexOf(a) - CONVERSION_PREFERENCE.indexOf(b)).map(protocolLabel)),
  }) : '';
  const updateRoute = (id: string, patch: Partial<CustomModelRoute>) => setRoutes(current =>
    current.map(route => route.id === id ? { ...route, ...patch } : route));
  const addRoute = () => setRoutes(current => [{
    id: crypto.randomUUID(), incoming: 'any', outgoing: routeEndpoints[0]?.protocol ?? 'openai-chat-completions',
  }, ...current]);
  return { routeAddresses, routeAddressPlaceholder, protocolLabel, recognized, updateRoute, addRoute };
}

function useCatalogDraft(connection: CustomModelConnection | undefined) {
  // The connection's models as the person sets them here; nothing is saved until Save (catalog only).
  const [enabledModels, setEnabledModels] = useState(() => connection?.models.map(({ id }) => id) ?? []);
  const [modelEdits, setModelEdits] = useState<Map<string, CustomModelEntry>>(() => new Map());
  const [limitDrafts, setLimitDrafts] = useState<Partial<Record<LimitKey, string>>>({});
  const catalogEntries = new Map([...(connection?.disabledModels ?? []), ...(connection?.models ?? []), ...modelEdits.values()].map(entry => [entry.id, entry]));
  const catalogChanged = modelEdits.size > 0 || enabledModels.length !== connection?.models.length ||
    Boolean(connection?.models.some(({ id }) => !enabledModels.includes(id)));
  const catalogModelId = enabledModels[0] ?? connection?.models[0]?.id;
  return { catalogModelId, catalogChanged, enabledModels, setEnabledModels, modelEdits, setModelEdits, catalogEntries, limitDrafts, setLimitDrafts };
}

function useModelEfforts({
  model, machine, accountProvider, editedModel, setAdvanced, translate,
}: {
  model: string; machine: string | null; accountProvider: ReturnType<typeof useModelProvider>['accountProvider'];
  editedModel: CustomModelEntry | undefined; setAdvanced: Dispatch<SetStateAction<Advanced>>; translate: SessionTranslate;
}) {
  // The levels models.dev knows for the named model are checked for the person, once per name, until they check their own.
  const [lookupId, setLookupId] = useState(model);
  useEffect(() => {
    const timer = setTimeout(() => setLookupId(model), 400);
    return () => clearTimeout(timer);
  }, [model]);
  const catalogRead = useReplica(customModelEffortCatalog, !accountProvider && lookupId ? [machine, [lookupId]] : null);
  const catalogResult = catalogRead.state === 'unknown' ? undefined : valueOf(catalogRead)?.find(({ id }) => id === lookupId)?.result;
  const effortsChosen = useRef(false);
  const prefilledFor = useRef<string | null>(editedModel?.id ?? null);
  useEffect(() => {
    if (!catalogResult || prefilledFor.current === lookupId) return;
    prefilledFor.current = lookupId;
    if (effortsChosen.current) return;
    const efforts = customModelCatalogLevels(catalogResult);
    setAdvanced(current => current.thinking ? { ...current, efforts, defaultEffort: proposedDefaultEffort(efforts) ?? null } : current);
  }, [catalogResult, lookupId, setAdvanced]);

  const effortLabel = (level: CustomModelEffortLevel | null) => translate(level ? `customModels.effort.${level}` : 'customModels.effortAuto');
  // Checking a level proposes the default again; unchecking the default, or every level, proposes it by the same rule.
  const checkEffort = (level: CustomModelEffortLevel, checked: boolean) => {
    effortsChosen.current = true;
    setAdvanced(current => {
      const efforts = CUSTOM_MODEL_EFFORT_LEVELS.filter(item => item === level ? checked : current.efforts.includes(item));
      const repick = checked || current.defaultEffort === level || !efforts.length;
      return { ...current, efforts, defaultEffort: repick ? proposedDefaultEffort(efforts) ?? null : current.defaultEffort };
    });
  };

  return { effortsChosen, effortLabel, checkEffort };
}

function probeTestStatus(
  probe: CustomModelProtocolProbe, reading: ModelList,
  { model, preset, translate, probeTimeout }: { model: string; preset: ProviderPreset | undefined; translate: SessionTranslate; probeTimeout: string },
): ConnectionTest {
  const reason = reading.kind === 'unlisted' ? reading.reason : 'unreachable';
  const timedOut = !probe.endpoints.length && probe.failures.some(failure => failure.step !== 'models' && failure.reason === 'timeout');
  return model && !probe.endpoints.length && probe.unserved?.length ? { kind: 'failed', message: translate('customModels.modelNotServed', { model }) }
    : probe.endpoints.length ? { kind: 'ok' }
      : timedOut ? { kind: 'failed', message: probeTimeout }
        : probe.models.length ? { kind: 'ok' }
          : { kind: 'failed', message: translate(connectionProbeMessageKey(reason, Boolean(preset))) };
}

type PlatformTestSuccess = Extract<Awaited<ReturnType<AgentConfigRuntimeRpcClient['testCustomModel']>>, { success: true }>['data'];

function platformTestStatus(result: PlatformTestSuccess, typedKey: string, preset: ProviderPreset | undefined, translate: SessionTranslate): ConnectionTest {
  return result.kind !== 'unlisted' ? { kind: 'ok' } : {
    kind: 'failed',
    message: translate(!typedKey && result.reason === 'unauthorized' ? 'customModels.heldKeyRefused' : connectionProbeMessageKey(result.reason, Boolean(preset))),
  };
}

function modelConnectionTest({
  machine, translate, normalized, addressProblem, keySource, address, checkedModel, source, model, preset, typedKey, setTest, setTested,
}: Pick<ReturnType<typeof useModelConnectionSource>, 'normalized' | 'addressProblem' | 'keySource' | 'address' | 'source'> & {
  machine: string | null; translate: SessionTranslate; checkedModel: string | undefined; model: string;
  preset: ProviderPreset | undefined; typedKey: string;
  setTest: Dispatch<SetStateAction<ConnectionTest>>; setTested: Dispatch<SetStateAction<TestedModelList | null>>;
}) {
  const probeTimeout = translate('customModels.probeTimeout', { seconds: CUSTOM_MODEL_PROBE_DEADLINE_MS / 1000 });
  return async () => {
    if (!normalized) { setTest({ kind: 'failed', message: addressProblem }); return; }
    if (!keySource) return;
    setTest({ kind: 'testing' });
    try {
      const client = await getAgentConfigRuntimeClient(machine);
      const request = connectionTestRequest(keySource, address, normalized, checkedModel);
      if (request.kind === 'detect') {
        // The host ends its own check at the deadline; a host that does not answer at all is not waited for past it either.
        const probe = await within(client.detectCustomModelProtocols(request.input), CUSTOM_MODEL_PROBE_DEADLINE_MS + 5_000);
        if (probe === LATE) { setTest({ kind: 'failed', message: probeTimeout }); return; }
        if (!probe.success) throw new Error(errorText(probe.error));
        // What this test found is what the line under the address says, the same as the background check (gugu-dev#1617).
        const reading = probeModelList(probe.data);
        setTested({ source: JSON.stringify(source), reading });
        setTest(probeTestStatus(probe.data, reading, { model, preset, translate, probeTimeout }));
        return;
      }
      const result = await client.testCustomModel(request.input);
      if (!result.success) throw new Error(errorText(result.error));
      setTest(platformTestStatus(result.data, typedKey, preset, translate));
    } catch (error) { setTest({ kind: 'failed', message: refusalText(errorText(error), translate) ?? errorText(error) }); }
  };
}

type ModelSaveFields = Omit<SaveForm, 'endpoints' | 'unverified' | 'unverifiedReason'>;

function modelSaveAction({
  machine, translate, normalized, addressProblem, keySource, checkedModel, checked, onClose, setFailure, setBusy, ...form
}: ModelSaveFields & Pick<ReturnType<typeof useModelConnectionSource>, 'normalized' | 'addressProblem' | 'keySource'> & {
  machine: string | null; translate: SessionTranslate; checkedModel: string | undefined; checked: CustomModelMeta['endpoints'];
  onClose: () => void; setFailure: (failure: string) => void; setBusy: (busy: 'save' | null) => void;
}) {
  const { catalog, model, address } = form;
  return async () => {
    setFailure('');
    if (!normalized) { setFailure(addressProblem); return; }
    if (!catalog && !model) { setFailure(translate('subscriptions.connections.modelsRequired')); return; }
    setBusy('save');
    try {
      const client = await within(getAgentConfigRuntimeClient(machine), SAVE_ANSWER_MS);
      if (client === LATE) throw new Error(translate('customModels.saveNoAnswer'));
      let saved = normalized;
      let unverified: boolean | undefined;
      /** Why the connection is saved unverified: kept with it for diagnosis, never shown (owner 2026-11-27: a chat that fails says so). */
      let unverifiedReason: NonNullable<CustomModelMeta['unverifiedReason']> | undefined;
      if (address && keySource) {
        // What this test or the background check found; an address neither answered is checked again with the model named here.
        saved = checked;
        if (!saved.length) {
          // Whatever this check finds, the connection is saved and the dialog closes as on any save, with nothing marked or prompted
          // (owner 2026-11-27: "an error means something is wrong, but it must not stop the person saving"; "can't it just not mark
          // it?"): a chat with a model that does not work says so itself. A check slower than SAVE_CHECK_MS is not waited for. The format is not asked:
          // the first path that answered, refusing the key (401/403) or the model, exists, so it is that one, else OpenAI Chat at
          // the address as typed. The connection stays unverified until a save the address answers.
          const probe = await within(client.detectCustomModelProtocols(saveCheckRequest(keySource, address, checkedModel)), SAVE_CHECK_MS).catch(() => null);
          const found = probe && probe !== LATE && probe.success ? probe.data : null;
          const outcome = checkedOnSave(found, address, checkedModel);
          saved = outcome.endpoints;
          if (outcome.unverifiedReason) {
            unverified = true;
            unverifiedReason = outcome.unverifiedReason;
          }
        }
        unverified ??= false;
      }
      const request = buildCustomModelRequest({
        ...form, endpoints: saved, unverified, unverifiedReason,
      }, translate);
      const saving = client.saveCustomModel(request);
      const result = await within(saving, SAVE_ANSWER_MS);
      if (result === LATE) {
        // A slow settings process may still store it after this says it did not answer: the list rereads when it does.
        void saving.then((late) => { if (late.success) void customModels.refresh(machine); }, () => undefined);
        throw new Error(translate('customModels.saveNoAnswer'));
      }
      if (!result.success) throw new Error(saveRefusal(errorText(result.error), translate));
      // Saved: a list that is slow to reread does not hold the dialog open (it rereads on its own).
      await within(customModels.refresh(machine), SAVE_ANSWER_MS).catch(() => undefined);
      onClose();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(null); }
  };
}

/** The settings process words its refusals in English: each one this dialog can meet is said here with what to do next. */
function refusalText(text: string, translate: SessionTranslate) {
  const key = SAVE_REFUSALS.find(([english]) => text.includes(english))?.[1];
  return key ? translate(key) : null;
}

/** A refusal this dialog has no words for goes to the log; the person is told only that it was not saved. */
function saveRefusal(text: string, translate: SessionTranslate) {
  const known = refusalText(text, translate);
  if (!known) log.warn({ detail: text }, 'custom model save refused');
  return known ?? translate('customModels.saveFailed');
}

function editedCustomModel(connection: CustomModelConnection | undefined, modelId: string | undefined) {
  return modelId === undefined ? connection?.models[0] : connection?.models.find(({ id }) => id === modelId);
}

function useModelEndpoints(connection: CustomModelConnection | undefined, initialPreset: ProviderPreset | undefined) {
  return useState<CustomModelMeta['endpoints']>(connection?.endpoints ?? initialPreset?.endpoints ?? [{ protocol: 'openai-chat-completions', baseUrl: '' }]);
}

function useModelDraft(
  connection: CustomModelConnection | undefined, editedModel: CustomModelEntry | undefined, initialRoute: CustomModelDialogProps['initialRoute'],
) {
  const [modelName, setModelName] = useState(editedModel?.id ?? '');
  const [routes, setRoutes] = useState<CustomModelRoute[]>(() => {
    const existing = connection?.routes ?? [];
    return initialRoute && existing.length < 100 ? [{ ...initialRoute, id: crypto.randomUUID() }, ...existing] : existing;
  });
  const [advanced, setAdvanced] = useState<Advanced>(() => advancedOf(editedModel, routes));
  return { modelName, setModelName, routes, setRoutes, advanced, setAdvanced };
}

function modelAdvancedControls({
  routeEndpoints, routes, addRoute, setAdvanced,
}: {
  routeEndpoints: CustomModelMeta['endpoints']; routes: CustomModelRoute[]; addRoute: () => void;
  setAdvanced: Dispatch<SetStateAction<Advanced>>;
}) {
  // Fast is a request field of the OpenAI protocols: unavailable once the address is known to speak neither.
  const fastSupported = !routeEndpoints.length || fastCarried(routeEndpoints);
  const check = (key: 'toolCall' | 'image' | 'thinkingOnly' | 'thinkingOptional' | 'fast', checked: boolean) =>
    setAdvanced(current => ({ ...current, [key]: checked }));
  const checkThinking = (thinking: boolean) => setAdvanced(current => thinking ? { ...current, thinking, ...THINKING_ON, efforts: [] } : { ...current, thinking });
  const checkCustomProtocol = (customProtocol: boolean) => {
    if (customProtocol && !routes.length) addRoute();
    setAdvanced(current => ({ ...current, customProtocol }));
  };
  return { fastSupported, check, checkThinking, checkCustomProtocol };
}

function chooseModelProvider({
  setPresetId, setRoutes, setTest, setAdvanced, effortsChosen, setEndpoints,
}: Pick<ReturnType<typeof useModelProvider>, 'setPresetId'> & Pick<ReturnType<typeof useModelDraft>, 'setRoutes' | 'setAdvanced'>
  & Pick<ReturnType<typeof useModelEfforts>, 'effortsChosen'> & {
  setTest: Dispatch<SetStateAction<ConnectionTest>>; setEndpoints: Dispatch<SetStateAction<CustomModelMeta['endpoints']>>;
}) {
  return (id: string) => {
    setPresetId(id); setRoutes([]); setTest({ kind: 'idle' });
    setAdvanced(advancedReset());
    effortsChosen.current = false;
    const next = providerPresets.find((item) => item.id === id);
    if (id !== 'claude-subscription' && id !== 'chatgpt-subscription' && id !== 'antigravity-subscription') setEndpoints(next?.endpoints ?? [{ protocol: 'openai-chat-completions', baseUrl: '' }]);
  };
}

function renderProtocolRow(advanced: Advanced, connection: CustomModelConnection | undefined, checkCustomProtocol: (checked: boolean) => void, translate: SessionTranslate) {
  // Unchecking Custom protocol drops the routes this connection already has when it saves: said under the box, not asked in a modal.
  const droppingRoutes = advanced.customProtocol ? 0 : connection?.routes?.length ?? 0;
  return <div className="gg-model-check-row">
    {checkbox('custom-model-custom-protocol', translate('customModels.customProtocol'), advanced.customProtocol, checkCustomProtocol)}
    {droppingRoutes > 0 && <p className="gg-model-hint" data-tone="warning" role="status" data-testid="custom-model-drop-routes">
      {translate('customModels.dropRoutes', { count: droppingRoutes })}</p>}
  </div>;
}

function renderFastOption(advanced: Advanced, fastSupported: boolean, check: ReturnType<typeof modelAdvancedControls>['check'], translate: SessionTranslate) {
  return <label className="gg-model-check" data-testid="custom-model-fast" data-disabled={fastSupported ? undefined : ''}>
    <Checkbox checked={advanced.fast && fastSupported} disabled={!fastSupported} onCheckedChange={checked => check('fast', checked)} />{translate('customModels.fast')}</label>;
}

function customModelDialogTitle(connection: CustomModelConnection | undefined, group: NonNullable<CustomModelDialogProps['group']>) {
  return connection ? 'customModels.edit' : group === 'coding-plan' ? 'customModels.addPlan' : group === 'api' ? 'customModels.addApi' : 'customModels.add';
}

export function CustomModelDialog({ machine, connection, modelId, group = providerPresets.find(preset => preset.id === connection?.preset)?.group ?? 'custom',
  initialAccount, initialRoute, manageCatalog = false, onClose }: CustomModelDialogProps) {
  const { translate, locale } = useSessionMessages();
  // A new connection offers the models its address lists to check, as managing a saved one does (gugu-dev#1969).
  const catalog = manageCatalog || !connection;
  const provider = useModelProvider({ group, connection, initialAccount, translate });
  const { initialPreset, setPresetId, preset, accountProvider } = provider;
  const editedModel = editedCustomModel(connection, modelId);
  const [endpoints, setEndpoints] = useModelEndpoints(connection, initialPreset);
  const key = useModelKey(machine, connection);
  const { keyInput, typedKey } = key;
  const { modelName, setModelName, routes, setRoutes, advanced, setAdvanced } = useModelDraft(connection, editedModel, initialRoute);
  const modelLimits = useModelLimits(connection, editedModel);
  const { fromCodexConfig, limits, limitText } = modelLimits;
  const [test, setTest] = useState<ConnectionTest>({ kind: 'idle' });
  const [tested, setTested] = useState<TestedModelList | null>(null);
  const [busy, setBusy] = useState<'save' | null>(null);
  const [accountCreating, setAccountCreating] = useState(false);
  const [failure, setFailure] = useState('');
  const connectionSource = useModelConnectionSource({ endpoints, translate, preset, typedKey, connection, catalog, modelName, machine });
  const { normalized, addressProblem, address, keySource, source, list, listFrom } = connectionSource;
  const keyProblem = connectionKeyProblem(list, connection, typedKey, preset, translate);
  const { reading, checked, probed, routeEndpoints } = modelConnectionReading(connectionSource, connection, tested);
  const { routeAddresses, routeAddressPlaceholder, protocolLabel, recognized, updateRoute, addRoute } = modelRouteControls({
    routes, routeEndpoints, normalized, address, probed, translate, locale, setRoutes,
  });
  const model = modelName.trim();

  const catalogDraft = useCatalogDraft(connection);
  const { catalogModelId, catalogChanged, enabledModels, modelEdits, catalogEntries, limitDrafts } = catalogDraft;
  const checkedModel = catalog ? catalogModelId : model;

  const { effortsChosen, effortLabel, checkEffort } = useModelEfforts({ model, machine, accountProvider, editedModel, setAdvanced, translate });
  const { fastSupported, check, checkThinking, checkCustomProtocol } = modelAdvancedControls({ routeEndpoints, routes, addRoute, setAdvanced });
  const setAddress = (baseUrl: string) => {
    setTest({ kind: 'idle' });
    setEndpoints((current) => current.map((endpoint, i) => i === 0 ? { ...endpoint, baseUrl } : endpoint));
  };
  const testConnection = modelConnectionTest({ machine, translate, normalized, addressProblem, keySource, address, checkedModel, source, model, preset, typedKey, setTest, setTested });
  const chooseProvider = chooseModelProvider({ setPresetId, setRoutes, setTest, setAdvanced, effortsChosen, setEndpoints });
  const save = modelSaveAction({
    machine, translate, normalized, addressProblem, keySource, checkedModel, checked, onClose, setFailure, setBusy,
    connection, preset, catalog, address, typedKey, advanced, routes, editedModel, model, limits, limitText, enabledModels, modelEdits, catalogEntries, limitDrafts,
  });
  const protocolRow = renderProtocolRow(advanced, connection, checkCustomProtocol, translate);
  const routesFieldset = renderRoutes({
    advanced, routes, routeAddresses, routeAddressPlaceholder, updateRoute, setRoutes, addRoute,
    catalog, enabledModels, model, connection, editedModel, translate, protocolLabel,
  });
  const fastCheckbox = renderFastOption(advanced, fastSupported, check, translate);
  const limitField = (key: LimitKey, presets: readonly (readonly [string, number])[], hint?: string) =>
    renderLimitField(key, presets, hint, { ...modelLimits, translate });
  const formId = 'custom-model-form';
  return <Dialog open onOpenChange={(open) => { if (!open && !busy && !accountCreating) onClose(); }}>
    <DialogContent className="gg-model-dialog sm:max-w-[640px]" data-testid="custom-model-dialog"
      initialFocus={connection && !connection.keySaved ? keyInput : undefined}>
      <DialogHeader>
        <DialogTitle>{translate(customModelDialogTitle(connection, group))}</DialogTitle>
      </DialogHeader>
      <DialogContentArea className="gg-model-dialog-body">
        {renderProviderPicker({ ...provider, translate, group, accountCreating, busy, chooseProvider })}
        {accountProvider ? renderModelAccount({ ...provider, accountProvider, machine, onClose, setAccountCreating, translate }) : <form id={formId} className="gg-model-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          {renderModelAddress({ preset, translate, endpoints, setAddress, recognized })}
          {renderModelKey({ ...key, connection, source, keyProblem, translate, test, setTest, busy, testConnection, toggleKey: () => key.toggleKey(setFailure) })}
          {renderModelSelection({ ...catalogDraft, catalog, reading, listFrom, modelName, setModelName, setTest, translate })}
          <div className="gg-model-advanced" data-testid="custom-model-advanced">
            <span className="gg-model-field-label">{translate('customModels.advancedConfig')}</span>
            {catalog ? renderCatalogFields({ ...catalogDraft, protocolRow, routesFieldset, fastSupported }) : renderSingleModelFields({
              advanced, check, checkThinking, fastCheckbox, protocolRow, routesFieldset, setAdvanced, effortLabel, checkEffort, fromCodexConfig, limits, editedModel, limitField, translate,
            })}
          </div>
        </form>}
      </DialogContentArea>
      {renderDialogFooter({ accountProvider, failure, busy, onClose, translate, formId, catalog, catalogChanged, typedKey, endpoints, connection, routes, advanced })}
    </DialogContent>
  </Dialog>;
}
