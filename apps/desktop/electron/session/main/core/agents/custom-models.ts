import { convertedModelRoute, customModelForwarder, customModelRoute, customModelSessionKey, restoreCustomModelForwarder } from './custom-model-forwarder';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import {
  FAST_PROTOCOLS, customModelApiUrl, customModelHarnessCapabilities, customModelListedEfforts, customModelMetaSchema, customModelRefFromOption, customModelSentEffort, customModelThinks, detectModelProtocol, matchCustomModel, normalizeModelBaseUrl,
  type CustomModelConnection, type CustomModelEffortResult, type CustomModelEntry, type CustomModelMeta, type CustomModelRef, type ModelProtocol, type PiCustomModelProvider,
} from '@gugu/session-core/models/custom-model';
import { guguCatalogReasonCode } from '@gugu/session-core/session-record/contract';
import { providerPresets } from '@gugu/session-core/models/provider-presets';
import type { ConnectionModelList, CustomModelProtocolProbe, DetectCustomModelProtocols, SaveCustomModel, TestCustomModel } from '@gugu/session-core/workspace-server/agent-config';
import { providerAccountRegistry as registry } from '@main/core/provider-accounts/provider-account-registry-instance';
import { SecretUnreadableError } from '../../../../foundation/secrets/secret-unreadable';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { loginShellEnv } from '@main/utils/userEnv';
import type { ConnectionTarget } from './connection-completion';
import { connectionLaunches } from './connection-launches';
import { migrateCustomModels } from './custom-model-migration';
import { describeDiscoveryIssues, discoverLocalConnections, discoveredSecret, discoveryIdentity, keyLast4, type DiscoveredConnection } from './local-connection-discovery';
import { nativeConfigRoot } from './native-config-root';
import { connectionProbeEnv } from './connection-endpoint-env';
import { askEndpointsForModel, listEndpointModels, probeEndpointProtocols } from './connection-endpoint-probe';
import { getCustomModelEffortResolver } from './platform-model-catalog-hook';

const namespace = 'models:custom';
const migratedDatabases = new WeakSet<object>();

export function migrateCustomModelConnections(): void {
  if (migratedDatabases.has(db)) return;
  const plugins = pluginRegistry.getAll();
  const vendors = new Set(plugins.filter((plugin) =>
    plugin.capabilities.auth.kind === 'supported' && plugin.capabilities.auth.vendorKey,
  ).map((plugin) => plugin.metadata.id));
  const defaults = new Map(plugins.flatMap(({ metadata, capabilities: { models } }) =>
    models.kind === 'selectable' && models.defaultModelId ? [[metadata.id, models.defaultModelId] as const] : []));
  const migrated = migrateCustomModels(db, vendors, defaults);
  if (migrated.length) log.info('custom-model migration: moved API connections', { migrated });
  migratedDatabases.add(db);
}

type StoredRow = NonNullable<Awaited<ReturnType<typeof registry.getAccount>>>;
const unavailable: CustomModelEffortResult = { kind: 'unavailable' };
const effortFactsCache = new Map<string, { until: number; value: CustomModelEffortResult }>();

async function modelEffortFacts(ids: readonly string[]): Promise<Map<string, CustomModelEffortResult>> {
  const resolve = getCustomModelEffortResolver();
  const now = Date.now();
  const unique = [...new Set(ids)];
  const facts = new Map<string, CustomModelEffortResult>();
  const missing = unique.filter((id) => {
    const cached = effortFactsCache.get(id);
    if (!cached || cached.until <= now) return true;
    facts.set(id, cached.value);
    return false;
  });
  if (resolve) {
    for (let from = 0; from < missing.length; from += 200) {
      const batch = missing.slice(from, from + 200);
      const results = await resolve(batch).catch(() => new Map<string, CustomModelEffortResult>());
      for (const id of batch) {
        const value = results.get(id) ?? unavailable;
        facts.set(id, value);
        effortFactsCache.set(id, { value, until: Date.now() + (value.kind === 'unavailable' ? 5_000 : 30_000) });
      }
    }
  }
  if (effortFactsCache.size > 2000) {
    for (const id of effortFactsCache.keys()) {
      if (effortFactsCache.size <= 2000) break;
      effortFactsCache.delete(id);
    }
  }
  return facts;
}

export async function lookupCustomModelEfforts(ids: readonly string[]) {
  const facts = await modelEffortFacts(ids);
  return [...new Set(ids)].map(id => ({ id, result: facts.get(id) ?? unavailable }));
}

async function enrichModelEntries(entries: readonly CustomModelEntry[]): Promise<CustomModelEntry[]> {
  if (!getCustomModelEffortResolver()) return [...entries];
  const facts = await modelEffortFacts(entries.map(({ id }) => id));
  return entries.map((entry) => ({ ...entry, effortCatalog: facts.get(entry.id) ?? unavailable }));
}

/** A key this device stores but cannot read right now (the system keychain refused it): not the same as no key (#4043). */
const UNREADABLE_KEY = Symbol('unreadable key');
type StoredKey = string | null | typeof UNREADABLE_KEY;

/** What a renderer may read of a stored connection: never the key, never the discovery identity. */
function viewRow(row: StoredRow, key: StoredKey): CustomModelConnection {
  const { discovery, mergedInto: _mergedInto, suppresses: _suppresses, ...meta } = row.meta!.customModel!;
  const readable = typeof key === 'string' ? key : null;
  return {
    id: row.accountId, name: row.meta?.displayName || row.accountId, credentialRef: row.credentialRef, keySaved: Boolean(readable), ...meta,
    ...(readable ? { keyLast4: keyLast4(readable) } : {}),
    ...(key === UNREADABLE_KEY ? { keyUnreadable: true as const } : {}),
    ...(discovery ? { discovered: { source: discovery.source, keyLast4: discovery.keyLast4 } } : {}),
  };
}

