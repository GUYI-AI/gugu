import { z } from 'zod';
import type { HarnessWireProtocol } from '../agents/plugins/capabilities/platform';
import type { SessionBundleDescriptor } from '../agents/plugins/capabilities/session-bundle-descriptor';

export const modelProtocolSchema = z.enum([
  'anthropic-messages', 'openai-responses', 'openai-chat-completions', 'gemini-generate-content',
]);
export type ModelProtocol = z.infer<typeof modelProtocolSchema>;

/** The same protocol facts feed the picker and the connection the harness actually launches. */
export function customModelHarnessCapabilities(id: string, descriptor: Pick<SessionBundleDescriptor, 'platform' | 'customModel'>) {
  const platform = descriptor.platform;
  const modelProtocols: ModelProtocol[] = id === 'antigravity' ? ['gemini-generate-content'] : platform.kind === 'supported'
    ? [...new Set([platform.wireProtocol, ...(platform.protocols ?? [])])] : [];
  return { modelProtocols, customModel: descriptor.customModel && {
    ...(descriptor.customModel.modelOptional ? { modelOptional: true as const } : {}),
    ...(descriptor.customModel.convertFrom ? { convertFrom: descriptor.customModel.convertFrom } : {}),
  } };
}

/** Keep the provider's root, including any version prefix the provider requires. */
export function normalizeModelBaseUrl(value: string): string {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTP(S) endpoint without credentials, query or fragment');
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/(?:\/chat\/completions|\/responses|\/v1\/messages)$/, '');
  return url.toString().replace(/\/+$/, '');
}

/** The entered URL is the identity; detected protocol routes may use other paths. */
export function customModelApiUrl(connection: Pick<CustomModelMeta, 'apiUrl' | 'endpoints'>): string {
  return normalizeModelBaseUrl(connection.apiUrl ?? connection.endpoints[0]!.baseUrl);
}

/** Infer the first probe from a protocol-specific path or vendor host. A shared path such as `/v1` is ambiguous. */
export function detectModelProtocol(value: string): ModelProtocol | undefined {
  let url: URL;
  try { url = new URL(value.trim()); } catch { return undefined; }
  const path = url.pathname.replace(/\/+$/, '').toLowerCase();
  if (/\/(?:v1\/)?messages$/.test(path) || /(?:^|\/)anthropic(?:\/v1)?$/.test(path)) return 'anthropic-messages';
  if (url.hostname === 'api.anthropic.com' && /^(?:\/v1)?$/.test(path)) return 'anthropic-messages';
  if (/\/responses$/.test(path)) return 'openai-responses';
  if (/\/chat\/completions$/.test(path) || /\/openai$/.test(path)) return 'openai-chat-completions';
  if (url.hostname === 'generativelanguage.googleapis.com' && /^\/v1(?:beta)?(?:\/models)?$/.test(path)) return 'gemini-generate-content';
  return undefined;
}

export const modelEndpointSchema = z.object({
  protocol: modelProtocolSchema,
  baseUrl: z.string().url().transform((value, ctx) => {
    try { return normalizeModelBaseUrl(value); }
    catch (error) { ctx.addIssue({ code: 'custom', message: String(error) }); return z.NEVER; }
  }),
});

/** The thinking levels a person can declare for a custom model, lowest first. */
export const CUSTOM_MODEL_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** The effort id an engine sends for `persistent`; only one that declares it (`declaredOnlyOptions`) can. */
const PERSISTENT = 'persistent';
export const customModelEffortLevelSchema = z.enum(CUSTOM_MODEL_EFFORT_LEVELS);
export type CustomModelEffortLevel = z.infer<typeof customModelEffortLevelSchema>;

