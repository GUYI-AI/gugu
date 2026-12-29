import { useEffect, useRef, useState } from 'react';
import { modelImportOrigin, modelKeyAvailable } from './model-import-source';
import { displayModelAddress, uncheckedOpenAiAddress } from './custom-model-address';
import { contextTierChoice } from '@gugu/session-core/models/context-threshold';
import { CatalogModelFields, CustomModelCatalog, ModelTokenLimits } from './CustomModelCatalog';
import { capMaxContext, formatTokenLimit, maxContextOf, parseTokenLimit, type LimitKey } from './token-limits';
import { electronApi } from '@/session/renderer/lib/electron-api';
import {
  CONVERSION_PREFERENCE, CUSTOM_MODEL_EFFORT_LEVELS, CUSTOM_MODEL_PROBE_DEADLINE_MS, CUSTOM_MODEL_KEY_CHANNEL, FAST_PROTOCOLS, customModelApiUrl, customModelAcceptsImages, customModelCatalogLevels, customModelRouteSchema,
  customModelThinks, modelProtocolSchema, normalizeModelBaseUrl, proposedDefaultEffort,
  type CustomModelConnection, type CustomModelEffortLevel, type CustomModelEntry, type CustomModelMeta, type CustomModelRoute, type ModelProtocol,
} from '@gugu/session-core/models/custom-model';
import { officialEndpointsAt, providerPresets, type ProviderPreset } from '@gugu/session-core/models/provider-presets';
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
import { ModelNameField, listedModels, useConnectionModelList, probeModelList, statedWindows, type ConnectionModelSource, type ModelList } from '@renderer/features/settings/subscriptions/ConnectionModelPicker';
import { unconfirmedProtocolsOf, type CustomModelProtocolProbe } from '@gugu/session-core/workspace-server/agent-config';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import { connectionProbeMessageKey, modelRefusedMessages } from '@renderer/features/settings/subscriptions/connection-probe-messages';
import { customModelEffortCatalog, customModels } from '@renderer/features/sessions/session-config/custom-models';
import { modelProviderIcon } from '@renderer/features/sessions/session-config/model-provider-icon';
import { SUPPORTED_LOCALES } from '../../../shared/locale';
import { hostCatalog } from '../../../shared/host-localization';
import { AccountMark } from './AccountMark';
import { signInAccount } from './sign-in-accounts';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { retryOf, useReplica, valueOf } from '@/lib/replica';
import { agentsMetadata } from '@renderer/lib/stores/agent-replicas';
import { SubscriptionConnections } from '@renderer/features/settings/subscriptions/SubscriptionConnections';
import { Unknown } from '@/components/ui/Unknown';
import { AppIcon } from '@renderer/lib/components/app-icon';
import { Check, ChevronDownIcon, ChevronRightIcon, Eye, EyeOff, Sparkles, X } from '@/lib/icons';
import { IconButton } from '@/components/ui/IconButton';
import { SettingsNote } from './SettingsPrimitives';
import './ModelSettings.css';
import { rendererLogger } from '../../lib/log';

const log = rendererLogger('settings/custom-model');

type Advanced = Required<Pick<CustomModelEntry, 'toolCall' | 'image' | 'thinking' | 'thinkingOnly' | 'thinkingOptional' | 'fast'>> & {
  customProtocol: boolean;
  efforts: CustomModelEffortLevel[];
  /** null = Automatic: the request carries no level. */
  defaultEffort: CustomModelEffortLevel | null;
  persistent: boolean;
};

const advancedReset = (): Advanced => ({
  toolCall: true, image: false, thinking: false, thinkingOnly: false, thinkingOptional: false, fast: false,
  customProtocol: false, efforts: [], defaultEffort: null, persistent: false,
});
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
    persistent: entry.persistent ?? false,
  };
}

/**
 * Persistent on the computer this connection is saved on. Offered only when an engine there declares it (an older Gugu
 * or CLI does not, and would drop what was checked), and carried only by an address such an engine speaks itself.
 */
function usePersistentSupport(machine: string | null) {
  const agents = valueOf(useReplica(agentsMetadata, [machine])) ?? [];
  const declarers = agents.filter(({ capabilities }) => capabilities.effort.kind === 'selectable' && capabilities.effort.declaredOnlyOptions?.persistent);
  const carried = (endpoints: CustomModelMeta['endpoints']) => !endpoints.length
    || declarers.some(({ capabilities }) => endpoints.some(({ protocol }) => capabilities.modelProtocols?.includes(protocol)));
  return { offered: declarers.length > 0, carried };
}

const CUSTOM_PROVIDER = 'custom';
const defaultEndpoints = (): CustomModelMeta['endpoints'] => [{ protocol: 'openai-chat-completions', baseUrl: '' }];
/** The accounts a person signs in to, in the order the sign-in dialog offers them; names and marks are `signInAccount`'s. */
const ACCOUNT_PRESETS = [
  { id: 'chatgpt-subscription', agent: 'codex', label: 'customModels.codexAccount' },
  { id: 'claude-subscription', agent: 'claude', label: 'customModels.claudeAccount' },
  { id: 'antigravity-subscription', agent: 'antigravity', label: null },
] as const;

type ConnectionTest = { kind: 'idle' } | { kind: 'testing' } | { kind: 'ok' } | { kind: 'failed'; message: string };

/** How long saving waits for its own check of the address; past it the connection is saved unverified (owner 2026-11-27). */
const SAVE_CHECK_MS = 6_000;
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
  return reading.kind === 'unlisted' && reading.reason !== 'no-list' ? reading.reason : 'answered';
}

const SAVE_REFUSALS: readonly (readonly [string, SessionMessageLookupKey])[] = [
  ['Add a new connection to change this API address', 'customModels.saveRefused.addressInUse'],
  ['The custom model no longer exists', 'customModels.saveRefused.gone'],
  ['An API key is required on this device', 'customModels.saveRefused.keyMissing'],
  ['API key is unavailable on this device', 'customModels.saveRefused.keyMissing'],
  ['Secure secret storage is unavailable', 'customModels.saveRefused.keychain'],
  // What a machine says since it words this for the person, in its own language.
  ...SUPPORTED_LOCALES.map(locale => [hostCatalog(locale).hostErrors.noKeychain, 'customModels.saveRefused.keychain'] as const),
  ['-25308', 'customModels.saveRefused.keychain'],
  ['errSecInteractionNotAllowed', 'customModels.saveRefused.keychain'],
  ['Error while encrypting the text provided to safeStorage.encryptString', 'customModels.saveRefused.keychain'],
  ['Encryption is not available', 'customModels.saveRefused.keychain'],
];

type KeySource = { apiKey: string } | { connectionId: string };

const fastCarried = (known: CustomModelMeta['endpoints']) => known.some(({ protocol }) => FAST_PROTOCOLS.includes(protocol));

/** A model as it is saved: without the models.dev levels read alongside it. */
const stored = ({ effortCatalog: _catalog, ...rest }: CustomModelEntry) => rest;

// A failed probe keeps what the provider's docs give for the address, else the responding path, if any, and records why it is unverified.
function checkedOnSave(found: CustomModelProtocolProbe | null, address: string, modelId: string | undefined): {
  endpoints: CustomModelMeta['endpoints']; unverifiedReason?: NonNullable<CustomModelMeta['unverifiedReason']>;
} {
  const endpoints = found?.endpoints ?? [];
  if (endpoints.length) return { endpoints };
  const official = officialEndpointsAt(address);
  return {
    endpoints: official.length ? official : [found?.unserved?.[0] ?? found?.refused?.[0] ?? { protocol: 'openai-chat-completions', baseUrl: uncheckedOpenAiAddress(address) }],
    unverifiedReason: { reason: found ? uncheckedReason(found) : 'unchecked', modelId },
  };
}