async function view(id: string): Promise<CustomModelConnection> {
  const row = await registry.getAccount(namespace, id);
  if (!row?.meta?.customModel) throw new Error('The custom model no longer exists');
  const connection = viewRow(row, await registry.resolveSecret(namespace, id));
  return { ...connection, models: await enrichModelEntries(connection.models) };
}

let loggedDiscoveryIssues = '';
/** Connections this machine already has configured elsewhere, read-only. A broken source yields fewer candidates, never an error. */
async function scanLocal(): Promise<DiscoveredConnection[]> {
  try {
    const env = { ...process.env, ...loginShellEnv() };
    const { connections, issues } = await discoverLocalConnections({ root: nativeConfigRoot('codex', env), claudeRoot: nativeConfigRoot('claude', env), env });
    const signature = describeDiscoveryIssues(issues);
    if (signature !== loggedDiscoveryIssues) {
      loggedDiscoveryIssues = signature;
      if (signature) log.warn(`[custom-models] some existing connections on this machine could not be listed: ${signature}`);
    }
    return connections;
  } catch (error) {
    log.warn('[custom-models] scanning the existing connections on this machine failed', { error: error instanceof Error ? error.name : 'unknown' });
    return [];
  }
}

/**
 * The discovered connections nobody has stored yet. A stored connection hides its candidate when it is that candidate's
 * own record (removed ones included, so a removal sticks) or when it has the same address and key.
 */
async function unstoredCandidates(rows: StoredRow[], secretOf: (id: string) => Promise<StoredKey>, candidates?: DiscoveredConnection[]): Promise<DiscoveredConnection[]> {
  candidates ??= await scanLocal();
  if (candidates.length === 0) return [];
  const taken = new Set<string>();
  // A stored key that cannot be read may be any candidate's key at its address: none there is offered (or stored) again.
  const unreadableAt = new Set<string>();
  await Promise.all(rows.map(async (row) => {
    const meta = row.meta?.customModel;
    if (!meta) return;
    if (meta.discovery) taken.add(meta.discovery.identity);
    for (const identity of meta.suppresses ?? []) taken.add(identity);
    if (!meta.discovery) {
      const key = await secretOf(row.accountId);
      if (key === UNREADABLE_KEY) for (const { baseUrl } of meta.endpoints) unreadableAt.add(baseUrl);
      else if (key) for (const { baseUrl } of meta.endpoints) taken.add(discoveryIdentity(baseUrl, key));
    }
  }));
  return candidates.filter(candidate => !taken.has(candidate.identity) && !candidate.endpoints.some(({ baseUrl }) => unreadableAt.has(baseUrl)));
}

function candidateView(candidate: DiscoveredConnection): CustomModelConnection {
  return {
    id: candidate.id, name: candidate.name, credentialRef: '', keySaved: false, pendingImport: true, preset: candidate.preset,
    endpoints: candidate.endpoints, models: candidate.models, discovered: { source: candidate.source, keyLast4: candidate.keyLast4, keyAvailable: Boolean(discoveredSecret(candidate)) },
  };
}

/** Each stored key read once per pass; one the keychain refuses is that connection's state, never the whole list's failure. */
function secretReader(): (id: string) => Promise<StoredKey> {
  const cache = new Map<string, Promise<StoredKey>>();
  return (id) => cache.get(id) ?? cache.set(id, registry.resolveSecret(namespace, id).catch((error: unknown) => {
    log.warn('[custom-models] a saved key could not be read on this device', { connectionId: id, error: error instanceof Error ? error.name : 'unknown' });
    return UNREADABLE_KEY;
  })).get(id)!;
}

let writes = Promise.resolve();

function serializeCustomModelWrite<T>(work: () => Promise<T>): Promise<T> {
  const result = writes.then(work);
  writes = result.then(() => undefined, () => undefined);
  return result;
}

function isActive(row: StoredRow): boolean {
  const meta = row.meta?.customModel;
  return Boolean(meta && !meta.removed && !meta.mergedInto);
}

/** A key that cannot be decrypted says so by reason code; the sentence beside it is what an app that does not know the code shows. */
const readableSecret = (id: string): Promise<string | null> => registry.resolveSecret(namespace, id).catch((error: unknown) => {
  if (!(error instanceof SecretUnreadableError)) throw error;
  throw new Error(`This computer cannot read the saved model key. Enter it again in Settings > Models. (${guguCatalogReasonCode('key-unreadable')})`, { cause: error });
});

async function readConnectionSecret(id: string): Promise<string | null>;
async function readConnectionSecret(id: string, secretOf: (id: string) => Promise<StoredKey>): Promise<StoredKey>;
async function readConnectionSecret(id: string, secretOf: (id: string) => Promise<StoredKey> = readableSecret): Promise<StoredKey> {
  const visited = new Set<string>();
  let current = id;
  while (!visited.has(current)) {
    visited.add(current);
    const meta = (await registry.getAccount(namespace, current))?.meta?.customModel;
    if (!meta || meta.removed) return null;
    if (!meta.mergedInto) return secretOf(current);
    current = meta.mergedInto;
  }
  return null;
}

/** Re-read an unconfirmed source only when a person saves, tests or ignores it. Never materialize it on a launch path. */
async function pendingCandidate(id: string): Promise<DiscoveredConnection | undefined> {
  return (await unstoredCandidates(await registry.listAccounts(namespace), secretReader())).find(candidate => candidate.id === id);
}