export const customModelEntrySchema = z.object({
  id: z.string().trim().min(1).max(200),
  label: z.string().trim().max(200).optional(),
  image: z.boolean().optional(),
  /** Thinking mode. Off: the model is offered no thinking levels. */
  thinking: z.boolean().optional(),
  /**
   * What the person declared about tool calling and whether thinking can be switched off. Stored and shown again;
   * no harness reads them yet.
   */
  toolCall: z.boolean().optional(),
  thinkingOnly: z.boolean().optional(),
  thinkingOptional: z.boolean().optional(),
  /** The provider takes `service_tier: "priority"`; only an OpenAI Chat or Responses address can. */
  fast: z.boolean().optional(),
  /**
   * The levels the person checked. Present (even empty) wins over the models.dev catalog.
   * models.dev is read only for custom models (a person's own connections). Gugu platform models never take
   * values from it: their window, reasoning levels and image input are the model spec that model-access issues
   * (`switchable_models`), set by people in the console, where models.dev is only shown as a reference.
   */
  efforts: z.array(customModelEffortLevelSchema).max(CUSTOM_MODEL_EFFORT_LEVELS.length).optional(),
  /** The level a new session starts on; absent = the request carries none. */
  defaultEffort: customModelEffortLevelSchema.optional(),
  /**
   * The person checked Persistent: a way of working, not a depth, so it is offered beside `efforts` and is never the
   * default. Its own key because 0.3.31 cannot save a connection whose `efforts` holds a value it does not know.
   */
  persistent: z.boolean().optional(),
  contextWindow: z.number().int().positive().optional(),
  contextLengths: z.array(z.number().int().positive()).max(20).optional(),
  defaultContextLength: z.number().int().positive().optional(),
  maxOutput: z.number().int().positive().optional(),
});

const modelsDevChoiceSchema = z.object({ catalogId: z.string(), name: z.string() });
export const customModelEffortResultSchema = z.discriminatedUnion('kind', [
  modelsDevChoiceSchema.extend({ kind: z.literal('found'), efforts: z.array(z.string()) }),
  z.object({ kind: z.literal('ambiguous'), candidates: z.array(modelsDevChoiceSchema) }),
  z.object({ kind: z.literal('not-found') }),
  z.object({ kind: z.literal('unavailable') }),
]);
export type CustomModelEffortResult = z.infer<typeof customModelEffortResultSchema>;
const customModelViewSchema = customModelEntrySchema.extend({ effortCatalog: customModelEffortResultSchema.optional() });

export const customModelRouteSchema = z.object({
  id: z.string().uuid(),
  incoming: z.union([z.literal('any'), modelProtocolSchema]),
  outgoing: modelProtocolSchema,
  modelId: z.string().trim().min(1).max(200).optional(),
  baseUrl: modelEndpointSchema.shape.baseUrl.optional(),
});
export type CustomModelRoute = z.infer<typeof customModelRouteSchema>;

const modelEntriesSchema = z.array(customModelEntrySchema).max(200)
  .refine(entries => new Set(entries.map(({ id }) => id)).size === entries.length, 'Model IDs must be unique');

export const customModelMetaSchema = z.object({
  apiUrl: modelEndpointSchema.shape.baseUrl.optional(),
  preset: z.string().nullable(),
  endpoints: z.array(modelEndpointSchema).min(1).max(4)
    .refine((entries) => new Set(entries.map(({ protocol }) => protocol)).size === entries.length, 'Use one address per protocol'),
  models: modelEntriesSchema,
  // Keep per-model settings when a model is switched off. Runtime pickers read only `models`.
  disabledModels: modelEntriesSchema.optional(),
  /** Last nonempty provider list, for editing the connection. It does not enable any models. */
  catalogModels: z.array(z.string()).min(1).optional(),
  /** The input window that list gives each model it states one for: what a model with no input limit set runs with. */
  catalogWindows: z.record(z.string(), z.number().int().positive()).optional(),
  routes: z.array(customModelRouteSchema).max(100)
    .refine((routes) => new Set(routes.map(({ id }) => id)).size === routes.length, 'Route IDs must be unique').optional(),
  /** The protocol the person picked for a harness (harness id → protocol); a harness not named here takes `matchCustomModel`'s order. */
  harnessProtocols: z.record(z.string(), modelProtocolSchema).optional(),
  /**
   * The address refused the key (401/403) when this was saved; the save went ahead with the key as typed and the protocol
   * inferred from the refusal. The first real request tells whether the key works; a later save that the address answers clears it.
   */
  unverified: z.boolean().optional(),
  /** What the check that left it unverified found, kept for diagnosis and not shown (owner 2026-11-27); absent on older records. */
  unverifiedReason: z.object({
    reason: z.enum(['model-not-found', 'answered', 'unchecked', 'unauthorized', 'unreachable', 'dns', 'timeout', 'certificate', 'connection-refused', 'redirect', 'proxy', 'unavailable']),
    /** The model the check asked about. */
    modelId: z.string().max(200).optional(),
  }).optional(),
  /**
   * Protocols the check behind this save got no verdict on (timed out, could not reach, or temporarily unavailable), and
   * that are therefore not in `endpoints`. Not the same as refused: the address may well speak them.
   */
  unconfirmedProtocols: z.array(modelProtocolSchema).max(4).optional(),
  /** First explicit save by the person. Absent on older, still-usable saved connections. */
  confirmedAt: z.number().int().positive().optional(),
  removed: z.boolean().optional(),
});
export type CustomModelMeta = z.infer<typeof customModelMetaSchema>;
export type CustomModelEntry = z.infer<typeof customModelViewSchema>;