type CustomModelDialogProps = {
  machine: string | null; connection?: CustomModelConnection; group?: 'coding-plan' | 'api' | 'custom';
  /** The model of `connection` this dialog edits; its other models are kept as they are. */
  modelId?: string;
  /** Edits the whole saved connection instead of one model: which of its models are on, and their settings together. */
  manageCatalog?: boolean;
  initialRoute?: Omit<CustomModelRoute, 'id'>; onClose: () => void; onSaved?: () => void;
  importProgress?: { index: number; total: number; onSkip: () => void };
};

function checkbox(testId: string, label: string, checked: boolean, onChange: (checked: boolean) => void) {
  return <label className="gg-model-check" data-testid={testId}><Checkbox checked={checked} onCheckedChange={onChange} />{label}</label>;
}

function useSavedCatalog(machine: string | null, source: ConnectionModelSource | null, requestAddress: string | null | undefined, {
  connection, catalog, typedKey,
}: Pick<CustomModelDialogProps, 'connection'> & { catalog: boolean; typedKey: string }) {
  const confirmationRequired = Boolean(connection && !connection.confirmedAt);
  const sameAddress = connection && requestAddress !== undefined && (requestAddress === null || customModelApiUrl(connection) === requestAddress);
  // Opening an unconfirmed saved catalog only lists names at the saved address. It does not check or confirm protocols.
  const readUnconfirmed = catalog && !connection?.pendingImport && (sameAddress || Boolean(typedKey));
  const automatic = useConnectionModelList(machine, !confirmationRequired || readUnconfirmed ? source : null, confirmationRequired);
  const configured = connection?.models.map(({ id }) => id) ?? [];
  const list: ModelList = !catalog && confirmationRequired && configured.length ? { kind: 'listed', models: configured } : automatic.list;
  const held = sameAddress && !typedKey ? connection : undefined;
  return { list, confirmationRequired, automaticModels: automatic.models, savedCatalog: held?.catalogModels, savedWindows: held?.catalogWindows };
}

function useModelConnectionSource({
  endpoints, translate, preset, typedKey, connection, catalog, modelName, rawAddress, machine,
}: {
  endpoints: CustomModelMeta['endpoints']; preset: ProviderPreset | undefined; connection: CustomModelConnection | undefined;
  typedKey: string; catalog: boolean;
  translate: SessionTranslate; modelName: string; rawAddress: string; machine: string | null;
}) {
  let normalized: CustomModelMeta['endpoints'] | null = null;
  let addressProblem = '';
  try { normalized = endpoints.map((endpoint) => ({ ...endpoint, baseUrl: normalizeModelBaseUrl(endpoint.baseUrl) })); }
  // The address's own rule is worded in English by the shared parser; said here in the person's language.
  catch { addressProblem = translate('customModels.addressInvalid'); }
  // Keep the raw prefill for identity and saving; normalization belongs to requests to the configured address.
  const address = !preset && normalized?.[0] ? rawAddress : null;
  const keySource = typedKey ? { apiKey: typedKey } : modelKeyAvailable(connection) && connection ? { connectionId: connection.id } : null;
  // The check asks about the model named here, once the person has named one (gugu-dev#1617).
  // Managing a whole connection, the check asks about its first model, as editing that model does.
  const namedModel = catalog ? connection?.models[0]?.id ?? '' : modelName.trim();
  const requestAddress = address ? normalizeModelBaseUrl(address) : null;
  const source: ConnectionModelSource | null = !keySource || !normalized ? null
    : requestAddress ? { ...keySource, baseUrl: requestAddress, ...(namedModel ? { modelId: namedModel } : {}) } : { ...keySource, endpoints: normalized };
  const catalogReading = useSavedCatalog(machine, source, normalized ? requestAddress : undefined, { connection, catalog, typedKey });
  const listFrom = JSON.stringify([machine, source && { ...source, modelId: undefined }]);
  const sourceKey = JSON.stringify([machine, source]);
  return { normalized, addressProblem, address, keySource, source, listFrom, sourceKey, ...catalogReading };
}

function connectionKeyProblem(list: ModelList, connection: CustomModelConnection | undefined, typedKey: string, preset: ProviderPreset | undefined, translate: SessionTranslate) {
  return list.kind !== 'unlisted' || list.reason === 'no-list' ? ''
    : connection?.keySaved && !typedKey && list.reason === 'unauthorized' ? translate('customModels.heldKeyRefused')
      : translate(connectionProbeMessageKey(list.reason, Boolean(preset)));
}

type TestedModelList = { source: string; reading: ModelList; models: string[]; probe?: CustomModelProtocolProbe };

function useTestedModelList(sourceKey: string) {
  const [tested, setTested] = useState<TestedModelList | null>(null);
  function recordTestReading(reading: ModelList, probe?: CustomModelProtocolProbe) {
    const models = listedModels(reading);
    setTested(prior => ({ source: sourceKey, reading, probe, models: models.length ? models : prior?.source === sourceKey ? prior.models : [] }));
  }
  return { currentTest: tested?.source === sourceKey ? tested : null, recordTestReading };
}

function savedEndpointsAt(connection: CustomModelConnection | undefined, address: string | null) {
  return connection && address && customModelApiUrl(connection) === address ? connection.endpoints : [];
}

function modelConnectionReading(
  { list, address, normalized, confirmationRequired }: ReturnType<typeof useModelConnectionSource>,
  connection: CustomModelConnection | undefined,
  tested: TestedModelList | null,
) {
  // What the address is known to take: an explicit test, or the existing background check for confirmed/manual forms.
  // A protocol the saved connection recorded stays while no check has decided it (none finished yet, or it ran out of
  // time or could not reach the address), so a slow relay never makes the line, or a save, lose what the address takes.
  const reading = tested?.reading ?? list;
  const protocolReading = reading.kind === 'failed' ? list : reading;
  const fresh = (!confirmationRequired || tested?.probe) && (protocolReading.kind === 'listed' || protocolReading.kind === 'unlisted') ? protocolReading : null;
  const confirmed = fresh?.endpoints ?? [];
  const savedEndpoints = savedEndpointsAt(connection, address);
  const kept = savedEndpoints.filter(({ protocol }) => !confirmed.some(entry => entry.protocol === protocol) && (!fresh || fresh.undecided?.includes(protocol)));
  const checked = fresh ? [...confirmed, ...kept] : [];
  const probed = address ? [...confirmed, ...kept] : normalized ?? [];
  const routeEndpoints = probed.length ? probed : normalized ?? [];
  // Before this form has checked anything, what the last check of this address left open still is.
  const unasked = fresh ? fresh.unconfirmed : connection && address && customModelApiUrl(connection) === address ? connection.unconfirmedProtocols : undefined;
  const unconfirmed = address ? (unasked ?? []).filter(protocol => !probed.some(entry => entry.protocol === protocol)) : [];
  return { reading, checked, probed, routeEndpoints, unconfirmed };
}