export async function listCustomModels(): Promise<CustomModelConnection[]> {
  migrateCustomModelConnections();
  return serializeCustomModelWrite(async () => {
    const candidates = await scanLocal();
    const rows = await registry.listAccounts(namespace);
    const secretOf = secretReader();
    const nativeHarnesses = await Promise.all((['claude', 'codex'] as const).map(async harness => {
      const selected = await registry.getDefaultAccountId(`harness:${harness}`);
      return !selected || selected === 'native' ? harness : null;
    }));
    const stored = await Promise.all(rows.filter(isActive).map(async row => viewRow(row, await secretOf(row.accountId))));
    const pending = (await unstoredCandidates(rows, secretOf, candidates)).map(candidateView);
    return Promise.all([...stored, ...pending].map(async connection => {
      const url = customModelApiUrl(connection);
      const managedNativeHarnesses = connection.pendingImport ? [] : nativeHarnesses.filter((harness): harness is "claude" | "codex" => harness !== null && candidates.some(candidate =>
        candidate.nativeHarnesses?.includes(harness) && customModelApiUrl(candidate) === url));
      return { ...connection, models: await enrichModelEntries(connection.models), ...(managedNativeHarnesses.length ? { managedNativeHarnesses } : {}) };
    }));
  });
}

/**
 * A save writes exactly one configuration: the one it names, or a new one. Configurations never merge, not even at the
 * same address with the same key (owner 11-26 23:26, confirmed 11-27 00:16): each carries its own capabilities.
 */
export function saveCustomModel(input: SaveCustomModel): Promise<CustomModelConnection> {
  return serializeCustomModelWrite(async () => {
    migrateCustomModelConnections();
    const apiUrl = customModelApiUrl(input);
    const saved = input.id ? await registry.getAccount(namespace, input.id) : null;
    const existing = saved ? await readCustomModelForSave(saved.accountId, apiUrl) : null;
    const candidate = input.id && !existing ? await pendingCandidate(input.id) : undefined;
    if (input.id && !existing && !candidate) throw new Error('The custom model no longer exists');
    const id = existing?.accountId ?? candidate?.id ?? randomUUID();
    const prior = existing?.meta?.customModel;
    const apiKey = input.apiKey || (candidate ? discoveredSecret(candidate) : undefined);
    if (!apiKey && !(existing && await registry.resolveSecret(namespace, id))) throw new Error('An API key is required on this device');
    const meta = customModelMetadataForSave(input, apiUrl, prior);
    await registry.upsertAccount({ providerId: namespace, accountId: id, ...(apiKey ? { secret: apiKey } : {}), meta: {
      displayName: input.name,
      customModel: { ...prior, ...meta, ...confirmedImportMetadata(prior, candidate, apiKey) },
    } });
    await judgeLaunchedRoutes(id);
    return view(id);
  });
}

/** Confirmation keeps old discovery identity and records a typed key's identity without storing source candidates. */
function confirmedImportMetadata(prior: NonNullable<StoredRow['meta']>['customModel'], candidate: DiscoveredConnection | undefined, apiKey: string | undefined) {
  const discovery = prior?.discovery ?? (candidate ? { source: candidate.source, identity: candidate.identity,
    keyLast4: candidate.keyLast4, ...(candidate.aliases.length ? { aliases: candidate.aliases } : {}) } : undefined);
  return { confirmedAt: prior?.confirmedAt ?? Date.now(),
    ...(candidate && !discoveredSecret(candidate) && apiKey ? { suppresses: [discoveryIdentity(customModelApiUrl(candidate), apiKey)] } : {}),
    ...(discovery ? { discovery: { ...discovery, ...(apiKey ? { keyLast4: keyLast4(apiKey) } : {}) } } : {}) };
}

async function readCustomModelForSave(id: string, apiUrl: string): Promise<StoredRow> {
  const existing = await registry.getAccount(namespace, id);
  if (!existing || !isActive(existing)) throw new Error('The custom model no longer exists');
  // Rows merged by builds before 11-27 still point here and resolve their sessions through this address.
  if (apiUrl !== customModelApiUrl(existing.meta!.customModel!) &&
    (await registry.listAccounts(namespace)).some(row => row.meta?.customModel?.mergedInto === existing.accountId)) {
    throw new Error('Add a new connection to change this API address. Existing sessions still use this address.');
  }
  return existing;
}

/** The provider's list kept with the connection: what was read before stays while the address and key do. */
function savedCatalog(input: SaveCustomModel, apiUrl: string, prior: CustomModelMeta | undefined) {
  const kept = prior && !input.apiKey && customModelApiUrl(prior) === apiUrl ? prior : undefined;
  // A list and its windows are one reading: what this computer last read wins over what an open form still holds.
  const { catalogModels, catalogWindows } = kept?.catalogModels ? kept : input;
  return { catalogModels, catalogWindows };
}

/** A model with no input limit set runs with the input window from the provider's list, else what the engine assumes. */
function withListedWindows<Meta extends CustomModelMeta>(meta: Meta): Meta {
  return { ...meta, models: meta.models.map((entry) => {
    const listed = meta.catalogWindows?.[entry.id];
    return entry.contextWindow || !listed ? entry : { ...entry, contextWindow: listed };
  }) };
}

function customModelMetadataForSave(input: SaveCustomModel, apiUrl: string, prior: CustomModelMeta | undefined): CustomModelMeta {
  const unverified = input.unverified ?? prior?.unverified;
  const unconfirmed = (input.unconfirmedProtocols ?? prior?.unconfirmedProtocols)?.filter(protocol => !input.endpoints.some(endpoint => endpoint.protocol === protocol));
  return customModelMetaSchema.parse({
    apiUrl, preset: input.preset, endpoints: input.endpoints, models: input.models,
    routes: input.routes ?? prior?.routes, harnessProtocols: input.harnessProtocols ?? prior?.harnessProtocols,
    // A save that does not say (switching a model on or off, keeping a key) keeps what the last check found.
    unverified: unverified || undefined,
    // The reason travels with the mark: a save that says it is unverified says why, one the address answered clears both.
    unverifiedReason: unverified ? (input.unverified ? input.unverifiedReason : prior?.unverifiedReason) : undefined,
    unconfirmedProtocols: unconfirmed?.length ? unconfirmed : undefined,
    disabledModels: (input.disabledModels ?? prior?.disabledModels)?.filter(entry => !input.models.some(model => model.id === entry.id)),
    ...savedCatalog(input, apiUrl, prior),
  });
}