/**
 * Whether a custom model takes image input. Only the person can say a model doesn't: no model list or Codex config
 * carries the fact, so an undeclared model is not refused here and the provider answers for itself.
 */
export function customModelAcceptsImages(entry: Pick<CustomModelEntry, 'image'> | undefined): boolean {
  return entry?.image !== false;
}

/**
 * Whether a custom model the person has not switched either way gets thinking levels. The one place the default lives.
 * On: a relay rarely says, and its first level, "Default", sends no level at all, so a model without one is not refused.
 */
export const CUSTOM_MODEL_THINKING_DEFAULT = true;

export function customModelThinks(entry: Pick<CustomModelEntry, 'thinking'> | undefined): boolean {
  return entry?.thinking ?? CUSTOM_MODEL_THINKING_DEFAULT;
}

type HarnessEffort = { kind: string; effortOptions?: Record<string, unknown>; declaredOnlyOptions?: Record<string, unknown> };

/** The capability a custom model's levels are read in: the engine's list, plus its declared-only levels this model has. */
export function customModelEffortCapability<T extends HarnessEffort | undefined>(
  harnessEffort: T,
  declared: readonly string[] | null | undefined,
): T {
  const added = Object.entries(harnessEffort?.declaredOnlyOptions ?? {}).filter(([id]) => declared?.includes(id));
  return added.length ? { ...harnessEffort, effortOptions: { ...harnessEffort?.effortOptions, ...Object.fromEntries(added) } } as T : harnessEffort;
}

/** The levels declared for a model: the ones the person checked, else the matched catalog entry's. */
export function customModelListedEfforts(entry: Pick<CustomModelEntry, 'effortCatalog' | 'efforts'> | undefined): readonly string[] {
  const catalog = entry?.effortCatalog;
  return entry?.efforts ?? (catalog?.kind === 'found' ? catalog.efforts : []);
}

/**
 * The levels a session on this model can choose: the ones the person checked, else the matched catalog entry's, kept
 * to those the harness can send. None while thinking is off.
 */
export function customModelEfforts(
  entry: Pick<CustomModelEntry, 'effortCatalog' | 'efforts' | 'persistent' | 'thinking'> | undefined,
  harnessEffort: HarnessEffort | undefined,
): string[] | null {
  const listed = customModelListedEfforts(entry);
  const declared: string[] = [...listed.filter((id) => id !== PERSISTENT), ...(entry?.persistent ? [PERSISTENT] : [])];
  const capability = customModelEffortCapability(harnessEffort, declared);
  const options = capability?.kind === 'selectable' ? capability.effortOptions : undefined;
  if ((!options && harnessEffort?.kind !== 'model-catalog') || !customModelThinks(entry)) return null;
  const levels = declared.filter((id) => id.toLowerCase() !== 'default' && (options ? Object.hasOwn(options, id) : id !== PERSISTENT));
  return levels.length ? levels : null;
}

/** The level a new session on this model starts on, when the person chose one this harness offers. */
export function customModelDefaultEffort(
  entry: Pick<CustomModelEntry, 'defaultEffort'> | undefined,
  levels: readonly string[] | null,
): string | undefined {
  return entry?.defaultEffort && levels?.includes(entry.defaultEffort) ? entry.defaultEffort : undefined;
}