function probeTestStatus(
  probe: CustomModelProtocolProbe, reading: ModelList,
  { model, preset, translate, probeTimeout }: { model: string | undefined; preset: ProviderPreset | undefined; translate: SessionTranslate; probeTimeout: string },
): ConnectionTest {
  if (probe.endpoints.length) return { kind: 'ok' };
  if (model && probe.unserved?.length) return { kind: 'failed', message: translate(modelRefusedMessages['model-not-found'], { model }) };
  if (probe.failures.some(failure => failure.step !== 'models' && failure.reason === 'timeout')) return { kind: 'failed', message: probeTimeout };
  if (probe.failures.some(failure => failure.step !== 'models' && failure.reason === 'unavailable')) return { kind: 'failed', message: translate(connectionProbeMessageKey('unavailable')) };
  if (model && (reading.kind === 'listed' || (reading.kind === 'unlisted' && reading.reason === 'no-list'))) {
    if (probe.failures.some(({ reason }) => reason === 'unauthorized')) return { kind: 'failed', message: translate(connectionProbeMessageKey('unauthorized')) };
    if (probe.failures.some(({ reason }) => reason === 'refused')) return { kind: 'failed', message: translate(modelRefusedMessages.refused, { model }) };
  }
  return probe.models.length ? { kind: 'ok' }
    : { kind: 'failed', message: translate(connectionProbeMessageKey(reading.kind === 'unlisted' ? reading.reason : 'unreachable', Boolean(preset))) };
}

function refusalText(text: string, translate: SessionTranslate) {
  const key = SAVE_REFUSALS.find(([english]) => text.includes(english))?.[1];
  return key ? translate(key) : null;
}

function saveRefusal(text: string, translate: SessionTranslate) {
  const known = refusalText(text, translate);
  if (!known) log.warn({ detail: text }, 'custom model save refused');
  return known ?? translate('customModels.saveFailed');
}

// Said only when there is something to say or to clear: every other save keeps its shape.
function unconfirmedField(protocols: ModelProtocol[], connection: CustomModelConnection | undefined) {
  return protocols.length || connection?.unconfirmedProtocols ? { unconfirmedProtocols: protocols } : {};
}

const dialogTitles = { 'coding-plan': 'subscriptions.connections.signIn', api: 'customModels.addApi', custom: 'customModels.add' } as const;

function firstModelList(...lists: (string[] | undefined)[]): string[] {
  return lists.find(models => models?.length) ?? [];
}

function useProviders(group: NonNullable<CustomModelDialogProps['group']>, connection: CustomModelConnection | undefined, translate: SessionTranslate) {
  const initialPreset = group === 'api' ? providerPresets.find(preset => preset.group === group) : undefined;
  // Signing in: no account until the person picks one of the rows.
  const [presetId, setPresetId] = useState(connection ? connection.preset ?? CUSTOM_PROVIDER : group === 'coding-plan' ? '' : initialPreset?.id ?? CUSTOM_PROVIDER);
  const preset = providerPresets.find(({ id }) => id === presetId);
  const account = ACCOUNT_PRESETS.find(({ id }) => id === presetId);
  const agentsReading = useAgents();
  const accountAgent = valueOf(agentsReading)?.find(agent => agent.id === account?.agent);
  // Coding Plans are API keys on a preset address, so they are offered with the API providers.
  const providerIds = [...providerPresets.filter(item => item.group === 'api'), ...providerPresets.filter(item => item.group === 'coding-plan')]
    .map(item => item.id).concat(CUSTOM_PROVIDER);
  const labelOf = (id: string) => {
    const account = ACCOUNT_PRESETS.find(item => item.id === id);
    if (account) return account.label ? translate(account.label) : 'Antigravity';
    const preset = providerPresets.find(item => item.id === id);
    return preset ? vendorName(preset.name) : translate('customModels.custom');
  };
  const providerIcon = (id: string) => {
    const account = ACCOUNT_PRESETS.find(item => item.id === id);
    if (account) return <AppIcon id={account.agent} size={16} />;
    const item = providerPresets.find(entry => entry.id === id);
    if (!item) return <Sparkles aria-hidden className="size-4 shrink-0" />;
    const icon = modelProviderIcon({ id: item.id, name: item.name, iconKey: item.icon });
    return icon && <span className="gg-model-provider-icon" aria-hidden="true">{icon}</span>;
  };
  const providerLabel = (id: string) => <span className="gg-model-provider-option">{providerIcon(id)}<span>{labelOf(id)}</span></span>;
  return { title: translate(connection ? 'customModels.edit' : dialogTitles[group]), initialPreset, presetId, setPresetId, preset, account, accountAgent, agentsReading, providerIds, labelOf, providerLabel };
}

function useModelKey(machine: string | null, connection: CustomModelConnection | undefined, setFailure: (message: string) => void) {
  const [apiKey, setApiKey] = useState('');
  const keyInput = useRef<HTMLInputElement>(null);
  // Reveal a saved key only in its own device's window. Revealing it does not replace it.
  const [heldKey, setHeldKey] = useState('');
  const [keyShown, setKeyShown] = useState(false);
  const keyReadable = machine === null && !!window.electronAPI;
  const keyRevealable = !!apiKey || (modelKeyAvailable(connection) ? keyReadable : !connection?.pendingImport);
  const typedKey = apiKey !== heldKey ? apiKey : '';
  const toggleKey = async () => {
    if (!keyShown && !apiKey && connection && modelKeyAvailable(connection) && keyReadable) {
      try {
        const key = await electronApi().invoke(CUSTOM_MODEL_KEY_CHANNEL, connection.id) as string;
        setHeldKey(key); setApiKey(key);
      } catch (error) { setFailure(errorText(error)); return; }
    }
    setKeyShown(!keyShown);
  };
  return { keyInput, keyRevealable, keyShown, apiKey, setApiKey, typedKey, toggleKey, initialFocus: connection && !modelKeyAvailable(connection) ? keyInput : undefined };
}

function useModelLimits(connection: CustomModelConnection | undefined, editedModel: CustomModelEntry | undefined) {
  // A window read from Codex's config.toml (model_context_window) is this model's max context until the person changes it.
  const fromCodexConfig = Boolean(connection?.discovered?.source.startsWith('codex') && editedModel?.contextWindow && !editedModel.contextLengths?.length);
  const savedMaxContext = maxContextOf(editedModel) ?? (fromCodexConfig ? editedModel?.contextWindow : undefined);
  const [limits, setLimits] = useState({ contextWindow: editedModel?.contextWindow, maxOutput: editedModel?.maxOutput, maxContext: savedMaxContext });
  const [limitText, setLimitText] = useState({
    contextWindow: formatTokenLimit(editedModel?.contextWindow), maxOutput: formatTokenLimit(editedModel?.maxOutput), maxContext: formatTokenLimit(savedMaxContext),
  });
  const [adjusted, setAdjusted] = useState<number>();
  return { fromCodexConfig, limits, setLimits, limitText, setLimitText, adjusted, setAdjusted };
}

function importDescription(connection: CustomModelConnection | undefined, translate: SessionTranslate) {
  if (!connection || (!connection.pendingImport && connection.confirmedAt)) return null;
  const key = connection.pendingImport ? 'customModels.importDescription' : connection.discovered ? 'customModels.reviewDescription' : 'customModels.needsReview';
  return <p className="gg-model-hint gg-model-import-description">{translate(key, modelImportOrigin(connection))}</p>;
}

function importKeyHint(connection: CustomModelConnection | undefined, translate: SessionTranslate) {
  if (!connection?.pendingImport || modelKeyAvailable(connection)) return null;
  return <p className="gg-model-hint">{translate('customModels.sourceKeyMissing', modelImportOrigin(connection))}</p>;
}