/** The row stays as a removal record (bound sessions and discovery read it); the key does not. Sessions bound to it stop at "unavailable". */
export function removeCustomModel(connectionId: string): Promise<void> {
  return serializeCustomModelWrite(async () => {
    await removeSavedCustomModel(connectionId);
    await judgeLaunchedRoutes(connectionId);
  });
}

async function removeSavedCustomModel(connectionId: string): Promise<void> {
  // Ignoring a preview records only its identity; its key is never copied into encrypted storage.
  if (!await registry.getAccount(namespace, connectionId)) {
    const candidate = await pendingCandidate(connectionId);
    if (!candidate) throw new Error('The custom model no longer exists');
    await registry.upsertAccount({ providerId: namespace, accountId: candidate.id, electDefault: false, meta: {
      displayName: candidate.name, customModel: { apiUrl: customModelApiUrl(candidate), preset: candidate.preset,
        endpoints: candidate.endpoints, models: candidate.models, removed: true,
        discovery: { source: candidate.source, identity: candidate.identity, keyLast4: candidate.keyLast4 } },
    } });
    return;
  }
  const row = await registry.getAccount(namespace, connectionId);
  if (!row?.meta?.customModel || !isActive(row)) throw new Error('The custom model no longer exists');
  const meta = row.meta.customModel;
  const key = await registry.resolveSecret(namespace, connectionId);
  const suppresses = key ? rememberedIdentities(meta, key) : meta.suppresses;
  await registry.retireAccount(namespace, connectionId, { ...row.meta, customModel: { ...meta, removed: true, ...(suppresses?.length ? { suppresses } : {}) } });
}

/** What discovery recognises a key by at each of the connection's addresses. Never the key. */
function rememberedIdentities(meta: { endpoints: { baseUrl: string }[]; suppresses?: string[] }, key: string): string[] {
  return [...new Set([...(meta.suppresses ?? []), ...meta.endpoints.map(({ baseUrl }) => discoveryIdentity(baseUrl, key))])];
}

/**
 * Removal records written before removal dropped the key still hold it (#3428). Remember what the key was to discovery
 * (its identity), then drop it, so a connection removed earlier neither keeps a key nor comes back in the list. A key
 * that cannot be read is dropped all the same; the record then only loses the memory of what it held.
 */
export async function dropRemovedConnectionKeys(): Promise<void> {
  for (const row of await registry.listAccounts(namespace)) {
    const meta = row.meta?.customModel;
    if (!meta?.removed) continue;
    try {
      const key = await registry.resolveSecret(namespace, row.accountId);
      if (key) await registry.retireAccount(namespace, row.accountId, { ...row.meta, customModel: { ...meta, suppresses: rememberedIdentities(meta, key) } });
    } catch (error) {
      log.warn('[custom-models] could not remember a removed connection before dropping its key', { error: error instanceof Error ? error.name : 'unknown' });
    }
  }
  await registry.dropRetiredSecrets();
}

/** Where a connection goes and the key it reads with on this machine: its stored record, or a discovered one not stored yet. */
async function heldConnection(connectionId: string): Promise<{ endpoints: CustomModelMeta['endpoints']; key: string | undefined }> {
  const row = await registry.getAccount(namespace, connectionId);
  if (row?.meta?.customModel) return { endpoints: row.meta.customModel.endpoints, key: (await readConnectionSecret(connectionId)) ?? undefined };
  // Trying or showing a discovered connection is not using it: its key is read for this request and nothing is stored.
  const candidate = (await unstoredCandidates(await registry.listAccounts(namespace), secretReader())).find(({ id }) => id === connectionId);
  if (!candidate) throw new Error('The custom model no longer exists');
  return { endpoints: candidate.endpoints, key: discoveredSecret(candidate) };
}

/** The whole key, for this computer's own window to show (see `CUSTOM_MODEL_KEY_CHANNEL`). */
export async function readCustomModelKey(connectionId: string): Promise<string> {
  const { key } = await heldConnection(connectionId);
  if (!key) throw new Error('The model’s API key is unavailable on this device');
  return key;
}

export async function testCustomModel(input: TestCustomModel): Promise<ConnectionModelList> {
  let endpoints = input.endpoints;
  let key = input.apiKey;
  if (input.connectionId) {
    const held = await heldConnection(input.connectionId);
    endpoints ??= held.endpoints;
    key ??= held.key;
  }
  if (!key) throw new Error('The model’s API key is unavailable on this device');
  const endpoint = endpoints?.find(({ protocol }) => protocol.startsWith('openai-')) ?? endpoints?.[0];
  if (!endpoint) throw new Error('An API address is required');
  const target = { endpoint: endpoint.baseUrl, apiKey: key, protocol: endpoint.protocol, env: connectionProbeEnv() };
  const result = await listEndpointModels(target);
  if (result.kind === 'listed' && input.connectionId && !input.apiKey) {
    await rememberModelCatalog(input.connectionId, key, result, meta =>
      meta.endpoints.some(({ protocol, baseUrl }) => protocol === target.protocol && baseUrl === target.endpoint));
  }
  // A list says nothing about the named model: Volcengine Ark's coding plan lists models the plan then refuses.
  if (!input.modelId || !endpoints || (result.kind === 'unlisted' && result.reason !== 'no-list')) return result;
  const answer = await askEndpointsForModel(endpoints, { modelId: input.modelId, apiKey: key, env: target.env });
  if (answer === 'connected') return result.kind === 'listed' ? result : { kind: 'connected' };
  return answer === 'model-not-found' || answer === 'refused'
    ? { kind: 'model-refused', reason: answer, models: result.kind === 'listed' ? result.models : [] }
    : { kind: 'unlisted', reason: answer };
}