/** Thinking switched off, as the engines name it. */
const OFF = ['none', 'off'];
/** The levels that think, lowest first; off is deliberately not one. */
const THINKING_LADDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

/**
 * The level a session on this model runs at when `recorded` is asked for: what a start sends and what a stopped chat
 * shows. A recorded level the model cannot be given (unchecked since, or Persistent on a CLI that does not name it)
 * becomes the chosen default, else High, else the highest below High, else the lowest above it; a recorded off becomes
 * the lowest level. Thinking is never
 * switched off, and Persistent never chosen, for the person. Null: the model offers no levels.
 */
export function customModelSentEffort(
  entry: Parameters<typeof customModelEfforts>[0] & Parameters<typeof customModelDefaultEffort>[0],
  harnessEffort: HarnessEffort | undefined,
  recorded: string,
): string | null {
  const levels = customModelEfforts(entry, harnessEffort);
  if (!levels) return null;
  // `default` is the engine's own level, not one of the model's (what OpenCode's and Kilo's reset records).
  if (recorded === 'default' || levels.includes(recorded)) return recorded;
  const high = THINKING_LADDER.indexOf('high') + 1;
  return (OFF.includes(recorded) ? THINKING_LADDER.find((level) => levels.includes(level)) : undefined)
    ?? customModelDefaultEffort(entry, levels)
    ?? THINKING_LADDER.slice(0, high).reverse().find((level) => levels.includes(level))
    ?? THINKING_LADDER.slice(high).find((level) => levels.includes(level))
    ?? levels.find((level) => level !== PERSISTENT)
    ?? null;
}

/** The protocols whose requests can carry `service_tier`. */
export const FAST_PROTOCOLS: readonly ModelProtocol[] = ['openai-chat-completions', 'openai-responses'];

/** A custom model's Fast uses twice the tokens (owner 2026-11-25), the same as Codex. */
export const CUSTOM_FAST_TOKEN_MULTIPLIER = 2;

/** The catalog's levels the dialog can check. */
export function customModelCatalogLevels(result: CustomModelEffortResult | undefined): CustomModelEffortLevel[] {
  if (result?.kind !== 'found') return [];
  return CUSTOM_MODEL_EFFORT_LEVELS.filter((level) => result.efforts.includes(level));
}

/** The default a set of checked levels proposes: High when checked, else the highest one; none = automatic. */
export function proposedDefaultEffort(levels: readonly CustomModelEffortLevel[]): CustomModelEffortLevel | undefined {
  if (levels.includes('high')) return 'high';
  return [...CUSTOM_MODEL_EFFORT_LEVELS].reverse().find((level) => levels.includes(level));
}

const NON_CHAT_MODEL = /embed|rerank|moderation|whisper|tts|speech|transcri|audio|realtime|dall-e|image|seedream|seedance|video|sora|veo|kling|hailuo/i;
const CHAT_ENDPOINT_TYPES = new Set(['openai', 'openai-response', 'anthropic', 'gemini']);

/**
 * Whether a relay's model is one a harness can chat with. Metadata the entry carries wins (Gemini's
 * `supportedGenerationMethods`, a relay's `supported_endpoint_types`); otherwise the id names a known non-chat family.
 */
export function chatModel(entry: { id: string; supportedGenerationMethods?: unknown; supported_endpoint_types?: unknown }): boolean {
  const methods = entry.supportedGenerationMethods;
  if (Array.isArray(methods) && !methods.includes('generateContent')) return false;
  const types = entry.supported_endpoint_types;
  if (Array.isArray(types) && types.length > 0 && !types.some((type) => CHAT_ENDPOINT_TYPES.has(type))) return false;
  return !NON_CHAT_MODEL.test(entry.id);
}

export type PiCustomModelProvider = {
  connectionId: string;
  routeId?: string;
  name: string;
  baseUrl: string;
  protocol: 'openai-responses' | 'openai-chat-completions';
  models: readonly CustomModelEntry[];
};

/**
 * How long checking which protocols an address takes may run in all, every request included (gugu-dev#1617). The requests run
 * side by side and each may use all of it: a relay's first request to a model it has to wake measured over 10 s, the next
 * ones 3–8 s. What has not answered by then reads as timed out.
 */
export const CUSTOM_MODEL_PROBE_DEADLINE_MS = 25_000;