function connectionAddress(connection: CustomModelConnection | undefined, endpoints: CustomModelMeta['endpoints']) {
  return connection && endpoints === connection.endpoints ? customModelApiUrl(connection) : endpoints[0]?.baseUrl ?? '';
}

function modelDialogLayout(group: CustomModelDialogProps['group'], connection: CustomModelConnection | undefined) {
  const addingPlan = group === 'coding-plan' && !connection;
  return { addingPlan, dialogClass: addingPlan ? 'gg-model-dialog gg-plan-dialog sm:max-w-[476px]' : 'gg-model-dialog sm:max-w-[640px]' };
}

export function CustomModelDialog({ machine, connection, modelId, group = providerPresets.find(preset => preset.id === connection?.preset)?.group ?? 'custom',
  initialRoute, manageCatalog = false, onClose, onSaved, importProgress }: CustomModelDialogProps) {
  const { translate, locale } = useSessionMessages();
  const catalog = manageCatalog || !connection;
  const { title, initialPreset, presetId, setPresetId, preset, account, accountAgent, agentsReading,
    providerIds, labelOf, providerLabel } = useProviders(group, connection, translate);
  const editedModel = modelId === undefined ? connection?.models[0] : connection?.models.find(({ id }) => id === modelId);
  const [endpoints, setEndpoints] = useState<CustomModelMeta['endpoints']>(connection?.endpoints ?? initialPreset?.endpoints ?? defaultEndpoints());
  const [editedAddress, setEditedAddress] = useState<string | null>(null);
  const [connectionName, setConnectionName] = useState(connection?.name ?? '');
  const rawAddress = editedAddress ?? connectionAddress(connection, endpoints);
  const [failure, setFailure] = useState('');
  const { keyInput, keyRevealable, keyShown, apiKey, setApiKey, typedKey, toggleKey, initialFocus } = useModelKey(machine, connection, setFailure);
  const [modelName, setModelName] = useState(editedModel?.id ?? '');
  const [routes, setRoutes] = useState<CustomModelRoute[]>(() => {
    const existing = connection?.routes ?? [];
    return initialRoute && existing.length < 100 ? [{ ...initialRoute, id: crypto.randomUUID() }, ...existing] : existing;
  });
  const [advanced, setAdvanced] = useState<Advanced>(() => advancedOf(editedModel, routes));
  const { fromCodexConfig, limits, setLimits, limitText, setLimitText, adjusted, setAdjusted } = useModelLimits(connection, editedModel);
  const [test, setTest] = useState<ConnectionTest>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const authorizationQueue = useRef(Promise.resolve());
  // Adding a plan: step one picks the account, step two (after Sign in) is its authorization.
  const [signingIn, setSigningIn] = useState(false);
  const { addingPlan, dialogClass } = modelDialogLayout(group, connection);
  const connectionSource = useModelConnectionSource({ endpoints, translate, preset, typedKey, connection, catalog, modelName, rawAddress, machine });
  const { normalized, addressProblem, address, keySource, source, list, listFrom, sourceKey, confirmationRequired, automaticModels, savedCatalog, savedWindows } = connectionSource;
  const { currentTest, recordTestReading } = useTestedModelList(sourceKey);
  const fetchedCatalog = firstModelList(currentTest?.models, automaticModels);
  const availableCatalog = firstModelList(fetchedCatalog, savedCatalog);
  const windows = statedWindows(savedWindows, list, currentTest?.reading);
  const keyProblem = connectionKeyProblem(list, connection, typedKey, preset, translate);
  const { reading, checked, probed, routeEndpoints, unconfirmed } = modelConnectionReading(connectionSource, connection, currentTest);
  // Show route addresses when any route needs its own upstream.
  const routeAddresses = routes.some(({ baseUrl, outgoing }) => baseUrl || (routeEndpoints.length > 0 && !routeEndpoints.some(({ protocol }) => protocol === outgoing)));
  const routeAddressPlaceholder = (outgoing: ModelProtocol) => {
    const baseUrl = routeEndpoints.find(({ protocol }) => protocol === outgoing)?.baseUrl;
    return baseUrl === normalized?.[0]?.baseUrl ? translate('customModels.sameApiAddress') : baseUrl;
  };
  const protocolLabel = (protocol: ModelProtocol) => translate(`customModels.${protocol}`);
  function protocolNames(listed: readonly ModelProtocol[]) {
    const names = [...new Set(listed)].sort((a, b) => CONVERSION_PREFERENCE.indexOf(a) - CONVERSION_PREFERENCE.indexOf(b)).map(protocolLabel);
    return new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' }).format(names);
  }
  function recognizedProtocols() {
    if (!address || !probed.length) return '';
    return translate('customModels.recognized', { protocols: protocolNames(probed.map(({ protocol }) => protocol)) });
  }
  const effortLabel = (level: CustomModelEffortLevel | null) => translate(level ? `customModels.effort.${level}` : 'customModels.effortAuto');
  const updateRoute = (id: string, patch: Partial<CustomModelRoute>) => setRoutes(current =>
    current.map(route => route.id === id ? { ...route, ...patch } : route));
  const addRoute = () => setRoutes(current => [{
    id: crypto.randomUUID(), incoming: 'any', outgoing: routeEndpoints[0]?.protocol ?? 'openai-chat-completions',
  }, ...current]);
  const model = modelName.trim();
  const [enabledModels, setEnabledModels] = useState(() => connection?.models.map(({ id }) => id) ?? []);
  const [modelEdits, setModelEdits] = useState<Map<string, CustomModelEntry>>(() => new Map());
  /** What the person has typed into a limit field, per applicable model (or all of them), until it is saved. */
  const [limitDrafts, setLimitDrafts] = useState<Record<string, Partial<Record<LimitKey, string>>>>({});
  const [scopeModel, setScopeModel] = useState<string | null>(null);
  const catalogEntries = new Map([...(connection?.disabledModels ?? []), ...(connection?.models ?? []), ...modelEdits.values()].map(entry => [entry.id, entry]));
  const checkedModel = catalog ? enabledModels[0] ?? connection?.models[0]?.id : model;

  // The levels models.dev knows for the named model are checked for the person, once per name, until they check their own.
  const [lookupId, setLookupId] = useState(model);
  useEffect(() => {
    const timer = setTimeout(() => setLookupId(model), 400);
    return () => clearTimeout(timer);
  }, [model]);
  const catalogRead = useReplica(customModelEffortCatalog, !account && lookupId ? [machine, [lookupId]] : null);
  const catalogResult = valueOf(catalogRead)?.find(({ id }) => id === lookupId)?.result;
  const effortsChosen = useRef(false);
  const prefilledFor = useRef<string | null>(editedModel?.id ?? null);
  useEffect(() => {
    if (!catalogResult || prefilledFor.current === lookupId) return;
    prefilledFor.current = lookupId;
    if (effortsChosen.current) return;
    const efforts = customModelCatalogLevels(catalogResult);
    setAdvanced(current => current.thinking ? { ...current, efforts, defaultEffort: proposedDefaultEffort(efforts) ?? null } : current);
  }, [catalogResult, lookupId, setAdvanced]);

  const fastSupported = !routeEndpoints.length || fastCarried(routeEndpoints);
  const persistentSupport = usePersistentSupport(machine);
  // Where it is not offered the box is not shown, and what the connection already holds is left as it is.
  const persistentKept = (saved: CustomModelMeta['endpoints']) => !persistentSupport.offered || persistentSupport.carried(saved);
  const persistentSupported = persistentSupport.offered ? persistentSupport.carried(routeEndpoints) : undefined;
  const check = (key: 'toolCall' | 'image' | 'thinkingOnly' | 'thinkingOptional' | 'fast', checked: boolean) =>
    setAdvanced(current => ({ ...current, [key]: checked }));
  const feature = (key: Parameters<typeof check>[0], name: string) =>
    checkbox(`custom-model-${name}`, translate(`customModels.${key}`), advanced[key], checked => check(key, checked));
  const checkThinking = (thinking: boolean) => setAdvanced(current => thinking ? { ...current, thinking, ...THINKING_ON, efforts: [], persistent: false } : { ...current, thinking });
  const checkCustomProtocol = (customProtocol: boolean) => {
    if (customProtocol && !routes.length) addRoute();
    setAdvanced(current => ({ ...current, customProtocol }));
  };
  const checkEffort = (level: CustomModelEffortLevel, checked: boolean) => {
    effortsChosen.current = true;
    setAdvanced(current => {
      const efforts = CUSTOM_MODEL_EFFORT_LEVELS.filter(item => item === level ? checked : current.efforts.includes(item));
      const repick = checked || current.defaultEffort === level || !efforts.length;
      return { ...current, efforts, defaultEffort: repick ? proposedDefaultEffort(efforts) ?? null : current.defaultEffort };
    });
  };
  const probeTimeout = translate('customModels.probeTimeout', { seconds: CUSTOM_MODEL_PROBE_DEADLINE_MS / 1000 });
  async function testConnection() {
    if (!normalized) { setTest({ kind: 'failed', message: addressProblem }); return; }
    if (!keySource) return;
    setTest({ kind: 'testing' });
    try {
      const client = await getAgentConfigRuntimeClient(machine);
      const named = checkedModel ? { modelId: checkedModel } : {};
      if (address) {
        const probe = await within(client.detectCustomModelProtocols({ ...keySource, baseUrl: normalizeModelBaseUrl(address), ...named }), CUSTOM_MODEL_PROBE_DEADLINE_MS + 5_000);
        if (probe === LATE) {
          recordTestReading({ kind: 'failed', message: probeTimeout });
          setTest({ kind: 'failed', message: probeTimeout });
          return;
        }
        if (!probe.success) throw new Error(errorText(probe.error));
        const reading = probeModelList(probe.data);
        recordTestReading(reading, probe.data);
        setTest(probeTestStatus(probe.data, reading, { model: checkedModel, preset, translate, probeTimeout }));
        return;
      }
      const result = await client.testCustomModel({ ...keySource, endpoints: normalized, ...named });
      if (!result.success) throw new Error(errorText(result.error));
      const listed = 'models' in result.data ? result.data.models : [];
      recordTestReading(result.data.kind === 'unlisted' ? result.data
        : listed.length ? { kind: 'listed', models: listed } : { kind: 'unlisted', reason: 'no-list' });
      setTest(result.data.kind === 'listed' || result.data.kind === 'connected' ? { kind: 'ok' } : {
        kind: 'failed',
        message: result.data.kind === 'model-refused' ? translate(modelRefusedMessages[result.data.reason], { model: checkedModel ?? '' }) : translate(!typedKey && result.data.reason === 'unauthorized' ? 'customModels.heldKeyRefused'
          : connectionProbeMessageKey(result.data.reason, Boolean(preset))),
      });
    } catch (error) {
      const message = errorText(error);
      recordTestReading({ kind: 'failed', message });
      setTest({ kind: 'failed', message: refusalText(message, translate) ?? message });
    }
  }
  const chooseProvider = (id: string) => {
    setEditedAddress(null);
    setPresetId(id); setRoutes([]); setTest({ kind: 'idle' });
    setAdvanced(advancedReset());
    effortsChosen.current = false;
    const next = providerPresets.find((item) => item.id === id);
    if (!ACCOUNT_PRESETS.some(account => account.id === id)) setEndpoints(next?.endpoints ?? defaultEndpoints());
  };
  function routesToSave(saved: CustomModelMeta['endpoints']) {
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

  function validateLimits(drafts: Partial<Record<LimitKey, string>>) {
    if (Object.values(drafts).some(text => parseTokenLimit(text) === null)) throw new Error(translate('customModels.limitInvalid'));
  }
  function validateMaxContext(max: number | undefined, input: number | undefined) {
    if (capMaxContext(max, input) !== max) throw new Error(translate('customModels.maxContextOverInput', { limit: formatTokenLimit(input) }));
  }
  function modelToSave(saved: CustomModelMeta['endpoints']) {
    const { customProtocol: _shown, efforts, defaultEffort, persistent, ...declared } = advanced;
    declared.fast = declared.fast && fastCarried(saved);
    validateLimits(limitText);
    const { maxContext } = limits;
    validateMaxContext(maxContext, limits.contextWindow);
    const context = maxContext ? contextTierChoice(maxContext) : undefined;
    const { persistent: _was, ...before }: Partial<CustomModelEntry> = editedModel ? stored(editedModel) : {};
    const entry = {
      ...before, ...declared, id: model,
      efforts: advanced.thinking ? efforts : undefined,
      defaultEffort: advanced.thinking ? defaultEffort ?? undefined : undefined,
      ...(advanced.thinking && persistent && persistentKept(saved) ? { persistent: true } : {}),
      contextWindow: limits.contextWindow ?? maxContext, maxOutput: limits.maxOutput,
      contextLengths: context?.contextLengths, defaultContextLength: context?.defaultContextLength,
    };
    const models = (connection?.models ?? []).flatMap(item => item.id === editedModel?.id ? [entry] : item.id === model ? [] : [stored(item)]);
    return editedModel ? models : [entry, ...models];
  }
  function catalogModelsToSave(saved: CustomModelMeta['endpoints']) {
    if (catalog) Object.values(limitDrafts).forEach(validateLimits);
    // A model whose settings were changed here is checked as one model's form checks them; the rest are kept as saved.
    const catalogStored = (id: string) => {
      const item = stored(catalogEntries.get(id) ?? { id });
      if (!modelEdits.has(id)) return item;
      const max = maxContextOf(item);
      validateMaxContext(max, item.contextWindow);
      return { ...item, contextWindow: item.contextWindow ?? max, fast: item.fast && fastCarried(saved), ...(item.persistent && !persistentKept(saved) ? { persistent: undefined } : {}) };
    };
    const catalogModels = enabledModels.map(catalogStored);
    const catalogDisabled = [...catalogEntries.keys()].filter(id => !enabledModels.includes(id)).map(catalogStored);
    if (catalog && !catalogModels.length && !catalogDisabled.length) throw new Error(translate('subscriptions.connections.modelsRequired'));
    return { catalogModels, catalogDisabled };
  }
  function buildCustomModelRequest({ endpoints: saved, unverified, unverifiedReason, catalogModels: detectedCatalog, catalogWindows = windows, unconfirmedProtocols = unconfirmed }: {
    endpoints: CustomModelMeta['endpoints']; unverified?: boolean; unverifiedReason?: CustomModelMeta['unverifiedReason'];
    catalogModels?: string[]; catalogWindows?: Record<string, number>; unconfirmedProtocols?: ModelProtocol[];
  }): Parameters<AgentConfigRuntimeRpcClient['saveCustomModel']>[0] {
    const savedRoutes = routesToSave(saved);
    const models = modelToSave(saved);
    const { catalogModels, catalogDisabled } = catalogModelsToSave(saved);
    const lastCatalog = detectedCatalog?.length ? detectedCatalog : fetchedCatalog;
    return {
      ...(connection ? { id: connection.id } : {}),
      name: connectionName.trim() || connection?.name || preset?.name || new URL(saved[0]!.baseUrl).host,
      preset: preset?.id ?? null, endpoints: saved,
      ...(catalog && (address || connection) ? { apiUrl: address ?? (connection && customModelApiUrl(connection)) } : {}),
      routes: savedRoutes,
      ...unconfirmedField(unconfirmedProtocols, connection),
      harnessProtocols: connection?.harnessProtocols,
      ...(unverified === undefined ? {} : { unverified }),
      ...(unverifiedReason ? { unverifiedReason } : {}),
      ...(typedKey ? { apiKey: typedKey } : {}),
      models: catalog ? catalogModels : models,
      ...(lastCatalog.length ? { catalogModels: lastCatalog } : {}),
      ...(Object.keys(catalogWindows).length ? { catalogWindows } : {}),
      ...(catalog ? { disabledModels: catalogDisabled } : {}),
    };
  }
  async function checkBeforeSave(client: AgentConfigRuntimeRpcClient, address: string, key: KeySource) {
    // An unreachable address still saves, with the reason recorded on the connection.
    const probe = await within(client.detectCustomModelProtocols({ ...key, baseUrl: normalizeModelBaseUrl(address), modelId: checkedModel }), SAVE_CHECK_MS).catch(() => null);
    const found = probe && probe !== LATE && probe.success ? probe.data : null;
    const catalogWindows = statedWindows(windows, found ? probeModelList(found) : undefined);
    return { ...checkedOnSave(found, address, checkedModel), catalogModels: found?.models, catalogWindows,
      unconfirmedProtocols: found ? unconfirmedProtocolsOf(found) : [] };
  }
  async function answerToSave<T>(work: Promise<T>, onLate?: () => void): Promise<T> {
    const answer = await within(work, SAVE_ANSWER_MS);
    if (answer !== LATE) return answer;
    onLate?.();
    throw new Error(translate('customModels.saveNoAnswer'));
  }
  async function save() {
    setFailure('');
    if (!normalized) { setFailure(addressProblem); return; }
    if (!catalog && !model) { setFailure(translate('subscriptions.connections.modelsRequired')); return; }
    setBusy(true);
    try {
      const client = await answerToSave(getAgentConfigRuntimeClient(machine));
      let endpointChoice: Parameters<typeof buildCustomModelRequest>[0] = { endpoints: normalized };
      if (address && confirmationRequired) {
        const testedProbe = currentTest?.probe;
        if (testedProbe?.endpoints.length && checked.length) {
          endpointChoice = { endpoints: checked, unverified: false };
        } else if (testedProbe || !connection || customModelApiUrl(connection) !== address) {
          endpointChoice = { ...checkedOnSave(testedProbe ?? null, address, checkedModel), unverified: true };
        } else {
          endpointChoice = { endpoints: connection.endpoints, unverified: connection.unverified, unverifiedReason: connection.unverifiedReason };
        }
      } else if (address && keySource) {
        if (checked.length) endpointChoice = { endpoints: checked, unverified: false };
        else {
          const checkedAddress = await checkBeforeSave(client, address, keySource);
          endpointChoice = { ...checkedAddress, unverified: Boolean(checkedAddress.unverifiedReason) };
        }
      }
      const saving = client.saveCustomModel(buildCustomModelRequest(endpointChoice));
      const result = await answerToSave(saving, () => {
        // A late save can still update the list.
        void saving.then(late => { if (late.success) void customModels.refresh(machine); }, () => undefined);
      });
      if (!result.success) throw new Error(saveRefusal(errorText(result.error), translate));
      // Saved: a list that is slow to reread does not hold the dialog open (it rereads on its own).
      await within(customModels.refresh(machine), SAVE_ANSWER_MS).catch(() => undefined);
      (onSaved ?? onClose)();
    } catch (error) {
      const message = errorText(error);
      setFailure(refusalText(message, translate) ?? message);
    }
    finally { setBusy(false); }
  }
  const protocolRow = (() => {
    const droppingRoutes = advanced.customProtocol ? 0 : connection?.routes?.length ?? 0;
    return <div className="gg-model-check-row">
      {checkbox('custom-model-custom-protocol', translate('customModels.customProtocol'), advanced.customProtocol, checkCustomProtocol)}
      {droppingRoutes > 0 && <p className="gg-model-hint" data-tone="warning" role="status" data-testid="custom-model-drop-routes">
        {translate('customModels.dropRoutes', { count: droppingRoutes })}</p>}
    </div>;
  })();
  const routesFieldset = renderRoutes();
  function settleLimit(input = limits.contextWindow) {
    const capped = capMaxContext(limits.maxContext, input);
    if (capped === limits.maxContext) return;
    setLimits(current => ({ ...current, maxContext: capped }));
    setLimitText(current => ({ ...current, maxContext: formatTokenLimit(capped) }));
    setAdjusted(capped);
  }
  function chooseLimit(key: LimitKey, text: string, value: number | undefined | null) {
    setLimitText(current => ({ ...current, [key]: text }));
    setLimits(current => ({ ...current, [key]: value ?? undefined }));
    if (key !== 'maxOutput') setAdjusted(undefined);
  }
  function protocolField(route: CustomModelRoute, index: number, field: 'incoming' | 'outgoing') {
    const anyProtocol = translate('customModels.anyProtocol');
    return <label className="gg-model-route-cell">{translate(`customModels.${field}`)}
      <Select value={route[field]} onValueChange={value => { if (value) updateRoute(route.id, { [field]: value }); }}>
        <SelectTrigger className="w-full" data-testid={`custom-model-route-${field}-${index}`}>
          <SelectValue>{route[field] === 'any' ? anyProtocol : protocolLabel(route[field])}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {field === 'incoming' && <SelectItem value="any">{anyProtocol}</SelectItem>}
          {modelProtocolSchema.options.map(protocol => <SelectItem key={protocol} value={protocol}>{protocolLabel(protocol)}</SelectItem>)}
        </SelectContent>
      </Select>
    </label>;
  }
  function renderRoutes() {
    if (!advanced.customProtocol) return null;
    const modelOptions = catalog ? enabledModels : [...(model ? [model] : []), ...(connection?.models ?? []).map(({ id }) => id).filter(id => id !== editedModel?.id)];
    return <fieldset className="gg-model-routes" data-testid="custom-model-routes">
      <legend className="gg-model-field-label">{translate('customModels.routing')}</legend>
      {routes.map((route, index) => (
        <div key={route.id} className={`grid items-end gap-2 ${routeAddresses
          ? 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.15fr)_auto]'
          : 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1fr)_auto]'}`}>
          {protocolField(route, index, 'incoming')}
          <span className="self-end pb-2 text-foreground-muted" aria-hidden="true">→</span>
          {protocolField(route, index, 'outgoing')}
          <label className="gg-model-route-cell">{translate('customModels.applicableModel')}
            <Select value={route.modelId ?? ''} onValueChange={(value) => updateRoute(route.id, { modelId: value || undefined })}>
              <SelectTrigger className="w-full" data-testid={`custom-model-route-model-${index}`}><SelectValue>{route.modelId ?? translate('customModels.allModels')}</SelectValue></SelectTrigger>
              <SelectContent><SelectItem value="">{translate('customModels.allModels')}</SelectItem>
                {[...new Set(catalog && route.modelId ? [...modelOptions, route.modelId] : modelOptions)]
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
    </fieldset>;
  }
  function renderProviderPicker() {
    const label = translate('customModels.provider');
    const docs = preset?.docsUrl;
    return <div className="gg-model-field">
      <span className="gg-model-field-label flex items-center justify-between">{label}{docs !== undefined && <Button type="button" size="sm" variant="link" className="gg-model-provider-link" onClick={() => openExternalLinkInBrowser(docs)}>{translate('customModels.docs')} ↗</Button>}</span>
      <Combobox value={presetId || null} disabled={busy} items={[{ label: null, items: providerIds }]}
        itemToStringLabel={labelOf} onValueChange={id => { if (id && id !== presetId) chooseProvider(id); }}>
        <ComboboxTrigger data-testid="custom-model-provider" aria-label={label}
          className="gg-model-select-trigger flex w-full items-center justify-between rounded-md border border-border-1 bg-transparent text-left text-sm hover:border-border-2">
          {providerLabel(presetId)}
          <ChevronDownIcon aria-hidden="true" className="pointer-events-none size-4 text-foreground-muted" />
        </ComboboxTrigger>
        <ComboboxContent className="min-w-(--anchor-width)">
          <ComboboxInput showTrigger={false} placeholder={translate('customModels.searchProviders')} />
          <ComboboxList>
            {(items: { label: string | null; items: string[] }) => <ComboboxGroup key={items.label ?? 'providers'} items={items.items} label={items.label}>
              <ComboboxCollection>{(id: string) => <ComboboxItem key={id} value={id}>{providerLabel(id)}</ComboboxItem>}</ComboboxCollection>
            </ComboboxGroup>}
          </ComboboxList>
          <ComboboxEmpty>{translate('customModels.noProviders')}</ComboboxEmpty>
        </ComboboxContent>
      </Combobox>
    </div>;
  }
  function renderModelAccount(agentId: (typeof ACCOUNT_PRESETS)[number]['agent']) {
    return accountAgent ? <SubscriptionConnections key={agentId} agent={accountAgent} machine={machine}
      modelAccount={{ onClose, queue: authorizationQueue, started: signingIn, onBack: () => setSigningIn(false) }} /> : agentsReading.state === 'error' && agentsReading.error ? <SettingsNote tone="danger" role="alert">{errorText(agentsReading.error)} <Button size="sm" variant="outline" onClick={retryOf(agentsReading)}>{translate('common.retry')}</Button></SettingsNote> : agentsReading.state === 'value' && agentsReading.value ? <SettingsNote tone="danger">{translate('customModels.accountUnavailable')}</SettingsNote> : <Unknown className="h-9 w-full" />;
  }
  function renderModelKey() {
    return <div className="gg-model-field">
      <label className="gg-model-field-label" htmlFor="custom-model-key">API Key</label>
      <div className="gg-model-key-row">
        <span className="relative flex min-w-0 flex-1 items-center"><Input id="custom-model-key" ref={keyInput} data-testid="custom-model-key" type={keyShown ? 'text' : 'password'} className={keyRevealable ? 'pr-9' : undefined} required={!modelKeyAvailable(connection)} autoComplete="off" spellCheck={false} value={apiKey} aria-invalid={test.kind === 'failed' ? true : undefined} placeholder={modelKeyAvailable(connection) ? `••••••••${connection?.discovered?.keyLast4 ?? ''}` : translate('customModels.keyPlaceholder')} onChange={(event) => { setApiKey(event.target.value); setTest({ kind: 'idle' }); }} />
          {keyRevealable && <IconButton size="sm" className="absolute right-1 top-1/2 -translate-y-1/2" aria-label={translate(keyShown ? 'customModels.hideKey' : 'customModels.showKey')} aria-pressed={keyShown} onClick={() => { void toggleKey(); }}>{keyShown ? <Eye aria-hidden className="size-4" /> : <EyeOff aria-hidden className="size-4" />}</IconButton>}</span>
        <Button type="button" variant="outline" data-testid="custom-model-test" disabled={!source || test.kind === 'testing' || busy} onClick={() => { void testConnection(); }}>
          {translate(test.kind === 'testing' ? 'customModels.testing' : 'customModels.test')}
        </Button>
      </div>
      {test.kind === 'ok' && <p className="gg-model-test-ok" role="status" data-testid="custom-model-test-result"><Check aria-hidden className="size-3" />{translate('customModels.testOk')}</p>}
      {test.kind === 'failed' && <p className="subscription-error" role="alert" data-testid="custom-model-test-result">{test.message}</p>}
      {test.kind === 'idle' && keyProblem && <p className="subscription-error" role="alert" data-testid="custom-model-key-problem">{keyProblem}</p>}
    </div>;
  }
  function renderModelSelection() {
    return catalog ? <CustomModelCatalog list={reading} available={availableCatalog} enabled={enabledModels} entries={catalogEntries} onChange={setEnabledModels}
      allowManual={confirmationRequired || reading.kind === 'failed' || reading.kind === 'unlisted'} /> : <label className="gg-model-field gg-model-field-spaced"><span className="gg-model-field-label">{translate('customModels.modelName')}</span>
      <ModelNameField list={reading} from={listFrom} value={modelName} placeholder={translate('customModels.modelNamePlaceholder')} onChange={(name) => { setModelName(name); setTest({ kind: 'idle' }); }} />
    </label>;
  }
  function renderCatalogFields() {
    if (!enabledModels.length) return null;
    // The models these settings apply to: one model, or every model on. Which models are on is the picker's alone.
    const scope = scopeModel && enabledModels.includes(scopeModel) ? [scopeModel] : enabledModels;
    const scopeKey = scope.join('\n');
    const allModels = translate('customModels.allModels');
    const label = (id: string) => catalogEntries.get(id)?.label || id;
    return <div className="gg-model-advanced-fields">
      {enabledModels.length > 1 && <div className="gg-model-field gg-model-scope">
        <span className="gg-model-field-label" id="custom-model-scope-label">{translate('customModels.applicableModel')}</span>
        <Select value={scope.length === 1 ? scope[0]! : ''} onValueChange={value => setScopeModel(value || null)}>
          <SelectTrigger className="w-full" data-testid="custom-model-scope" aria-labelledby="custom-model-scope-label"><SelectValue>{scope.length === 1 ? label(scope[0]!) : allModels}</SelectValue></SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start"><SelectItem value="">{allModels}</SelectItem>
            {enabledModels.map(id => <SelectItem key={id} value={id}>{label(id)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>}
      <CatalogModelFields key={scopeKey} entries={scope.map(id => catalogEntries.get(id))} windows={scope.map(id => windows[id])} fastSupported={fastSupported} persistentSupported={persistentSupported}
        limitDrafts={limitDrafts[scopeKey] ?? {}} onLimitDraft={(key, text) => setLimitDrafts(({ [scopeKey]: { [key]: _replaced, ...rest } = {}, ...others }) =>
          ({ ...others, [scopeKey]: text === undefined ? rest : { ...rest, [key]: text } }))}
        onChange={patch => setModelEdits(current => {
          // Only the field changed here is written, and only to the models it applies to; what each had otherwise stays its own.
          const next = new Map(current);
          for (const id of scope) {
            const entry = current.get(id) ?? catalogEntries.get(id);
            next.set(id, { ...entry, ...(typeof patch === 'function' ? patch(entry) : patch), id });
          }
          return next;
        })} />
    </div>;
  }
  function renderSingleModelFields() {
    return <div className="gg-model-advanced-fields">
      <div className="gg-model-checks">
        {feature('toolCall', 'tool-call')}
        {feature('image', 'image')}
        {checkbox('custom-model-thinking', translate('customModels.thinking'), advanced.thinking, checkThinking)}
        {advanced.thinking && feature('thinkingOnly', 'thinking-only')}
        {advanced.thinking && feature('thinkingOptional', 'thinking-optional')}
        <label className="gg-model-check" data-testid="custom-model-fast" data-disabled={fastSupported ? undefined : ''}>
        <Checkbox checked={advanced.fast && fastSupported} disabled={!fastSupported} onCheckedChange={checked => check('fast', checked)} />{translate('customModels.fast')}</label>
      </div>
      {advanced.thinking && <div className="gg-model-thinking" data-testid="custom-model-thinking-levels">
      {!advanced.efforts.length && !advanced.persistent && <p className="gg-model-hint" data-testid="custom-model-effort-hint">{translate('customModels.effortHint')}</p>}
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
          {persistentSupported !== undefined && <span><label className="gg-model-check" data-testid="custom-model-effort-persistent" data-disabled={persistentSupported ? undefined : ''}>
            <Checkbox checked={advanced.persistent && persistentSupported} disabled={!persistentSupported} onCheckedChange={persistent => setAdvanced(current => ({ ...current, persistent }))} />
            {translate('customModels.effort.persistent')}</label></span>}
        </div>
      </div>
    </div>}
      <ModelTokenLimits input={limits.contextWindow} field={key => ({ value: limits[key], text: limitText[key], listed: key === 'contextWindow' ? windows[model] : undefined })}
        choose={chooseLimit} settle={settleLimit} adjusted={adjusted ? formatTokenLimit(adjusted) : undefined}
        hint={fromCodexConfig && limits.maxContext === editedModel?.contextWindow ? translate('customModels.contextFromCodex') : undefined} />
    </div>;
  }
  function shouldDisableSave() {
    if (busy || !presetId) return true;
    if (connection?.pendingImport) return !enabledModels.length || !keySource || !normalized;
    if (!catalog || !connection?.confirmedAt || typedKey) return false;
    const catalogChanged = modelEdits.size > 0 || enabledModels.length !== connection.models.length ||
      connection.models.some(({ id }) => !enabledModels.includes(id));
    return !catalogChanged && connectionName === connection.name && endpoints === connection.endpoints &&
      routes === (connection.routes ?? routes) && advanced.customProtocol === Boolean(connection.routes?.length);
  }

  function dialogTitle() {
    if (connection?.pendingImport) return translate('customModels.importTitle');
    return signingIn && account ? translate('agentsPage.signInToProvider', { provider: labelOf(presetId) }) : title;
  }
  // Signing in, step one: a row per account; picking one is the sign-in (step two is the sign-in's own).
  function renderAccountChoices() {
    return <div className="gg-plan-choices">
      {ACCOUNT_PRESETS.map(choice => <Button key={choice.id} type="button" variant="outline" className="gg-plan-choice" data-testid={`subscription-plan-${choice.agent}`}
        onClick={() => { chooseProvider(choice.id); setSigningIn(true); }}>
        <AccountMark agent={choice.agent} />
        <span className="gg-plan-choice-product">{signInAccount(choice.agent).product}</span>
        <span className="gg-plan-choice-maker">{signInAccount(choice.agent).maker}<ChevronRightIcon aria-hidden="true" className="size-4" /></span>
      </Button>)}
    </div>;
  }
  // Step two names the account being signed in to where the rows were.
  function renderPlanOrPicker() {
    if (!addingPlan) return renderProviderPicker();
    return signingIn && account ? <div className="gg-plan-account" data-testid="subscription-plan-account">{providerLabel(presetId)}</div> : renderAccountChoices();
  }
  function renderDialogBody() {
    if (addingPlan && !signingIn) return null;
    if (account) return renderModelAccount(account.agent);
    return presetId ? renderForm() : null;
  }
  function renderDialogFooter() {
    if (addingPlan) return !signingIn && <div className="gg-model-dialog-footer">
      <Button type="button" variant="outline" onClick={onClose}>{translate('common.cancel')}</Button>
    </div>;
    return !account && <div className="gg-model-dialog-footer">
      {/* Beside the button that was pressed: a long form (thinking levels, context lengths) puts its bottom out of view. */}
      {failure && <p className="subscription-error gg-model-dialog-failure" role="alert" data-testid="custom-model-save-failure">{failure}</p>}
      {importProgress && <span className="gg-model-hint mr-auto">{translate('customModels.importProgress', { current: importProgress.index + 1, total: importProgress.total })}</span>}
      <Button type="button" variant="outline" disabled={busy} onClick={importProgress?.onSkip ?? onClose}>{translate(importProgress ? 'customModels.skip' : 'common.cancel')}</Button>
      <Button type="submit" form="custom-model-form" data-testid="custom-model-save" disabled={shouldDisableSave()}>{translate(busy ? 'subscriptions.connections.saving' : importProgress && importProgress.index + 1 < importProgress.total ? 'customModels.saveAndContinue' : 'common.save')}</Button>
    </div>;
  }

  function renderForm() {
    const recognized = recognizedProtocols();
    return <form id="custom-model-form" className="gg-model-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {!preset && connection && <label className="gg-model-field"><span className="gg-model-field-label">{translate('customModels.connectionName')}</span><Input data-testid="custom-model-connection-name" value={connectionName} onChange={event => setConnectionName(event.target.value)} /></label>}
      {!preset && <label className="gg-model-field"><span className="gg-model-field-label">{translate('customModels.address')}</span><Input data-testid="custom-model-address-0" type="url" required spellCheck={false} placeholder={translate('customModels.addressPlaceholder')} value={editedAddress ?? displayModelAddress(rawAddress)} onChange={event => {
        const baseUrl = event.target.value;
        setEditedAddress(baseUrl);
        setTest({ kind: 'idle' });
        setEndpoints(current => current.map((endpoint, i) => i === 0 ? { ...endpoint, baseUrl } : endpoint));
      }} />{recognized && <span className="gg-model-hint" data-testid="custom-model-recognized">{recognized}</span>}{recognized && unconfirmed.length > 0 && <span className="gg-model-hint" data-tone="warning" role="status" data-testid="custom-model-unconfirmed">{translate('customModels.unconfirmed', { protocols: protocolNames(unconfirmed) })}</span>}</label>}
      {renderModelKey()}
      {importKeyHint(connection, translate)}
      {renderModelSelection()}
      {(connection || enabledModels.length > 0) && <div className="gg-model-advanced" data-testid="custom-model-advanced">
        <span className="gg-model-field-label">{translate('customModels.advancedConfig')}</span>
        {/* The connection's own settings first; below them, the settings of the models they apply to. */}
        <div className="gg-model-checks">{protocolRow}</div>
        {routesFieldset}
        {catalog ? renderCatalogFields() : renderSingleModelFields()}
      </div>}
    </form>;
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className={dialogClass} data-testid="custom-model-dialog"
      initialFocus={initialFocus}>
      <DialogHeader><DialogTitle>{dialogTitle()}</DialogTitle></DialogHeader>
      <DialogContentArea className="gg-model-dialog-body">
        {importDescription(connection, translate)}
        {renderPlanOrPicker()}
        {renderDialogBody()}
      </DialogContentArea>
      {renderDialogFooter()}
    </DialogContent>
  </Dialog>;
}