/** Probes an address for the protocols it answers, with a typed key or the one a saved connection holds; runs on the machine whose key it is. */
export async function detectCustomModelProtocols(input: DetectCustomModelProtocols): Promise<CustomModelProtocolProbe> {
  const apiKey = input.apiKey ?? (input.connectionId ? (await heldConnection(input.connectionId)).key : undefined);
  if (!apiKey) throw new Error('The model’s API key is unavailable on this device');
  const baseUrl = normalizeModelBaseUrl(input.baseUrl);
  const probe = await probeEndpointProtocols({
    baseUrl, apiKey, modelId: input.modelId, listOnly: input.listOnly, hint: detectModelProtocol(input.baseUrl), env: connectionProbeEnv(),
  });
  if (probe.models.length && input.connectionId && !input.apiKey) {
    await rememberModelCatalog(input.connectionId, apiKey, probe, meta => customModelApiUrl(meta) === baseUrl);
  }
  const normalized = (endpoints: CustomModelMeta['endpoints']) => endpoints.map((endpoint) => ({ ...endpoint, baseUrl: normalizeModelBaseUrl(endpoint.baseUrl) }));
  return { ...probe, endpoints: normalized(probe.endpoints), ...(probe.refused ? { refused: normalized(probe.refused) } : {}) };
}

async function rememberModelCatalog(connectionId: string, key: string, { models, windows }: { models: string[]; windows?: Record<string, number> }, sameAddress: (meta: CustomModelMeta) => boolean) {
  // A request that finished after removal or a credential/address change cannot update the saved catalog.
  await serializeCustomModelWrite(async () => {
    const row = await registry.getAccount(namespace, connectionId);
    const meta = row?.meta?.customModel;
    if (!row || !meta || !isActive(row) || !sameAddress(meta)) return;
    if (meta.catalogModels?.length === models.length && models.every((model, index) => model === meta.catalogModels?.[index]
      && meta.catalogWindows?.[model] === windows?.[model])) return;
    if (await registry.resolveSecret(namespace, connectionId) !== key) return;
    await registry.upsertAccount({ providerId: namespace, accountId: connectionId, meta: { ...row.meta, customModel: { ...meta, catalogModels: models, catalogWindows: windows } } });
  }).catch(() => log.warn('[custom-models] could not remember the model list', { connectionId }));
}

export type ResolvedCustomModel = {
  connectionId: string;
  name: string;
  endpoint: string;
  apiKey: string;
  models: string[];
  protocol: ModelProtocol;
  capabilities?: CustomModelEntry;
  entries: CustomModelEntry[];
  upstreamEndpoint: string;
  supportsToolSearch: boolean;
  /** A Claude model is known at the address: the session's own, one saved on the connection, or one in its last list. */
  servesClaude: boolean;
  routeId?: string;
  /** The harness speaks another protocol and reaches this connection through a format converter. */
  converted?: boolean;
  /** The session's recorded reasoning level. */
  effort?: string;
  /** What an engine started now keeps for its whole life (@@@connection-drift). */
  route: string;
};

async function resolveCustomRoute(connectionId: string, protocol: ModelProtocol, routeId?: string, sessionId?: string, compaction?: { threadId?: string }) {
  const row = await registry.getAccount(namespace, connectionId);
  const meta = row?.meta?.customModel;
  const route = meta?.routes?.find(({ id, outgoing }) => id === routeId && outgoing === protocol);
  if (routeId && !route) return null;
  const endpoint = route?.baseUrl ?? meta?.endpoints.find((entry) => entry.protocol === protocol)?.baseUrl;
  if (!endpoint) return null;
  const apiKey = await readConnectionSecret(connectionId);
  if (!apiKey) return null;
  return { endpoint, apiKey, ...(sessionId && meta && FAST_PROTOCOLS.includes(protocol) && sessionAsksFast(sessionId, connectionId, meta) ? { priority: true } : {}),
    serves: (model: string) => !!meta?.models.some(({ id }) => id === model),
    efforts: async (model: string) => {
      const entry = meta?.models.find(({ id }) => id === model);
      if (!entry || !customModelThinks(entry)) return [];
      return customModelListedEfforts(entry.efforts ? entry : (await enrichModelEntries([entry]))[0]);
    },
    ...(compaction ? { currentModel: sessionModelOn(connectionId, sessionId, compaction.threadId) } : {}) };
}

/** The model the session is on now, when that is one of this connection's. A converted route names the session by its thread. */
function sessionModelOn(connectionId: string, sessionId: string | undefined, threadId: string | undefined): string | undefined {
  const session = sessionId ? eq(sessions.id, sessionId) : threadId ? eq(sessions.providerSessionId, threadId) : null;
  const ref = session && customModelRefFromOption(db.select({ config: sessions.config }).from(sessions).where(session).get()?.config?.model);
  return ref && ref.connectionId === connectionId ? ref.modelId : undefined;
}

/** For the terminal engines an earlier run of the app left in tmux. */
export const restoreCustomModelRoutes = () => restoreCustomModelForwarder(resolveCustomRoute);

/** One saved connection as the renderer sees it, without the discovery scan `listCustomModels` runs (launch paths read this). */
export async function storedCustomModel(connectionId: string): Promise<CustomModelConnection | null> {
  migrateCustomModelConnections();
  const row = await registry.getAccount(namespace, connectionId);
  return row && isActive(row) ? viewRow(row, await readConnectionSecret(connectionId)) : null;
}

/** An Auto mode reviewer on this connection, read per request like the forwarder's own routes (review-routes.ts). */
export async function customReviewTarget(connectionId: string): Promise<{ endpoint: string; apiKey: string } | null> {
  const target = await resolveCustomRoute(connectionId, 'anthropic-messages');
  return target ? { endpoint: target.endpoint, apiKey: target.apiKey } : null;
}