/** A session owns this choice; changing another session or a default cannot replace it. */
export const sessionModelSelectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('native'), modelId: z.string().optional() }),
  z.object({ kind: z.literal('platform'), modelId: z.string().min(1) }),
  z.object({ kind: z.literal('custom'), connectionId: z.string().uuid(), modelId: z.string().min(1).optional() }),
]);
export type SessionModelSelection = z.infer<typeof sessionModelSelectionSchema>;
export type CustomModelRef = Extract<SessionModelSelection, { kind: 'custom' }>;

/** Where a connection was found on this machine. Never carries the key or its fingerprint. */
export const discoverySourceSchema = z.enum(['codex-auth', 'codex-provider', 'shell-env', 'claude-settings']);
export type DiscoverySource = z.infer<typeof discoverySourceSchema>;

export const customModelConnectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  credentialRef: z.string(),
  keySaved: z.boolean(),
  /** A key is stored but this device cannot read it now (the system keychain refused it); `keySaved` is false (#4043). */
  keyUnreadable: z.literal(true).optional(),
  /** A read-only local candidate, never a saved connection or a runnable menu choice. */
  pendingImport: z.literal(true).optional(),
  managedNativeHarnesses: z.array(z.enum(['codex', 'claude'])).optional(),
  keyLast4: z.string().max(4).optional(),
  ...customModelMetaSchema.shape,
  models: z.array(customModelViewSchema),
  /**
   * Present when this machine already had the connection configured; `keyLast4` is all the wire carries of the key.
   * Only this computer's own window reads the whole key, through `CUSTOM_MODEL_KEY_CHANNEL`.
   */
  discovered: z.object({ source: discoverySourceSchema, keyLast4: z.string().max(4), keyAvailable: z.boolean().optional() }).optional(),
});
export type CustomModelConnection = z.infer<typeof customModelConnectionSchema>;

/** Codex advertises its built-in directory even without access. Its saved API and account options have their own IDs. */
export function nativeModelMenuOptions<T>(harnessId: string | null | undefined, connections: readonly Pick<CustomModelConnection, 'managedNativeHarnesses' | 'pendingImport'>[], options: T): T | null {
  if (harnessId === 'codex') return null;
  return connections.some(connection => !connection.pendingImport && connection.managedNativeHarnesses?.some(id => id === harnessId)) ? null : options;
}

