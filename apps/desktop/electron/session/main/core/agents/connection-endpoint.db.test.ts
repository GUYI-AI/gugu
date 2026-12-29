import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeEach, afterEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';
import { automations, kv, providerAccounts, sessions, appSettings } from '@main/db/schema';
import { customModelOptionId, customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { providerPresets } from '@gugu/session-core/models/provider-presets';
import { saveCustomModelSchema } from '@gugu/session-core/workspace-server/agent-config';
import { installEnvironmentFetch } from '@gugu/core/shared/egress';
import { createEnvironmentFetch } from '../../../../foundation/egress/environment';
import { releaseCustomModelForwarders } from './custom-model-forwarder';
import { migrateCustomModels } from './custom-model-migration';
import { setCustomModelEffortResolver } from './platform-model-catalog-hook';
const state = vi.hoisted(() => ({ fixture: null as RegistryFixture | null }));
vi.mock('@main/db/client', () => ({ get db() { return state.fixture!.db; } }));
vi.mock('@main/core/provider-accounts/provider-account-registry-instance', () => ({ get providerAccountRegistry() { return state.fixture!.registry; } }));
// Recording a live setting broadcasts the changed row to windows; there are none here.
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
// The bundled converter is a separate binary; what a launch is told about it is what these tests read.
vi.mock('./conversion-routers', () => ({ convertedBaseUrl: vi.fn(async () => 'http://127.0.0.1:1/v1') }));
const { saveCustomModel, listCustomModels, storedCustomModel, resolveCustomModel, resolveCustomModelLaunch, testCustomModel, detectCustomModelProtocols, removeCustomModel, validateCustomModelSelection, customModelFastAllowed } = await import('./custom-models');
const { recordLiveSessionSetting } = await import('@main/core/sessions/record-live-session-setting');
const { recordSessionPlatformModel } = await import('@main/core/sessions/platform-model-selection');
const { resolveCustomModelRunContext } = await import('./custom-model-run-context');
const { connectionDriftAdmission, connectionLaunches } = await import('./connection-launches');
const endpoints = [{ protocol: 'openai-responses' as const, baseUrl: 'https://provider.test/v1' }, { protocol: 'anthropic-messages' as const, baseUrl: 'https://provider.test/anthropic' }];
// A Claude session's reviewer reads Gugu's managed config root, as the product does.
const guguHome = mkdtempSync(join(tmpdir(), 'gugu-home-'));
afterAll(() => rmSync(guguHome, { recursive: true, force: true }));
beforeEach(async () => {
  vi.stubEnv('GUGU_HOME', guguHome);
  state.fixture = await openRegistryFixture('empty');
  state.fixture.sqlite.exec("INSERT INTO projects (id, name, path) VALUES ('project','Project','/repo')");
});
afterEach(() => { releaseCustomModelForwarders(); connectionLaunches.clear(); state.fixture?.close(); state.fixture = null; installEnvironmentFetch(createEnvironmentFetch()); vi.unstubAllEnvs(); });
// The connection test leaves through the egress in the agent's environment; a test replaces that transport.
const stubTransport = (fetcher: (url: string, init?: RequestInit) => Promise<Response>) =>
  installEnvironmentFetch((_env, url, init) => fetcher(String(url), init));
function session(id: string, provider: string, model?: string, connectionId?: string) {
  state.fixture!.db.insert(sessions).values({ id, projectId: 'project', provider, runtime: 'acp', config: { version: '1', type: 'acp', ...(model ? { model } : {}), ...(connectionId ? { subscriptionConnectionId: connectionId } : {}) } }).run();
}
async function legacy(provider: string, models?: string[], endpoint?: string) {
  const id = randomUUID();
  await state.fixture!.registry.upsertAccount({ providerId: `harness:${provider}`, accountId: id, secret: 'fixture-secret', meta: { displayName: 'Existing provider', harnessConnection: { kind: 'api-key', ...(models ? { models } : {}), ...(endpoint ? { endpoint } : {}) } } });
  await state.fixture!.registry.setDefaultAccount(`harness:${provider}`, id);
  return (await state.fixture!.registry.getAccount(`harness:${provider}`, id))!;
}
it('saves one encrypted provider record, lists no secret, keeps existing sessions bound across edits, and drops the key on removal', async () => {
  const connection = await saveCustomModel({ name: 'My provider', apiKey: 'fixture-secret', preset: null, endpoints, models: [{ id: 'model:a', contextWindow: 32768 }, { id: 'model/b' }] });
  session('a', 'codex', customModelOptionId({ connectionId: connection.id, modelId: 'model:a' }));
  session('b', 'codex', customModelOptionId({ connectionId: connection.id, modelId: 'model/b' }));
  expect(JSON.stringify(await listCustomModels())).not.toContain('fixture-secret');
  expect(state.fixture!.sqlite.prepare('SELECT meta FROM provider_accounts').all().map((row) => JSON.stringify(row)).join('')).not.toContain('fixture-secret');
  expect((await resolveCustomModel('codex', 'a'))?.models[0]).toBe('model:a');
  expect((await resolveCustomModel('codex', 'b'))?.models[0]).toBe('model/b');
  await saveCustomModel({ ...connection, apiKey: undefined, models: [{ id: 'next' }] });
  await expect(validateCustomModelSelection('codex', { kind: 'custom', connectionId: connection.id, modelId: 'model:a' }))
    .rejects.toThrow('Select a model currently listed');
  await expect(validateCustomModelSelection('codex', { kind: 'custom', connectionId: connection.id, modelId: 'next' }))
    .resolves.toEqual({ id: 'next' });
  expect((await resolveCustomModel('codex', 'a'))?.models[0]).toBe('model:a');
  expect(state.fixture!.secretStore.secrets.size).toBe(1);
  await removeCustomModel(connection.id);
  expect(await listCustomModels()).toEqual([]);
  expect(state.fixture!.secretStore.secrets.size).toBe(0);
  await expect(resolveCustomModel('codex', 'a')).rejects.toThrow('Custom model unavailable');
});
it('keeps what the model dialog declares through the IPC contract and the stored record', async () => {
  const declared = { id: 'model:a', toolCall: false, image: true, thinking: true, thinkingOnly: true, thinkingOptional: false, fast: true, efforts: ['low', 'high'], defaultEffort: 'high', contextWindow: 131072, maxOutput: 16384 };
  const off = { id: 'model/b', thinking: false, efforts: [] };
  const input = saveCustomModelSchema.parse({ name: 'Provider', apiKey: 'fixture-secret', preset: null, endpoints, models: [declared, off] });
  const { id } = await saveCustomModel(input);
  const [listed] = await listCustomModels();
  expect(listed?.id).toBe(id);
  expect(listed?.models).toMatchObject([declared, off]);
});

it('keeps a previous verification result on metadata edits and clears it when the address answers', async () => {
  const input = {
    name: 'Provider', preset: null, endpoints, models: [{ id: 'restored' }],
    disabledModels: [{ id: 'restored', image: true }, { id: 'still-disabled' }],
  };
  const reason = { reason: 'unauthorized' as const, modelId: 'restored' };
  const saved = await saveCustomModel({ ...input, apiKey: 'fixture-secret', unverified: true, unverifiedReason: reason });
  const edited = await saveCustomModel({ id: saved.id, name: 'Renamed', preset: null, endpoints, models: input.models });
  expect(edited).toMatchObject({
    id: saved.id, name: 'Renamed', keySaved: true, unverified: true, unverifiedReason: reason,
    disabledModels: [{ id: 'still-disabled' }],
  });
  const checked = await saveCustomModel({ ...input, id: saved.id, unverified: false });
  expect(checked.unverified).toBeUndefined();
  expect(checked.unverifiedReason).toBeUndefined();
  expect(state.fixture!.secretStore.secrets.size).toBe(1);
});

it('keeps the protocols a check left unconfirmed until a save confirms them or says there are none', async () => {
  const input = { name: 'Provider', preset: null, endpoints, models: [{ id: 'm' }] };
  const saved = await saveCustomModel({ ...input, apiKey: 'fixture-secret', unconfirmedProtocols: ['gemini-generate-content', endpoints[0]!.protocol] });
  // One that did get an address is confirmed, whatever the form said.
  expect(saved.unconfirmedProtocols).toEqual(['gemini-generate-content']);
  expect((await saveCustomModel({ ...input, id: saved.id, name: 'Renamed' })).unconfirmedProtocols).toEqual(['gemini-generate-content']);
  expect((await saveCustomModel({ ...input, id: saved.id, unconfirmedProtocols: [] })).unconfirmedProtocols).toBeUndefined();
});

it('rejects a new provider without a device key before storing an account', async () => {
  await expect(saveCustomModel({ name: 'No key', preset: null, endpoints, models: [{ id: 'm' }] }))
    .rejects.toThrow('An API key is required on this device');
  expect(state.fixture!.db.select().from(providerAccounts).all()).toEqual([]);
  expect(state.fixture!.secretStore.secrets.size).toBe(0);
});

it('groups Pi providers by route and keeps model IDs bound to older sessions', async () => {
  const chatRoute = 'd8c173c7-66d7-43bd-adc1-8a98039b725c';
  const responsesRoute = '888530ea-5095-457d-9b21-4df7f49eaf80';
  const connection = await saveCustomModel({
    name: 'Pi provider', apiKey: 'fixture-secret', preset: null,
    endpoints: [
      { protocol: 'openai-chat-completions', baseUrl: 'https://provider.test/chat' },
      { protocol: 'openai-responses', baseUrl: 'https://provider.test/v1' },
    ],
    routes: [
      { id: chatRoute, incoming: 'any', outgoing: 'openai-chat-completions', modelId: 'chat' },
      { id: responsesRoute, incoming: 'any', outgoing: 'openai-responses' },
    ],
    models: [{ id: 'chat' }, { id: 'responses' }],
  });
  session('selected', 'pi', customModelOptionId({ connectionId: connection.id, modelId: 'responses' }));
  session('older', 'pi', customModelOptionId({ connectionId: connection.id, modelId: 'older-model' }));
  const launch = await resolveCustomModelLaunch('pi', 'selected');
  expect(launch?.models).toEqual(['responses']);
  expect(launch).toMatchObject({
    routeId: responsesRoute,
    piProviders: [
      { connectionId: connection.id, routeId: chatRoute, protocol: 'openai-chat-completions', models: [{ id: 'chat' }] },
      {
        connectionId: connection.id, routeId: responsesRoute, protocol: 'openai-responses',
        models: [{ id: 'responses' }, { id: 'older-model' }],
      },
    ],
  });
});
it('Fast reaches the upstream as the priority tier only for the session that turned it on, and stops on the next request', async () => {
  // A real upstream on loopback: what it receives is what the provider would see on the wire.
  const tiers: unknown[] = [];
  const upstream = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    tiers.push(JSON.parse(body).service_tier); response.end('{}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;
    const record = await saveCustomModel({ name: 'Provider', apiKey: 'fixture-secret', preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl }], models: [{ id: 'fast-model', fast: true }, { id: 'plain-model' }] });
    const option = (modelId: string) => customModelOptionId({ connectionId: record.id, modelId });
    // Started from the composer on the person's own model: the billing route is recorded as their own.
    for (const id of ['a', 'b']) { session(id, 'codex', option('fast-model')); await recordSessionPlatformModel(id, null); }
    const a = (await resolveCustomModel('codex', 'a'))!;
    const b = (await resolveCustomModel('codex', 'b'))!;
    expect(a.apiKey).not.toBe(b.apiKey);
    // Codex sends `default` itself when its own Fast is off; the forwarder decides from the session record.
    const send = async ({ endpoint, apiKey }: { endpoint: string; apiKey: string }) => {
      const response = await fetch(`${endpoint}/responses`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: '{"model":"fast-model","service_tier":"default"}' });
      expect(`${response.status} ${await response.text()}`).toBe('200 {}');
    };
    await recordLiveSessionSetting('a', { dimension: 'fast', value: true });
    await send(a); await send(b);
    await recordLiveSessionSetting('a', { dimension: 'fast', value: false });
    await send(a);
    await recordLiveSessionSetting('a', { dimension: 'fast', value: true });
    const row = state.fixture!.db.select().from(sessions).where(eq(sessions.id, 'a')).get()!;
    state.fixture!.db.update(sessions).set({ config: { ...row.config, model: option('plain-model') } as typeof row.config }).where(eq(sessions.id, 'a')).run();
    await send(a);
    expect(tiers).toEqual(['priority', 'default', 'default', 'default']);
    await expect(customModelFastAllowed('codex', { kind: 'custom', connectionId: record.id, modelId: 'fast-model' })).resolves.toBe(true);
    await expect(customModelFastAllowed('codex', { kind: 'custom', connectionId: record.id, modelId: 'plain-model' })).resolves.toBe(false);
  } finally { upstream.closeAllConnections(); upstream.close(); }
});
it('a changed key or address is live on the engine already running; a changed protocol restarts it once', async () => {
  const received: string[] = [];
  const upstreams = await Promise.all(['first', 'second'].map(async (name) => {
    const server = createServer((request, response) => { received.push(`${name} ${request.headers.authorization}`); request.resume(); response.end('{}'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return server;
  }));
  try {
    const at = (server: Server) => `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    const connection = await saveCustomModel({ name: 'Provider', apiKey: 'first-secret', preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: at(upstreams[0]!) }], models: [{ id: 'm' }] });
    session('a', 'codex', customModelOptionId({ connectionId: connection.id, modelId: 'm' }));
    await recordSessionPlatformModel('a', null);
    const launch = (await resolveCustomModelLaunch('codex', 'a'))!;
    // What the running engine does: the same loopback address and key it was started with.
    const send = () => fetch(`${launch.endpoint}/responses`, { method: 'POST', headers: { authorization: `Bearer ${launch.apiKey}` }, body: '{"model":"m"}' }).then((response) => response.text());
    await send();
    const edit = (protocol: 'openai-responses' | 'openai-chat-completions', server: Server, apiKey?: string) =>
      saveCustomModel({ id: connection.id, name: 'Provider', preset: null, endpoints: [{ protocol, baseUrl: at(server) }], models: [{ id: 'm' }], ...(apiKey ? { apiKey } : {}) });
    await edit('openai-responses', upstreams[1]!, 'second-secret');
    expect(connectionDriftAdmission('a')).toBeNull();
    await send();
    expect(received).toEqual(['first Bearer first-secret', 'second Bearer second-secret']);
    await edit('openai-chat-completions', upstreams[1]!);
    // A one-off process run as the session does (a PR draft) is not its engine: the change still waits for the engine.
    await resolveCustomModelRunContext('codex', 'a', undefined, true, { besideSession: true });
    expect(connectionDriftAdmission('a')).toMatchObject({ result: 'channel-lost' });
    expect(connectionDriftAdmission('a')).toBeNull();
    // The restart records the new route: a later save that keeps it asks for nothing.
    await resolveCustomModelLaunch('codex', 'a');
    await edit('openai-chat-completions', upstreams[0]!);
    expect(connectionDriftAdmission('a')).toBeNull();
  } finally { for (const upstream of upstreams) { upstream.closeAllConnections(); upstream.close(); } }
});
it('an address that turns tool search off restarts the engine started with it on', async () => {
  const preset = providerPresets.find(({ endpoints }) => endpoints.some(({ supportsToolSearch }) => supportsToolSearch))!;
  const { protocol, baseUrl } = preset.endpoints.find(({ supportsToolSearch }) => supportsToolSearch)!;
  const save = (address: string, id?: string) => saveCustomModel({ ...(id ? { id } : { apiKey: 'fixture-secret' }),
    name: 'Provider', preset: preset.id, endpoints: [{ protocol, baseUrl: address }], models: [{ id: 'm' }] });
  const connection = await save(baseUrl);
  session('a', 'claude', customModelOptionId({ connectionId: connection.id, modelId: 'm' }));
  await expect(resolveCustomModelLaunch('claude', 'a')).resolves.toMatchObject({ supportsToolSearch: true });
  await save('https://proxy.test', connection.id);
  expect(connectionDriftAdmission('a')).toMatchObject({ result: 'channel-lost' });
  await expect(resolveCustomModelLaunch('claude', 'a')).resolves.toMatchObject({ supportsToolSearch: false });
});
it('a removed connection restarts the session: the new start says where to go, or runs the model picked since', async () => {
  const save = (name: string) => saveCustomModel({ name, apiKey: 'fixture-secret', preset: null, endpoints, models: [{ id: 'm' }] });
  const [gone, kept] = [await save('Gone'), await save('Kept')];
  const option = (connectionId: string) => customModelOptionId({ connectionId, modelId: 'm' });
  for (const id of ['stayed', 'switched']) { session(id, 'codex', option(gone.id)); await resolveCustomModelLaunch('codex', id); }
  const row = state.fixture!.db.select().from(sessions).where(eq(sessions.id, 'switched')).get()!;
  state.fixture!.db.update(sessions).set({ config: { ...row.config, model: option(kept.id) } as typeof row.config }).where(eq(sessions.id, 'switched')).run();
  await removeCustomModel(gone.id);
  for (const id of ['stayed', 'switched']) expect(connectionDriftAdmission(id)).toMatchObject({ result: 'channel-lost' });
  await expect(resolveCustomModelLaunch('codex', 'stayed')).rejects.toThrow(/this connection was deleted.*gugu-models:connection-removed/);
  await expect(resolveCustomModelLaunch('codex', 'switched')).resolves.toMatchObject({ connectionId: kept.id });
  for (const id of ['stayed', 'switched']) expect(connectionDriftAdmission(id)).toBeNull();
});
it('a save or removal made while an engine is starting is noticed by the next message', async () => {
  // A model of its own per case: catalog facts are kept for a moment, and a start that finds them is not held.
  const edited = (model: string, protocol: 'openai-responses' | 'openai-chat-completions', id?: string) => saveCustomModel({ ...(id ? { id } : { apiKey: 'fixture-secret' }),
    name: 'Provider', preset: null, endpoints: [{ protocol, baseUrl: 'https://provider.test/v1' }], models: [{ id: model }] });
  const changes = { saved: (model: string, id: string) => edited(model, 'openai-chat-completions', id), removed: (_model: string, id: string) => removeCustomModel(id) };
  try {
    for (const [name, change] of Object.entries(changes)) {
      setCustomModelEffortResolver(null); // Saved without a catalog, so the start is the first to read it.
      const model = `held-${name}`, connection = await edited(model, 'openai-responses');
      session(name, 'codex', customModelOptionId({ connectionId: connection.id, modelId: model }));
      // Holds the start after it read the connection, as a slow model catalog does.
      const read = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      let held = false;
      setCustomModelEffortResolver(async () => { if (!held) { held = true; read.resolve(); await release.promise; } return new Map(); });
      const start = resolveCustomModelLaunch('codex', name);
      await read.promise;
      await change(model, connection.id);
      release.resolve();
      expect((await start)!.converted).toBeUndefined();
      expect(connectionDriftAdmission(name)).toMatchObject({ result: 'channel-lost' });
    }
  } finally { setCustomModelEffortResolver(null); }
});
it('sends Codex’s compaction with the previous model to the model the session is on now, direct or converted', async () => {
  const received: { model: string; ids: (string | undefined)[] }[] = [];
  const upstream = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; }).on('end', () => {
      const { model, input } = JSON.parse(body) as { model: string; input?: { id?: string }[] };
      received.push({ model, ids: (input ?? []).map(({ id }) => id) });
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;
    const save = (protocol: 'openai-responses' | 'openai-chat-completions', model: string) =>
      saveCustomModel({ name: model, apiKey: 'fixture-secret', preset: null, endpoints: [{ protocol, baseUrl }], models: [{ id: model }, { id: `${model}-large` }] });
    const [direct, converted] = [await save('openai-responses', 'gpt-5.5'), await save('openai-chat-completions', 'relay-chat')];
    session('a', 'codex', customModelOptionId({ connectionId: direct.id, modelId: 'gpt-5.5' }));
    state.fixture!.db.update(sessions).set({ providerSessionId: 'thread-a' }).where(eq(sessions.id, 'a')).run();
    await recordSessionPlatformModel('a', null);
    const label = (reason?: string) => JSON.stringify({ thread_id: 'thread-a', thread_source: 'user', ...(reason ? { compaction: { reason } } : {}) });
    const send = (url: string, key: string, model: string, reason?: string) => fetch(url, { method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'x-codex-turn-metadata': label(reason) },
      body: JSON.stringify({ model, store: false, input: [{ type: 'message', role: 'assistant', id: 'item_1' }] }) }).then((response) => response.text());

    const launch = (await resolveCustomModelLaunch('codex', 'a'))!;
    await send(`${launch.endpoint}/responses`, launch.apiKey, 'glm-5.3-flash', 'comp_hash_changed');
    // The previous model is on this connection too: it compacts its own history.
    await send(`${launch.endpoint}/responses`, launch.apiKey, 'gpt-5.5-large', 'model_downshift');
    // Codex's own side models and every ordinary turn keep the name they came with.
    await send(`${launch.endpoint}/responses`, launch.apiKey, 'codex-auto-review');
    // Now on the converted connection: the converter calls the forwarder with the shared key, so the thread names the session.
    const row = state.fixture!.db.select().from(sessions).where(eq(sessions.id, 'a')).get()!;
    state.fixture!.db.update(sessions).set({ config: { ...row.config, model: customModelOptionId({ connectionId: converted.id, modelId: 'relay-chat' }) } as typeof row.config })
      .where(eq(sessions.id, 'a')).run();
    const shared = (await resolveCustomModelLaunch('codex', 'a'))!.apiKey;
    const route = launch.endpoint.replace(`${direct.id}/openai-responses`, `${converted.id}/openai-chat-completions`);
    await send(`${route}/chat/completions`, shared, 'gpt-5.5', 'model_downshift');
    expect(received).toEqual([
      { model: 'gpt-5.5', ids: [undefined] },
      { model: 'gpt-5.5-large', ids: [undefined] },
      { model: 'codex-auto-review', ids: [undefined] },
      { model: 'relay-chat', ids: ['item_1'] },
    ]);
  } finally { upstream.closeAllConnections(); upstream.close(); }
});
it('records Fast for a custom model on any harness, and still refuses it for a harness model that has none', async () => {
  const record = await saveCustomModel({ name: 'Provider', apiKey: 'fixture-secret', preset: null, endpoints, models: [{ id: 'm', fast: true }] });
  session('custom', 'opencode', customModelOptionId({ connectionId: record.id, modelId: 'm' }));
  session('native', 'opencode', 'some-model');
  for (const id of ['custom', 'native']) await recordSessionPlatformModel(id, null);
  await recordLiveSessionSetting('custom', { dimension: 'fast', value: true });
  expect(state.fixture!.db.select().from(sessions).where(eq(sessions.id, 'custom')).get()!.config).toMatchObject({ fastMode: true });
  await expect(recordLiveSessionSetting('native', { dimension: 'fast', value: true })).rejects.toThrow('Fast is unavailable for this agent type');
});
it('migration reuses credential references, restores the original official endpoint, preserves models and is idempotent after downgrade strips the marker', async () => {
  const old = await legacy('dsh');
  session('existing', 'dsh', 'old-model', old.accountId);
  session('default', 'dsh');
  session('platform', 'dsh');
  state.fixture!.db.insert(kv).values({ key: 'sessionpage-platform-model:platform', value: JSON.stringify({ platformModel: { modelId: 'paid-model' } }) }).run();
  state.fixture!.db.insert(automations).values({ id: 'auto', name: 'Auto', createdAt: 1, updatedAt: 1, agentConfig: { provider: 'dsh', prompt: 'hello', autoApprove: false, model: 'scheduled-model' } }).run();
  state.fixture!.db.insert(appSettings).values({ key: 'newSessionMemory', value: JSON.stringify({ lastStarted: { provider: 'dsh', model: 'remembered-model', providerChosenByUser: true } }) }).run();
  migrateCustomModels(state.fixture!.db, new Set(['kilocode', 'mimocode']), new Map());
  const migrated = state.fixture!.db.select().from(providerAccounts).where(eq(providerAccounts.providerId, 'models:custom')).get()!;
  expect(migrated.credentialRef).toBe(old.credentialRef);
  expect(migrated.meta?.customModel).toMatchObject({ endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://api.deepseek.com/anthropic' }], models: [] });
  const read = (id: string) => state.fixture!.db.select().from(sessions).where(eq(sessions.id, id)).get()!.config!.model;
  expect(customModelRefFromOption(read('existing'))).toMatchObject({ connectionId: migrated.accountId, modelId: 'old-model' });
  expect(customModelRefFromOption(read('default'))).toEqual({ kind: 'custom', connectionId: migrated.accountId });
  expect(read('platform')).toBeUndefined();
  expect(customModelRefFromOption(state.fixture!.db.select().from(automations).get()!.agentConfig?.model)?.modelId).toBe('scheduled-model');
  expect(JSON.parse(state.fixture!.db.select().from(appSettings).get()!.value).lastStarted.model).toBe(customModelOptionId({ connectionId: migrated.accountId, modelId: 'remembered-model' }));
  state.fixture!.db.update(providerAccounts).set({ meta: old.meta }).where(eq(providerAccounts.accountId, old.accountId)).run();
  migrateCustomModels(state.fixture!.db, new Set(['kilocode', 'mimocode']), new Map());
  expect(state.fixture!.db.select().from(providerAccounts).where(eq(providerAccounts.providerId, 'models:custom')).all()).toHaveLength(1);
  expect(state.fixture!.secretStore.secrets.size).toBe(1);
});
it('the harness default is no upstream model: it migrates to the CLI default, and 0.3.8 records holding it are repaired', async () => {
  const claudeDefault = new Map([['claude', 'default']]);
  const old = await legacy('claude');
  session('picked-default', 'claude', 'default', old.accountId);
  session('picked-opus', 'claude', 'opus[1m]', old.accountId);
  state.fixture!.db.insert(appSettings).values({ key: 'newSessionMemory', value: JSON.stringify({ lastStarted: { provider: 'claude', model: 'default', providerChosenByUser: true } }) }).run();
  const read = (id: string) => state.fixture!.db.select().from(sessions).where(eq(sessions.id, id)).get()!.config!.model;
  const lastStarted = () => JSON.parse(state.fixture!.db.select().from(appSettings).get()!.value).lastStarted.model;
  migrateCustomModels(state.fixture!.db, new Set(), claudeDefault);
  const id = state.fixture!.db.select().from(providerAccounts).where(eq(providerAccounts.providerId, 'models:custom')).get()!.accountId;
  const cliDefault = customModelOptionId({ connectionId: id });
  expect([read('picked-default'), read('picked-opus'), lastStarted()]).toEqual([cliDefault, customModelOptionId({ connectionId: id, modelId: 'opus[1m]' }), cliDefault]);

  // What 0.3.8 wrote: the sentinel kept as a model of the migrated connection.
  const misread = customModelOptionId({ connectionId: id, modelId: 'default' });
  session('from-038', 'claude', misread);
  state.fixture!.db.insert(automations).values({ id: 'auto', name: 'Auto', createdAt: 1, updatedAt: 1, agentConfig: { provider: 'claude', prompt: 'hello', autoApprove: false, model: misread } }).run();
  state.fixture!.db.update(appSettings).set({ value: JSON.stringify({ lastPicked: 'claude', lastStarted: { provider: 'claude', model: misread } }) }).run();
  migrateCustomModels(state.fixture!.db, new Set(), claudeDefault);
  expect([read('from-038'), state.fixture!.db.select().from(automations).get()!.agentConfig?.model, lastStarted()]).toEqual([cliDefault, cliDefault, cliDefault]);
  expect(JSON.parse(state.fixture!.db.select().from(appSettings).get()!.value).lastPicked).toBe('claude');
  expect(read('picked-opus')).toBe(customModelOptionId({ connectionId: id, modelId: 'opus[1m]' }));
  expect(state.fixture!.db.select().from(providerAccounts).where(eq(providerAccounts.providerId, 'models:custom')).all()).toHaveLength(1);
});
it('migrates a Pi ACP model reported with a provider prefix to the upstream model ID', async () => {
  const old = await legacy('pi', ['family/model'], 'https://provider.test/v1');
  session('pi-source', 'pi', 'Existing provider/family/model', old.accountId);
  migrateCustomModels(state.fixture!.db, new Set(), new Map());
  const migrated = state.fixture!.db.select().from(providerAccounts)
    .where(eq(providerAccounts.providerId, 'models:custom')).get()!;
  expect(customModelRefFromOption(state.fixture!.db.select().from(sessions).get()!.config?.model)).toEqual({
    kind: 'custom', connectionId: migrated.accountId, modelId: 'family/model',
  });
});

it.each(['claude', 'codex', 'opencode'])('%s launch receives the selected model, never its storage encoding', async (provider) => {
  const record = await saveCustomModel({ name: 'Provider', apiKey: 'fixture-secret', preset: null, endpoints, models: [{ id: 'model:1' }] });
  const encoded = customModelOptionId({ connectionId: record.id, modelId: 'model:1' });
  session('launch', provider, encoded);
  const resolved = await resolveCustomModel(provider, 'launch');
  const context = await resolveCustomModelRunContext(provider, 'launch');
  expect(JSON.stringify(context)).not.toContain(encoded);
  expect(resolved?.models).toEqual(['model:1']);
  const fork = await resolveCustomModel(provider, 'runtime-fork', 'launch');
  expect(fork?.models).toEqual(['model:1']);
  expect(fork?.endpoint).toBe(resolved?.endpoint);
  if (provider === 'claude') expect(context.credentialEnv).toMatchObject({ ANTHROPIC_MODEL: 'model:1', ANTHROPIC_BASE_URL: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/) });
  expect(JSON.stringify(context)).not.toContain('fixture-secret');
  if (provider === 'codex') expect(context.extraArgs).toContain('model="model:1"');
});
it.each([['openai-chat-completions', '1'], ['openai-responses', undefined]] as const)(
  'a Codex launch on a %s connection says whether it goes through the format converter',
  async (protocol, converted) => {
    const record = await saveCustomModel({ name: 'Provider', apiKey: 'fixture-secret', preset: null,
      endpoints: [{ protocol, baseUrl: 'https://provider.test/v1' }], models: [{ id: 'gpt-6-luna' }] });
    session('converter', 'codex', customModelOptionId({ connectionId: record.id, modelId: 'gpt-6-luna' }));
    const context = await resolveCustomModelRunContext('codex', 'converter', undefined, true);
    expect(context.credentialEnv?.GUGU_CODEX_CONVERTED_CONNECTION).toBe(converted);
  });
it('Antigravity chat sessions assert the selected model by its gateway id; the gateway environment alone does not choose', async () => {
  // agy lists the gateway's whole catalog and runs its first entry (agy 1.5.24: "Setting default model override: <first>"),
  // so the second model of a relay must be asserted on the chat leg, by the gateway's own id.
  const record = await saveCustomModel({ name: 'Relay', apiKey: 'fixture-secret', preset: null,
    endpoints: [{ protocol: 'gemini-generate-content', baseUrl: 'https://relay.test' }], models: [{ id: 'model-alpha' }, { id: 'model-beta' }] });
  session('relay', 'antigravity', customModelOptionId({ connectionId: record.id, modelId: 'model-beta' }));
  const chat = await resolveCustomModelRunContext('antigravity', 'relay', undefined, true);
  expect(chat.customModel).toMatchObject({ model: 'model-beta', runtimeOption: 'model-beta' });
  expect(chat.credentialEnv).toMatchObject({ AGY_LLM_GATEWAY_MODELS: 'model-beta' });
  const terminal = await resolveCustomModelRunContext('antigravity', 'relay');
  expect(terminal.customModel).not.toHaveProperty('runtimeOption');
});
it.each(['claude', 'codex', 'dsh'])('%s empty migrated records run with CLI defaults', async (provider) => {
  const old = await legacy(provider);
  session('default', provider, undefined, old.accountId);
  const [record] = await listCustomModels();
  expect((await resolveCustomModel(provider, 'default'))?.models).toEqual([]);
  const context = await resolveCustomModelRunContext(provider, 'default');
  expect(context.credentialEnv).not.toHaveProperty('ANTHROPIC_MODEL');
  expect(context.extraArgs ?? []).not.toContain('model=');
  if (provider === 'codex') {
    session('no-model', 'opencode', customModelOptionId({ connectionId: record!.id }));
    await expect(resolveCustomModel('opencode', 'no-model')).rejects.toThrow('no-model');
  }
  expect(saveCustomModelSchema.safeParse({ name: 'New', apiKey: 'k', preset: null, endpoints, models: [] }).success).toBe(false);
});
it('missing local credentials remain visible and fail on the running device', async () => {
  const record = await saveCustomModel({ name: 'Provider', apiKey: 'fixture-secret', preset: null, endpoints, models: [{ id: 'm' }] });
  state.fixture!.secretStore.secrets.clear();
  expect(await listCustomModels()).toMatchObject([{ id: record.id, keySaved: false }]);
  session('missing-key', 'codex', customModelOptionId({ connectionId: record.id, modelId: 'm' }));
  await expect(resolveCustomModel('codex', 'missing-key')).rejects.toThrow('missing-key');
});
it('runs a model with no input limit set on the window its provider lists, and a set limit still wins', async () => {
  const record = await saveCustomModel({ name: 'Provider', apiKey: 'fixture-secret', preset: null, endpoints, models: [{ id: 'listed' }, { id: 'declared', contextWindow: 64_000 }, { id: 'unstated' }] });
  stubTransport(vi.fn(async () => Response.json({ data: [{ id: 'listed', context_window: 1_048_576, max_output_tokens: 393_216 }, { id: 'declared', context_length: 256_000 },
    { id: 'input-only', max_input_tokens: 200_000, context_window: 232_000 }, { id: 'small', context_length: 8_192 }, { id: 'unstated' }] })));
  // A window that counts output leaves room for the answer; an input limit is taken as stated.
  const windows = { listed: 1_016_576, declared: 224_000, 'input-only': 200_000, small: 6_144 };
  expect(await testCustomModel({ connectionId: record.id })).toMatchObject({ kind: 'listed', windows });
  // Kept with the connection for the form's placeholder; the saved models stay as the person set them.
  expect(await storedCustomModel(record.id)).toMatchObject({ catalogWindows: windows, models: [{ id: 'listed' }, { id: 'declared', contextWindow: 64_000 }, { id: 'unstated' }] });
  expect((await storedCustomModel(record.id))?.models[0]).not.toHaveProperty('contextWindow');
  for (const [id, window] of [['listed', 1_016_576], ['declared', 64_000], ['unstated', undefined]] as const) {
    session(id, 'codex', customModelOptionId({ connectionId: record.id, modelId: id }));
    expect((await resolveCustomModel('codex', id))?.capabilities?.contextWindow).toBe(window);
  }
  // The list stops stating windows. A form opened before that still holds them, and saving it does not bring them back.
  stubTransport(vi.fn(async () => Response.json({ data: [{ id: 'listed' }, { id: 'declared' }, { id: 'unstated' }] })));
  await testCustomModel({ connectionId: record.id });
  await saveCustomModel({ id: record.id, name: 'Provider', preset: null, endpoints, models: [{ id: 'listed' }], catalogWindows: windows });
  expect((await storedCustomModel(record.id))?.catalogWindows).toBeUndefined();
});
it('tests an edited address using its saved key only in the host request', async () => {
  const record = await saveCustomModel({ name: 'Provider', apiKey: 'fixture-secret', preset: null, endpoints, models: [{ id: 'm' }] });
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }] }));
  stubTransport(fetcher);
  expect(await testCustomModel({ connectionId: record.id, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://edited.test/v1' }] })).toEqual({ kind: 'listed', models: ['a', 'b'] });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe('https://edited.test/v1/models');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-secret');
  // Inspect the 3xx status for a specific diagnosis, without following it or forwarding the saved key.
  expect(init?.redirect).toBe('manual');
});

it('remembers nonempty catalogs without enabling them, and clears them when the source changes', async () => {
  const baseUrl = 'https://provider.test/v1';
  const initial = { name: 'Provider', preset: null, endpoints, models: [{ id: 'enabled' }] };
  const { id } = await saveCustomModel({ ...initial, apiKey: 'fixture-secret', catalogModels: ['first'] });
  const read = () => storedCustomModel(id);
  const probe = (url = baseUrl) => detectCustomModelProtocols({ baseUrl: url, connectionId: id, listOnly: true });

  stubTransport(async () => Response.json({ data: [] }));
  await probe();
  expect((await read())?.catalogModels).toEqual(['first']);

  stubTransport(async () => Response.json({ data: [{ id: 'new-list' }] }));
  await probe('https://another.test/v1');
  expect((await read())?.catalogModels).toEqual(['first']);
  await probe();
  expect(await read()).toMatchObject({ catalogModels: ['new-list'], models: [{ id: 'enabled' }] });
  const renamed = await saveCustomModel({ ...initial, id, name: 'Renamed', catalogModels: ['first'] });
  expect(renamed.catalogModels).toEqual(['new-list']);
  const rotated = await saveCustomModel({ ...initial, id, apiKey: 'rotated-secret' });
  expect(rotated.catalogModels).toBeUndefined();
  await probe();
  expect((await read())?.catalogModels).toEqual(['new-list']);
  const edited = await saveCustomModel({ ...initial, id, apiUrl: 'https://another.test/v1' });
  expect(edited.catalogModels).toBeUndefined();
});

it('performs a model request only from an explicit test that names a model', async () => {
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => new Response(null, { status: init?.method === 'POST' ? 200 : 404 }));
  stubTransport(fetcher);
  const input = { apiKey: 'fixture-secret', endpoints: [{ protocol: 'anthropic-messages' as const, baseUrl: 'https://provider.test/anthropic' }] };
  expect(await testCustomModel(input)).toEqual({ kind: 'unlisted', reason: 'no-list' });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(await testCustomModel({ ...input, modelId: 'model-1' })).toEqual({ kind: 'connected' });
  const [url, init] = fetcher.mock.calls[2]!;
  expect(url).toBe('https://provider.test/anthropic/v1/messages');
  expect(new Headers(init?.headers).get('x-api-key')).toBe('fixture-secret');
  expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'model-1' });
});

// Volcengine Ark's coding plan lists the whole Ark catalogue and answers 404 UnsupportedModel for a model outside the plan.
it('an explicit test fails on a listed model the address then refuses, and keeps the list', async () => {
  const unsupported = '{"error":{"code":"UnsupportedModel","message":"The requested model does not support the coding plan feature.","param":"","type":""}}';
  const paths: string[] = [];
  stubTransport(async (url: string, init?: RequestInit) => {
    paths.push(new URL(url).pathname);
    if (init?.method !== 'POST') return Response.json({ data: [{ id: 'in-plan' }, { id: 'retired' }] });
    return JSON.parse(String(init.body)).model === 'in-plan' ? Response.json({}) : new Response(unsupported, { status: 404 });
  });
  const ark = providerPresets.find(({ id }) => id === 'ark-coding')!;
  const input = { apiKey: 'fixture-secret', endpoints: ark.endpoints.map(({ protocol, baseUrl }) => ({ protocol, baseUrl })) };
  expect(await testCustomModel({ ...input, modelId: 'retired' })).toEqual({ kind: 'model-refused', reason: 'model-not-found', models: ['in-plan', 'retired'] });
  expect(paths).toEqual(['/api/coding/v3/models', '/api/coding/v1/messages', '/api/coding/v3/chat/completions', '/api/coding/v3/responses']);
  expect(await testCustomModel({ ...input, modelId: 'in-plan' })).toEqual({ kind: 'listed', models: ['in-plan', 'retired'] });
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP listener');
  return `http://127.0.0.1:${address.port}`;
}

it.each([301, 302, 303, 307, 308].flatMap((status) => [
  { status, destination: 'same-origin' }, { status, destination: 'cross-origin' },
]))('reports HTTP $status to $destination without forwarding a saved key or making a fallback model request', async ({ status, destination }) => {
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) vi.stubEnv(name, '');
  vi.stubEnv('NO_PROXY', '*'); vi.stubEnv('no_proxy', '*');
  const record = await saveCustomModel({ name: 'Provider', apiKey: 'fixture-secret', preset: null, endpoints, models: [{ id: 'm' }] });
  const originalRequests: (string | undefined)[] = [];
  const redirectedRequests: (string | undefined)[] = [];
  let redirectUrl = '';
  const reply = (key: string | undefined) => { redirectedRequests.push(key); return JSON.stringify({ data: [{ id: 'redirected-model' }] }); };
  const other = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(reply(req.headers.authorization)); });
  const source = createServer((req, res) => {
    if (req.url === '/v1/models') {
      originalRequests.push(req.headers.authorization);
      res.writeHead(status, { location: redirectUrl }); res.end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(reply(req.headers.authorization));
    }
  });
  try {
    const otherUrl = await listen(other);
    const sourceUrl = await listen(source);
    redirectUrl = (destination === 'same-origin' ? sourceUrl : otherUrl) + '/redirect-target';
    const input = { connectionId: record.id, endpoints: [{ protocol: 'openai-responses' as const, baseUrl: sourceUrl + '/v1' }], modelId: 'm' };

    // Negative control: forcing automatic following reaches the target and, on the same origin, leaks the dummy saved key.
    const realFetch = globalThis.fetch;
    stubTransport((url, init) => realFetch(url, { ...init, redirect: 'follow' }));
    expect(await testCustomModel({ ...input, modelId: undefined })).toEqual({ kind: 'listed', models: ['redirected-model'] });
    expect(redirectedRequests).toEqual([destination === 'same-origin' ? 'Bearer fixture-secret' : undefined]);
    installEnvironmentFetch(createEnvironmentFetch());
    originalRequests.length = 0; redirectedRequests.length = 0;

    // Exercise the real saved-credential host path and the egress transport. Even same-origin redirects must remain unvisited.
    const result = await testCustomModel(input);
    expect(result).toEqual({ kind: 'unlisted', reason: 'redirect' });
    expect(originalRequests).toEqual(['Bearer fixture-secret']);
    expect(redirectedRequests).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('fixture-secret');
  } finally {
    for (const server of [source, other]) {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }
});