/**
 * Read on every request, so turning Fast off (or switching to a model that does not declare it) applies to the next one.
 * The session's Fast choice counts only while its current model is on this connection and declares Fast.
 */
function sessionAsksFast(sessionId: string, connectionId: string, meta: CustomModelMeta): boolean {
  const config = db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get()?.config;
  if (config?.fastMode !== true) return false;
  const ref = customModelRefFromOption(config.model);
  return ref?.connectionId === connectionId && meta.models.some(({ id, fast }) => id === ref.modelId && fast === true);
}

function matchForHarness(providerId: string, connection: CustomModelMeta & { keySaved: boolean }, modelId?: string) {
  const descriptor = pluginRegistry.get(providerId)?.capabilities.sessionBundle;
  const capabilities = descriptor ? customModelHarnessCapabilities(providerId, descriptor) : undefined;
  const nativeProtocol = capabilities?.modelProtocols[0];
  return {
    nativeProtocol,
    matched: matchCustomModel({
      harness: providerId, nativeProtocol, protocols: capabilities?.modelProtocols,
      convertFrom: capabilities?.customModel?.convertFrom,
      connection, modelId, hasModel: Boolean(modelId), allowDefaultModel: descriptor?.customModel?.modelOptional,
    }),
  };
}

/** What the Auto mode review rule reads about a Claude session on this saved connection, before the session exists. */
export function claudeReviewSessionFacts(record: CustomModelConnection, modelId: string | undefined) {
  const { matched } = matchForHarness('claude', record, modelId);
  if (matched.reason) return undefined;
  return {
    connectionId: record.id, endpoint: matched.endpoint.baseUrl, models: record.models,
    ...(record.removed ? { removed: true } : {}), ...(matched.converted ? { converted: true } : {}),
  };
}

/** The order tried for a model picked in Settings, which no engine vouches for. */
const PICKED_PROTOCOLS: readonly ModelProtocol[] = ['openai-chat-completions', 'anthropic-messages', 'openai-responses', 'gemini-generate-content'];

/**
 * A connection's model as Gugu asks it itself, with no engine in between: at the address the session's engine reaches
 * it (`providerId`), or for a model picked in Settings the first that serves it. Null when it cannot be asked now
 * (connection or model removed, no readable key, no address).
 */
async function connectionModelTarget({ connectionId, modelId }: CustomModelRef, providerId?: string): Promise<(ConnectionTarget & { model: string }) | null> {
  migrateCustomModelConnections();
  const meta = (await registry.getAccount(namespace, connectionId))?.meta?.customModel;
  if (!meta || meta.removed || !modelId) return null;
  if (!providerId && !meta.models.some(({ id }) => id === modelId)) return null;
  if (!await readConnectionSecret(connectionId)) return null;
  const connection = { ...meta, keySaved: true };
  const matched = providerId
    ? matchForHarness(providerId, connection, modelId).matched
    : PICKED_PROTOCOLS.map((nativeProtocol) => matchCustomModel({ connection, modelId, hasModel: true, nativeProtocol, protocols: PICKED_PROTOCOLS }))
      .find((match) => match.endpoint);
  if (!matched?.endpoint) return null;
  const { protocol } = matched.endpoint;
  const local = await customModelForwarder(resolveCustomRoute);
  return { endpoint: customModelRoute(local.endpoint, connectionId, protocol, matched.routeId), apiKey: local.apiKey, protocol, model: modelId };
}

/** The connection model a `custom:` setting value names. */
export const pickedConnectionTarget = (ref: CustomModelRef) => connectionModelTarget(ref);