/** Give accounts and API configurations distinct labels when their saved labels match. */
export function numberSharedLabels<T>(items: readonly T[], labelOf: (item: T) => string): Map<T, string> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(labelOf(item), (counts.get(labelOf(item)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(items.map((item) => {
    const label = labelOf(item);
    if (counts.get(label)! < 2) return [item, label];
    const index = (seen.get(label) ?? 0) + 1;
    seen.set(label, index);
    return [item, `${label} ${index}`];
  }));
}

/** Electron IPC from this computer's own window: the key a connection reads with, to show it. Never on the device wire. */
export const CUSTOM_MODEL_KEY_CHANNEL = 'custom-models:key';

/** Option IDs retain both identities even when two providers use the same model ID. */
export function customModelOptionId(ref: Pick<CustomModelRef, 'connectionId' | 'modelId'>): string {
  return `custom:${ref.connectionId}:${ref.modelId ?? ''}`;
}

export function customModelRefFromOption(value: string | undefined | null): CustomModelRef | null {
  const parts = value?.match(/^custom:([\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}):([\s\S]*)$/);
  return parts ? { kind: 'custom', connectionId: parts[1]!, ...(parts[2] ? { modelId: parts[2] } : {}) } : null;
}

export function runtimeModelId(value: string | undefined | null): string | undefined {
  const custom = customModelRefFromOption(value);
  return custom ? custom.modelId : value ?? undefined;
}

export type CustomModelUnavailableReason = 'protocol' | 'missing-key' | 'unsupported' | 'no-model';

/**
 * Which protocol a harness is converted to when the address does not take its own: Responses first, then OpenAI Chat
 * (owner 2026-11-27 03:17, routing is automatic). The settings dialog lists what an address takes in this order too.
 */
export const CONVERSION_PREFERENCE: readonly ModelProtocol[] = ['openai-responses', 'openai-chat-completions', 'anthropic-messages', 'gemini-generate-content'];

/** Explicit routes constrain selection. Otherwise prefer the harness setting, then native, supported and convertible. */
export function matchCustomModel(input: {
  harness?: string;
  nativeProtocol?: HarnessWireProtocol;
  protocols?: readonly HarnessWireProtocol[];
  convertFrom?: readonly HarnessWireProtocol[];
  allowDefaultModel?: boolean;
  hasModel?: boolean;
  modelId?: string;
  connection: Pick<CustomModelConnection, 'endpoints' | 'keySaved' | 'harnessProtocols' | 'routes'>;
}): { endpoint: CustomModelMeta['endpoints'][number]; routeId?: string; converted?: true; reason?: never } | { endpoint?: never; routeId?: never; converted?: never; reason: CustomModelUnavailableReason } {
  if (!input.nativeProtocol) return { reason: 'unsupported' };
  const direct = [input.nativeProtocol, ...(input.protocols ?? [])];
  const convertible = [...(input.convertFrom ?? [])].sort((a, b) => CONVERSION_PREFERENCE.indexOf(a) - CONVERSION_PREFERENCE.indexOf(b));
  const routes = input.connection.routes;
  const route = routes?.find(({ incoming, modelId }) =>
    (incoming === 'any' || incoming === input.nativeProtocol) && (modelId === undefined || modelId === input.modelId));
  const endpoint = selectCustomEndpoint(input, route, direct, convertible);
  if (!endpoint) return { reason: 'protocol' };
  if (!input.connection.keySaved) return { reason: 'missing-key' };
  if (input.hasModel === false && !input.allowDefaultModel) return { reason: 'no-model' };
  return {
    endpoint,
    ...(route ? { routeId: route.id } : {}),
    ...(direct.includes(endpoint.protocol) ? {} : { converted: true }),
  };
}

function selectCustomEndpoint(
  input: Parameters<typeof matchCustomModel>[0],
  route: CustomModelRoute | undefined,
  direct: HarnessWireProtocol[],
  convertible: HarnessWireProtocol[]
): CustomModelMeta['endpoints'][number] | undefined {
  const find = (protocols: readonly HarnessWireProtocol[]) =>
    protocols.map((protocol) => input.connection.endpoints.find((item) => item.protocol === protocol)).find(Boolean);
  const supported = [...direct, ...convertible];
  if (input.connection.routes?.length) {
    if (!route || !supported.includes(route.outgoing)) return;
    return route.baseUrl ? { protocol: route.outgoing, baseUrl: route.baseUrl } : find([route.outgoing]);
  }
  const chosen = input.harness ? input.connection.harnessProtocols?.[input.harness] : undefined;
  return (chosen && supported.includes(chosen) ? find([chosen]) : undefined) ?? find(supported);
}

/**
 * `entry` as this harness reaches it through `connection`. Without Persistent behind the converter, which reads the
 * word it is sent as (`disabled`) as thinking switched off.
 */
export function customModelServedEntry<T extends CustomModelEntry>(
  entry: T | undefined,
  connection: Parameters<typeof matchCustomModel>[0]['connection'] | undefined,
  harness: { id: string; capabilities: { modelProtocols?: readonly HarnessWireProtocol[]; customModel?: { convertFrom?: readonly HarnessWireProtocol[] } } } | undefined,
): T | undefined {
  if (!entry?.persistent || !connection || !harness) return entry;
  const { modelProtocols: protocols = [], customModel } = harness.capabilities;
  const { converted } = matchCustomModel({ connection, modelId: entry.id, harness: harness.id, nativeProtocol: protocols[0], protocols, convertFrom: customModel?.convertFrom });
  return converted ? { ...entry, persistent: undefined } : entry;
}

/** Resolve only within the provider addressing reported by this running custom session. */
export function customModelRuntimeOption(ref: CustomModelRef, modelId: string, selected: string | null | undefined, advertised: readonly string[]): string | undefined {
  const candidate = ref.modelId && selected?.endsWith(`/${ref.modelId}`)
    ? selected.slice(0, -ref.modelId.length) + modelId : modelId;
  return advertised.includes(candidate) ? candidate : undefined;
}