/** The connection model the session itself runs on; null for one on its engine's own sign-in or a Gugu model. */
export async function sessionConnectionTarget(sessionId: string) {
  const row = db.select({ provider: sessions.provider, config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get();
  const ref = customModelRefFromOption(row?.config?.model);
  return ref && row?.provider ? connectionModelTarget(ref, row.provider) : null;
}

/** Pi reads one models.json per surface. Its providers describe shared records, independent of the starting session. */
async function listPiCustomModelProviders(): Promise<PiCustomModelProvider[]> {
  const { endpoint: root } = await customModelForwarder(resolveCustomRoute);
  const boundModels = boundPiModels();
  const providers: PiCustomModelProvider[] = [];
  const records = await registry.listAccounts(namespace);
  const secretOf = secretReader();
  for (const row of [...records].sort((a, b) => a.accountId.localeCompare(b.accountId))) {
    const meta = row.meta?.customModel;
    const bound = boundModels.get(row.accountId);
    if (!meta || ((meta.removed || meta.mergedInto) && !bound)) continue;
    // A key that cannot be read leaves out its own models only.
    const key = await readConnectionSecret(row.accountId, secretOf);
    if (!key || key === UNREADABLE_KEY) continue;
    providers.push(...piProvidersForRecord(root, row.accountId, row.meta?.displayName || row.accountId, withListedWindows(meta), bound));
  }
  return providers;
}

function boundPiModels(): Map<string, Set<string>> {
  const boundModels = new Map<string, Set<string>>();
  for (const { config } of db.select({ config: sessions.config }).from(sessions).where(eq(sessions.provider, 'pi')).all()) {
    const ref = customModelRefFromOption(config?.model);
    if (!ref?.modelId) continue;
    const ids = boundModels.get(ref.connectionId) ?? new Set<string>();
    ids.add(ref.modelId);
    boundModels.set(ref.connectionId, ids);
  }
  return boundModels;
}

function piProvidersForRecord(
  root: string,
  connectionId: string,
  name: string,
  meta: CustomModelMeta,
  bound: Set<string> | undefined,
): IterableIterator<PiCustomModelProvider> {
  const models = new Map(meta.models.map((model) => [model.id, model]));
  for (const id of bound ?? []) {
    if (!models.has(id)) models.set(id, { id });
  }
  const byRoute = new Map<string, PiCustomModelProvider & { models: CustomModelEntry[] }>();
  for (const model of models.values()) {
    const { matched } = matchForHarness('pi', { ...meta, keySaved: true }, model.id);
    const protocol = matched.endpoint?.protocol;
    if (protocol !== 'openai-responses' && protocol !== 'openai-chat-completions') continue;
    const key = matched.routeId ?? protocol;
    let provider = byRoute.get(key);
    if (!provider) {
      provider = {
        connectionId, routeId: matched.routeId, name,
        baseUrl: customModelRoute(root, connectionId, protocol, matched.routeId),
        protocol, models: [],
      };
      byRoute.set(key, provider);
    }
    provider.models.push(model);
  }
  return byRoute.values();
}

function selectedModelEntry(meta: CustomModelMeta, modelId: string | undefined, selection: 'new' | 'bound') {
  const enabledModel = meta.models.find(({ id }) => id === modelId);
  const model = enabledModel ?? (selection === 'bound' ? meta.disabledModels?.find(({ id }) => id === modelId) : undefined);
  if (selection === 'new' && (modelId ? !enabledModel : meta.models.length > 0 || Boolean(meta.disabledModels?.length))) {
    throw new Error('Select a model currently listed by this provider');
  }
  return model;
}

async function readSelectedCustomModel(providerId: string, ref: CustomModelRef, selection: 'new' | 'bound') {
  const row = await registry.getAccount(namespace, ref.connectionId);
  const stored = row?.meta?.customModel;
  if (!stored) throw new Error('Confirm this model configuration in Settings before using it');
  const meta = withListedWindows(stored);
  if (selection === 'new' && (meta.removed || meta.mergedInto)) throw new Error('The custom model no longer exists');
  if (meta.removed) throw new Error(`Custom model unavailable: this connection was deleted. Switch to another model and try again. (${guguCatalogReasonCode('connection-removed')})`);
  const model = selectedModelEntry(meta, ref.modelId, selection);
  const apiKey = await readConnectionSecret(ref.connectionId);
  const { matched, nativeProtocol } = matchForHarness(providerId, { ...meta, keySaved: Boolean(apiKey) }, ref.modelId);
  if (matched.reason) throw new Error(`Custom model unavailable: ${matched.reason}`);
  return {
    meta, name: row?.meta?.displayName || ref.connectionId, model, endpoint: matched.endpoint, routeId: matched.routeId,
    // A converted record reaches the harness in its own wire protocol, through the bundled router.
    harnessProtocol: matched.converted ? nativeProtocol : undefined,
  };
}

/** `entries` as the launching harness gets them: without Persistent behind the converter or on a CLI that does not name it. */
async function launchEntries(providerId: string, entries: CustomModelEntry[], converted: boolean): Promise<CustomModelEntry[]> {
  if (!entries.some(({ persistent }) => persistent)) return entries;
  const effort = pluginRegistry.get(providerId)?.capabilities.effort;
  if (!converted && effort?.kind === 'selectable' && effort.declaredOnlyOptions) {
    const { installedEffortCapability } = await import('./installed-effort');
    const { localDependencyManager } = await import('@main/core/dependencies/dependency-managers');
    if (!localDependencyManager.get(providerId as never)) await localDependencyManager.probe(providerId as never, { waitForInstallations: true });
    const state = localDependencyManager.get(providerId as never);
    const installed = await installedEffortCapability(providerId, effort, { path: state?.path, version: state?.version });
    if (installed?.declaredOnlyOptions?.persistent) return entries;
  }
  return entries.map((entry) => ({ ...entry, persistent: undefined }));
}

/** Credential resolution runs only on the machine that will run this session. */
export async function validateCustomModelSelection(providerId: string, ref: CustomModelRef) {
  migrateCustomModelConnections();
  const { model } = await readSelectedCustomModel(providerId, ref, 'new');
  return model && (await enrichModelEntries([model]))[0];
}

export async function selectedCustomModelEndpoint(providerId: string, ref: CustomModelRef): Promise<string> {
  migrateCustomModelConnections();
  return (await readSelectedCustomModel(providerId, ref, 'new')).endpoint.baseUrl;
}

/**
 * A session's recorded effort as a launch passes it on. When its custom model does not offer it here (Persistent after a
 * move to a CLI or a connection without it, or a level unchecked since), a level the model does offer is named instead:
 * passing none leaves a resumed thread on the one codex recorded for it. `null` only when the model offers none.
 */
export async function customModelArmedEffort(providerId: string, ref: CustomModelRef, effort: string): Promise<string | null> {
  if (!ref.modelId) return effort;
  const row = await registry.getAccount(namespace, ref.connectionId);
  const meta = row?.meta?.customModel;
  const entry = meta?.models.find(({ id }) => id === ref.modelId) ?? { id: ref.modelId };
  const converted = Boolean(meta && matchForHarness(providerId, { ...meta, keySaved: true }, ref.modelId).matched.converted);
  const [entryWithCatalog] = await launchEntries(providerId, await enrichModelEntries([entry]), converted);
  return customModelSentEffort(entryWithCatalog, pluginRegistry.get(providerId)?.capabilities.effort, effort);
}

/** Whether a saved connection has a model with Persistent: then what the installed CLI names decides what sessions get. */
export async function hasPersistentCustomModel(): Promise<boolean> {
  const rows = await registry.listAccounts(namespace);
  return rows.some((row) => row.meta?.customModel?.models.some(({ persistent }) => persistent));
}

/** Whether a new session on this custom model may start with Fast: the same rule the composer offers it by. */
export async function customModelFastAllowed(providerId: string, ref: CustomModelRef): Promise<boolean> {
  const selected = await readSelectedCustomModel(providerId, ref, 'new');
  return selected.model?.fast === true && !selected.harnessProtocol && FAST_PROTOCOLS.includes(selected.endpoint.protocol);
}

function routedCustomModelEntries(
  providerId: string,
  modelId: string | undefined,
  selected: Awaited<ReturnType<typeof readSelectedCustomModel>>,
): Promise<CustomModelEntry[]> {
  const { meta, model, endpoint, routeId } = selected;
  const routedEntries = meta.models.filter(({ id }) => {
    const { matched } = matchForHarness(providerId, { ...meta, keySaved: true }, id);
    return matched.endpoint?.protocol === endpoint.protocol && matched.routeId === routeId;
  });
  return enrichModelEntries(model || !modelId || routedEntries.some(({ id }) => id === modelId)
    ? routedEntries : [{ id: modelId }, ...routedEntries]);
}

const launchRoute = (selected: Awaited<ReturnType<typeof readSelectedCustomModel>>) =>
  [selected.endpoint.protocol, selected.routeId, selected.harnessProtocol, routeSupportsToolSearch(selected.meta, selected.endpoint)].join(' ');

/** An engine of this session starts on `custom` (null = on no saved connection). */
export async function noteConnectionLaunch(providerId: string, sessionId: string, custom: ResolvedCustomModel | null): Promise<void> {
  if (!custom) { connectionLaunches.delete(sessionId); return; }
  connectionLaunches.set(sessionId, { providerId, ref: { kind: 'custom', connectionId: custom.connectionId, modelId: custom.models[0] }, route: custom.route });
  // A save or removal may have landed since the route was read. Queued with them: an older read never answers last.
  await serializeCustomModelWrite(() => judgeLaunchedRoutes(custom.connectionId));
}

async function judgeLaunchedRoutes(connectionId: string): Promise<void> {
  for (const launch of connectionLaunches.values()) {
    if (launch.ref.connectionId !== connectionId) continue;
    // A model that no longer resolves (a removed connection) is stale too: the new start says why.
    launch.stale = await readSelectedCustomModel(launch.providerId, launch.ref, 'bound').then((now) => launchRoute(now) !== launch.route, () => true);
  }
}

function knowsClaudeModel(meta: CustomModelMeta, modelId: string | undefined): boolean {
  const saved = [...meta.models, ...(meta.disabledModels ?? [])].map(({ id }) => id);
  return [modelId ?? '', ...saved, ...(meta.catalogModels ?? [])].some((id) => /claude/i.test(id));
}

function routeSupportsToolSearch(meta: CustomModelMeta, upstream: CustomModelMeta['endpoints'][number]): boolean {
  // Preset identity alone does not describe a route with an overridden address.
  const preset = providerPresets.find(({ id }) => id === meta.preset);
  return preset?.endpoints.some((endpoint) => endpoint.supportsToolSearch
    && endpoint.protocol === upstream.protocol && normalizeModelBaseUrl(endpoint.baseUrl) === upstream.baseUrl) ?? false;
}

export async function resolveCustomModel(providerId: string, sessionId: string, sourceSessionId?: string): Promise<ResolvedCustomModel | null> {
  migrateCustomModelConnections();
  const config = db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sourceSessionId ?? sessionId)).get()?.config;
  const ref = customModelRefFromOption(config?.model);
  if (!ref) return null;
  const selected = await readSelectedCustomModel(providerId, ref, 'bound');
  const { meta, name, endpoint: upstream, routeId } = selected;
  const { protocol } = upstream;
  const supportsToolSearch = routeSupportsToolSearch(meta, upstream);
  const window = config?.contextChoice?.model === config?.model ? config?.contextChoice?.window : undefined;
  // The context tier chosen in the composer is the window this model runs with, everywhere its window is read.
  const entries = (await launchEntries(providerId, await routedCustomModelEntries(providerId, ref.modelId, selected), Boolean(selected.harnessProtocol))).map((entry) =>
    entry.id === ref.modelId && window && (!entry.contextWindow || window < entry.contextWindow) ? { ...entry, contextWindow: window } : entry);
  const selectedEntry = entries.find(({ id }) => id === ref.modelId);
  const models = ref.modelId ? [ref.modelId, ...entries.map(({ id }) => id).filter((id) => id !== ref.modelId)] : [];
  const local = await customModelForwarder(resolveCustomRoute);
  // The router speaks the harness's protocol on loopback and calls the forwarder route in the record's protocol.
  const endpoint = selected.harnessProtocol
    ? await convertedModelRoute(resolveCustomRoute, providerId, ref.connectionId, protocol, routeId)
    : customModelRoute(local.endpoint, ref.connectionId, protocol, routeId);
  // A session's own key lets the forwarder find its Fast choice; a converted route is pooled per record and keeps the shared key.
  const apiKey = selected.harnessProtocol ? local.apiKey : await customModelSessionKey(resolveCustomRoute, sessionId);
  return {
    connectionId: ref.connectionId, name, route: launchRoute(selected),
    apiKey, endpoint,
    models, protocol: selected.harnessProtocol ?? protocol, capabilities: selectedEntry, entries, routeId,
    upstreamEndpoint: upstream.baseUrl, supportsToolSearch, servesClaude: knowsClaudeModel(meta, ref.modelId), ...(selected.harnessProtocol ? { converted: true } : {}),
    effort: config?.effort ? customModelSentEffort(selectedEntry ?? {}, pluginRegistry.get(providerId)?.capabilities.effort, config.effort) ?? undefined : undefined,
  };
}

export async function resolveCustomModelLaunch(providerId: string, sessionId: string, sourceSessionId?: string) {
  const connection = await resolveCustomModel(providerId, sessionId, sourceSessionId);
  await noteConnectionLaunch(providerId, sessionId, connection);
  if (!connection) return null;
  return providerId === 'pi' ? { ...connection, piProviders: await listPiCustomModelProviders() } : connection;
}
