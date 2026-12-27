import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';
import { providerAccounts, sessions } from '@main/db/schema';
import { customModelHarnessCapabilities, customModelOptionId } from '@gugu/session-core/models/custom-model';
import { guguReasonInText } from '@gugu/session-core/session-record/contract';
import { SecretUnreadableError } from '../../../../foundation/secrets/secret-unreadable';
import { installEnvironmentFetch } from '@gugu/core/shared/egress';
import { createEnvironmentFetch } from '../../../../foundation/egress/environment';
import { releaseCustomModelForwarders } from './custom-model-forwarder';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { shownCustomEffort } from '../../../../../src/session/renderer/features/sessions/session-config/effort-options';

const state = vi.hoisted(() => ({ fixture: null as RegistryFixture | null, cliNamesDeclared: true }));
// The installed CLI's model table is what decides whether it may be handed a declared-only level.
vi.mock('./installed-effort', async (importOriginal) => ({
  ...await importOriginal<typeof import('./installed-effort')>(),
  installedEffortCapability: async (_providerId: string, effort: object) =>
    state.cliNamesDeclared ? effort : { ...effort, declaredOnlyOptions: {} },
}));
vi.mock('@main/core/dependencies/dependency-managers', () => ({
  localDependencyManager: { get: () => ({ path: '/usr/bin/codex', version: '1.0.0' }), probe: vi.fn() },
}));
vi.mock('@main/db/client', () => ({ get db() { return state.fixture!.db; } }));
vi.mock('@main/core/provider-accounts/provider-account-registry-instance', () => ({ get providerAccountRegistry() { return state.fixture!.registry; } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));
// The host injects the login-shell snapshot; the user's own shell must not decide what these tests find.
vi.mock('@main/utils/userEnv', () => ({ loginShellEnv: () => null }));
const { listCustomModels, saveCustomModel, removeCustomModel, testCustomModel, detectCustomModelProtocols, resolveCustomModel, validateCustomModelSelection, dropRemovedConnectionKeys, customModelArmedEffort, resolveCustomModelLaunch } = await import('./custom-models');

const KEY = 'sk-live-0123456789abcdefWXYZ';
const ROTATED = 'sk-live-ffffffffffffffffQRST';
const ACME = 'https://acme.example.test/v1';
let home: string;

beforeEach(async () => {
  state.fixture = await openRegistryFixture('empty');
  state.fixture.sqlite.exec("INSERT INTO projects (id, name, path) VALUES ('project','Project','/repo')");
  home = await mkdtemp(join(tmpdir(), 'codex-home-'));
  vi.stubEnv('CODEX_HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', home);
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) vi.stubEnv(name, '');
  for (const name of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'ACME_API_KEY']) vi.stubEnv(name, '');
  // Only an explicit connection test may leave this fixture.
  installEnvironmentFetch(async () => { throw new TypeError('offline'); });
});
afterEach(async () => {
  releaseCustomModelForwarders(); state.fixture?.close(); state.fixture = null;
  installEnvironmentFetch(createEnvironmentFetch()); vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true });
});

const auth = (value: unknown) => writeFile(join(home, 'auth.json'), JSON.stringify(value));
const config = (text: string) => writeFile(join(home, 'config.toml'), text);
const acmeConfig = () => config(`model_provider = "acme"\nmodel = "acme-large"\n[model_providers.acme]\nname = "Acme Gateway"\nbase_url = "${ACME}"\nenv_key = "ACME_API_KEY"\n`);
const rows = () => state.fixture!.db.select().from(providerAccounts).where(eq(providerAccounts.providerId, 'models:custom')).all();
const allRows = () => state.fixture!.db.select().from(providerAccounts).all();
const named = async (name: string) => (await listCustomModels()).find(connection => connection.name === name)!;
function session(id: string, provider: string, model: string) {
  state.fixture!.db.insert(sessions).values({ id, projectId: 'project', provider, runtime: 'acp', config: { version: '1', type: 'acp', model } }).run();
}
async function twoFound() {
  await auth({ auth_mode: 'apikey', OPENAI_API_KEY: KEY });
  await acmeConfig();
  vi.stubEnv('ACME_API_KEY', ROTATED);
}

it('only previews local model configurations until the person confirms, without storing keys or contacting addresses', async () => {
  await twoFound();
  const fetch = vi.fn(async () => { throw new TypeError('must not contact the relay'); });
  installEnvironmentFetch(fetch);
  const first = await listCustomModels();
  expect(await listCustomModels()).toEqual(first);
  expect(first).toHaveLength(2);
  expect(first.every(connection => 'pendingImport' in connection && connection.pendingImport === true && !connection.keySaved)).toBe(true);
  expect(first.every(connection => !connection.managedNativeHarnesses?.length)).toBe(true);
  expect(rows()).toEqual([]);
  expect(state.fixture!.secretStore.secrets.size).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
});

it('cannot materialize an unconfirmed candidate through session validation', async () => {
  await twoFound();
  const candidate = await named('Acme Gateway');
  await expect(validateCustomModelSelection('codex', { kind: 'custom', connectionId: candidate.id, modelId: 'acme-large' })).rejects.toThrow(/confirm/i);
  expect(rows()).toEqual([]);
  expect(state.fixture!.secretStore.secrets.size).toBe(0);
});

it('only explicit confirmation saves a candidate under its original identity', async () => {
  await twoFound();
  const candidate = await named('Acme Gateway');
  const saved = await saveCustomModel({ id: candidate.id, name: candidate.name, apiUrl: ACME,
    preset: candidate.preset, endpoints: candidate.endpoints, models: candidate.models });
  expect(saved).toMatchObject({ id: candidate.id, keySaved: true, confirmedAt: expect.any(Number) });
  expect('pendingImport' in saved && saved.pendingImport).not.toBe(true);
  expect(rows()).toHaveLength(1);
  expect([...state.fixture!.secretStore.secrets.values()]).toEqual([ROTATED]);
});

it('ignores an unconfirmed candidate without storing its secret or probing its address', async () => {
  await twoFound();
  const candidate = await named('Acme Gateway');
  const fetch = vi.fn(async () => { throw new TypeError('must not contact the relay'); });
  installEnvironmentFetch(fetch);
  await removeCustomModel(candidate.id);
  expect((await listCustomModels()).some(connection => connection.id === candidate.id)).toBe(false);
  expect(state.fixture!.secretStore.secrets.size).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
});

async function confirm(connection: Awaited<ReturnType<typeof listCustomModels>>[number]) {
  return saveCustomModel({ id: connection.id, name: connection.name, preset: connection.preset,
    endpoints: connection.endpoints, models: connection.models, apiUrl: connection.apiUrl });
}
async function twoSaved() {
  await twoFound();
  for (const connection of await listCustomModels()) await confirm(connection);
}

it('exposes no keys in a discovered preview or its explicitly saved connection', async () => {
  await twoFound();
  for (const connection of await listCustomModels()) await confirm(connection);
  const first = await listCustomModels();
  expect(rows()).toHaveLength(2);
  expect(state.fixture!.secretStore.secrets.size).toBe(2);
  expect(JSON.stringify(first)).not.toContain(KEY);
  expect(JSON.stringify(first)).not.toContain(ROTATED);
});

it('recognises its own discovered connection at the same URL and key while preserving disabled models', async () => {
  const saved = await saveCustomModel({ name: 'My Acme', apiKey: ROTATED, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: ACME }], models: [{ id: 'mine' }], disabledModels: [{ id: 'acme-large', image: false }] });
  await twoFound();
  expect(await named('My Acme')).toMatchObject({ id: saved.id, models: [{ id: 'mine' }], disabledModels: [{ id: 'acme-large', image: false }], managedNativeHarnesses: ['codex'] });
  await expect(validateCustomModelSelection('codex', { kind: 'custom', connectionId: saved.id, modelId: 'acme-large' })).rejects.toThrow('Select a model');
});

it('keeps a discovered connection with another key at the same URL as its own configuration', async () => {
  const mine = await saveCustomModel({ name: 'My Acme', apiKey: KEY, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: ACME }], models: [{ id: 'mine' }] });
  await twoFound();
  const found = await confirm(await named('Acme Gateway'));
  expect(found).toMatchObject({ models: [{ id: 'acme-large' }], keyLast4: 'QRST' });
  expect(await named('My Acme')).toMatchObject({ id: mine.id, models: [{ id: 'mine' }], keyLast4: 'WXYZ' });
  expect(JSON.stringify(await listCustomModels())).not.toContain('keyConflict');
  await expect(validateCustomModelSelection('codex', { kind: 'custom', connectionId: found.id, modelId: 'acme-large' })).resolves.toMatchObject({ id: 'acme-large' });
});

it('adds a configuration at a discovered URL with a different key', async () => {
  await twoFound();
  const mine = await saveCustomModel({ name: 'Other Acme key', apiKey: KEY, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: ACME }], models: [{ id: 'mine' }] });
  expect(mine).toMatchObject({ models: [{ id: 'mine' }], keyLast4: 'WXYZ' });
  expect((await listCustomModels()).map(connection => connection.name).sort()).toEqual(['Acme Gateway', 'OpenAI', 'Other Acme key']);
});

const atAcme = { name: 'Acme', preset: null, endpoints: [{ protocol: 'openai-responses' as const, baseUrl: ACME }] };

it('keeps configurations at one URL with one key separate, saved together or one after another', async () => {
  const [a, b] = await Promise.all([
    saveCustomModel({ ...atAcme, apiKey: KEY, apiUrl: `${ACME}/`, models: [{ id: 'a' }] }),
    saveCustomModel({ ...atAcme, apiKey: KEY, apiUrl: ACME, models: [{ id: 'b', image: true }] }),
  ]);
  expect(b.id).not.toBe(a.id);
  expect(a.models).toEqual([{ id: 'a' }]);
  expect(b.models).toEqual([{ id: 'b', image: true }]);
  const rotated = await saveCustomModel({ ...atAcme, apiKey: ROTATED, models: [{ id: 'c' }] });
  expect(rotated.keyLast4).toBe('QRST');
  expect(rows()).toHaveLength(3);
  expect((await listCustomModels()).map(connection => connection.models.map(model => model.id).join())).toEqual(['a', 'b', 'c']);
});

it('edits one of two configurations at the same URL and key without touching the other, and never merges them later', async () => {
  const first = await saveCustomModel({ ...atAcme, apiKey: KEY, models: [{ id: 'shared', image: false }] });
  const second = await saveCustomModel({ ...atAcme, apiKey: KEY, models: [{ id: 'shared', image: true }] });
  await saveCustomModel({ ...atAcme, id: first.id, models: [{ id: 'shared', image: false }, { id: 'extra' }] });
  for (let pass = 0; pass < 2; pass++) {
    const listed = await listCustomModels();
    expect(listed.map(connection => connection.id)).toEqual([first.id, second.id]);
    expect(listed[0]).toMatchObject({ models: [{ id: 'shared', image: false }, { id: 'extra' }], keyLast4: 'WXYZ' });
    expect(listed[1]).toMatchObject({ models: [{ id: 'shared', image: true }], keyLast4: 'WXYZ' });
  }
  session('on-second', 'codex', customModelOptionId({ connectionId: second.id, modelId: 'shared' }));
  expect((await resolveCustomModel('codex', 'on-second'))?.models[0]).toBe('shared');
  expect(rows().every(row => !row.meta?.customModel?.mergedInto)).toBe(true);
});

async function legacy(id: string, key: string, model: string, mergedInto?: string) {
  await state.fixture!.registry.upsertAccount({ providerId: 'models:custom', accountId: id, secret: key,
    meta: { displayName: 'Acme', customModel: { preset: null, endpoints: atAcme.endpoints, models: [{ id: model }], ...(mergedInto ? { mergedInto } : {}) } } });
}

it('leaves earlier configurations at one URL apart, with the same key or another', async () => {
  const firstId = '10000000-0000-4000-8000-000000000001';
  const secondId = '10000000-0000-4000-8000-000000000002';
  const thirdId = '10000000-0000-4000-8000-000000000003';
  await legacy(firstId, KEY, 'a');
  await legacy(secondId, KEY, 'b');
  await legacy(thirdId, ROTATED, 'c');
  session('old-a', 'codex', customModelOptionId({ connectionId: firstId, modelId: 'a' }));
  session('old-b', 'codex', customModelOptionId({ connectionId: secondId, modelId: 'b' }));
  expect((await listCustomModels()).map(connection => [connection.id, connection.models.map(model => model.id)])).toEqual([[firstId, ['a']], [secondId, ['b']], [thirdId, ['c']]]);
  expect((await resolveCustomModel('codex', 'old-a'))?.models[0]).toBe('a');
  expect((await resolveCustomModel('codex', 'old-b'))?.models[0]).toBe('b');
  const added = await saveCustomModel({ ...atAcme, apiKey: KEY, models: [{ id: 'd' }] });
  expect(await listCustomModels()).toHaveLength(4);
  expect(added.models).toEqual([{ id: 'd' }]);
});

it('still resolves a session bound to a row an earlier version merged away, without splitting it back', async () => {
  const winnerId = '10000000-0000-4000-8000-000000000001';
  const aliasId = '10000000-0000-4000-8000-000000000002';
  await legacy(winnerId, KEY, 'a');
  await legacy(aliasId, KEY, 'b', winnerId);
  await state.fixture!.registry.retireAccount('models:custom', aliasId, (await state.fixture!.registry.getAccount('models:custom', aliasId))!.meta!);
  session('old-b', 'codex', customModelOptionId({ connectionId: aliasId, modelId: 'b' }));
  expect((await listCustomModels()).map(connection => connection.id)).toEqual([winnerId]);
  const resolved = await resolveCustomModel('codex', 'old-b');
  expect(resolved?.models[0]).toBe('b');
  await expect(saveCustomModel({ ...atAcme, id: winnerId, apiUrl: 'https://acme.example.test/other', endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://acme.example.test/other' }], models: [{ id: 'a' }] }))
    .rejects.toThrow('Existing sessions still use this address');
});

it('removing a discovered connection keeps it removed on every later scan and keeps its row for bound sessions', async () => {
  await twoSaved();
  const acme = await named('Acme Gateway');
  await removeCustomModel(acme.id);
  for (let index = 0; index < 3; index += 1) expect((await listCustomModels()).map(connection => connection.name)).toEqual(['OpenAI']);
  expect(rows()).toHaveLength(2);
  expect(rows().find(row => row.accountId === acme.id)!.meta?.customModel).toMatchObject({ removed: true, discovery: { source: 'codex-provider' } });
});

it('removing a connection drops its key from encrypted storage, saved by hand or first used from a discovery, and bound sessions stop at unavailable', async () => {
  await twoSaved();
  const manual = await saveCustomModel({ name: 'By hand', preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://hand.example.test/v1' }], models: [{ id: 'm' }], apiKey: 'sk-live-handhandhandhandhand' });
  const acme = await named('Acme Gateway');
  await saveCustomModel({ id: acme.id, name: acme.name, preset: null, endpoints: acme.endpoints, models: [{ id: 'acme-large' }] });
  expect(state.fixture!.secretStore.secrets.size).toBe(3);
  session('bound', 'codex', customModelOptionId({ connectionId: manual.id, modelId: 'm' }));
  await removeCustomModel(manual.id);
  await removeCustomModel(acme.id);
  expect([...state.fixture!.secretStore.secrets.values()]).toEqual([KEY]);
  expect(rows().filter(row => row.meta?.customModel?.removed)).toHaveLength(2);
  await expect(resolveCustomModel('codex', 'bound')).rejects.toThrow('Custom model unavailable');
});

const OPENAI = 'https://api.openai.com/v1';
const names = async () => (await listCustomModels()).map(connection => connection.name).sort();

it('a connection saved by hand and removed does not make the same key on this machine come back, though its key is gone', async () => {
  await twoFound();
  const mine = await saveCustomModel({ name: 'OpenAI', apiKey: KEY, preset: 'openai', endpoints: [{ protocol: 'openai-responses', baseUrl: OPENAI }], models: [{ id: 'm' }] });
  expect(await names()).toEqual(['Acme Gateway', 'OpenAI']);
  await removeCustomModel(mine.id);
  expect([...state.fixture!.secretStore.secrets.values()]).toEqual([]);
  for (let index = 0; index < 2; index += 1) expect(await names()).toEqual(['Acme Gateway']);
  expect(JSON.stringify(rows()[0]!.meta)).not.toContain(KEY);
});

it('a connection removed by an earlier build loses its key at startup and still does not come back', async () => {
  await twoFound();
  await state.fixture!.registry.upsertAccount({
    providerId: 'models:custom', accountId: 'earlier', secret: KEY,
    meta: { displayName: 'Earlier', customModel: { preset: 'openai', endpoints: [{ protocol: 'openai-responses', baseUrl: OPENAI }], models: [{ id: 'm' }], removed: true } },
  });
  expect(await names()).toEqual(['Acme Gateway']);
  await dropRemovedConnectionKeys();
  expect([...state.fixture!.secretStore.secrets.values()]).toEqual([]);
  expect(await names()).toEqual(['Acme Gateway']);
  const before = rows()[0]!.updatedAt;
  await dropRemovedConnectionKeys();
  expect(rows()[0]!.updatedAt).toBe(before);
  expect(JSON.stringify(rows()[0]!.meta)).not.toContain(KEY);
});

it('editing a discovered connection saves it as that connection and keeps its discovery identity', async () => {
  await twoSaved();
  const acme = await named('Acme Gateway');
  const saved = await saveCustomModel({ id: acme.id, name: 'Acme renamed', preset: null, endpoints: acme.endpoints, models: [{ id: 'picked' }] });
  expect(saved).toMatchObject({ id: acme.id, name: 'Acme renamed', models: [{ id: 'picked' }], keySaved: true });
  const list = await listCustomModels();
  expect(list.map(connection => connection.name).sort()).toEqual(['Acme renamed', 'OpenAI']);
  expect(rows()).toHaveLength(2);
  expect(rows().find(row => row.accountId === acme.id)!.meta?.customModel?.discovery).toMatchObject({ source: 'codex-provider', keyLast4: 'QRST' });
});

it('only explicit testing detects additional protocols of a discovered address', async () => {
  await acmeConfig();
  vi.stubEnv('ACME_API_KEY', 'sk-live-probedprobedprobedPRBD');
  installEnvironmentFetch(async (_env, url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/models') return Response.json({ data: [{ id: 'acme-large' }] });
    return new Response('{}', { status: path === '/v1/messages' || path === '/v1/responses' ? 200 : 404 });
  });
  const candidate = await named('Acme Gateway');
  expect(candidate.endpoints).toEqual([{ protocol: 'openai-responses', baseUrl: ACME }]);
  expect((await detectCustomModelProtocols({ connectionId: candidate.id, baseUrl: ACME })).endpoints).toEqual([
    { protocol: 'anthropic-messages', baseUrl: 'https://acme.example.test' },
    { protocol: 'openai-responses', baseUrl: ACME },
  ]);
});

it('testing an imported connection uses its key only in the host request', async () => {
  await twoFound();
  const acme = await named('Acme Gateway');
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ data: [{ id: 'acme-large' }] }));
  // The connection test leaves through the egress in the agent's environment.
  installEnvironmentFetch((_env, url, init) => fetcher(String(url), init));
  expect(await testCustomModel({ connectionId: acme.id })).toEqual({ kind: 'listed', models: ['acme-large'] });
  expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('authorization')).toBe(`Bearer ${ROTATED}`);
});

it('an imported connection stays after its source disappears', async () => {
  await twoSaved();
  const acme = await named('Acme Gateway');
  await validateCustomModelSelection('codex', { kind: 'custom', connectionId: acme.id, modelId: 'acme-large' });
  session('bound', 'codex', customModelOptionId({ connectionId: acme.id, modelId: 'acme-large' }));
  await rm(join(home, 'config.toml'));
  vi.stubEnv('ACME_API_KEY', '');
  expect((await listCustomModels()).map(connection => connection.name).sort()).toEqual(['Acme Gateway', 'OpenAI']);
  expect(rows()).toHaveLength(2);
  expect((await resolveCustomModel('codex', 'bound'))?.models[0]).toBe('acme-large');
});

it('does not touch any other connection list: no harness account rows, no default change', async () => {
  await twoSaved();
  await validateCustomModelSelection('codex', { kind: 'custom', connectionId: (await named('Acme Gateway')).id, modelId: 'acme-large' });
  expect(allRows().filter(row => row.providerId !== 'models:custom')).toEqual([]);
});

it('an unreadable or broken source does not take the existing connections out of the list', async () => {
  const saved = await saveCustomModel({ name: 'Mine', apiKey: KEY, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://mine.example.test/v1' }], models: [{ id: 'm' }] });
  await config('not = = toml');
  expect((await listCustomModels()).map(connection => connection.id)).toEqual([saved.id]);
});


it('imports a directly configured Claude API key and explicit model', async () => {
  await writeFile(join(home, 'settings.json'), JSON.stringify({ env: {
    ANTHROPIC_BASE_URL: 'https://claude-relay.example.test', ANTHROPIC_API_KEY: KEY, ANTHROPIC_MODEL: 'claude-model',
  } }));
  expect(await listCustomModels()).toEqual([expect.objectContaining({ name: 'claude-relay.example.test',
    pendingImport: true, models: [{ id: 'claude-model' }], keySaved: false })]);
});


it('editing a configuration keeps its routes and declared Fast capability; a new one at the address starts its own', async () => {
  const route = { id: '10000000-0000-4000-8000-000000000010', incoming: 'anthropic-messages', outgoing: 'openai-responses' } as const;
  const first = await saveCustomModel({ ...atAcme, apiKey: KEY, routes: [route], models: [{ id: 'a', fast: true }] });
  const edited = await saveCustomModel({ ...atAcme, id: first.id, models: [{ id: 'a', fast: true }, { id: 'b' }] });
  expect(edited).toMatchObject({ id: first.id, routes: [route], models: [{ id: 'a', fast: true }, { id: 'b' }] });
  const other = await saveCustomModel({ ...atAcme, apiKey: KEY, models: [{ id: 'b' }] });
  expect(other.id).not.toBe(first.id);
  expect(other.routes).toBeUndefined();
  const cleared = await saveCustomModel({ ...atAcme, id: first.id, routes: [], models: edited.models });
  expect(cleared.routes).toEqual([]);
});

it('earlier configurations with the same key each keep their own protocol route', async () => {
  const routeA = { id: '10000000-0000-4000-8000-000000000011', incoming: 'anthropic-messages', outgoing: 'openai-responses', modelId: 'a' } as const;
  const routeB = { id: '10000000-0000-4000-8000-000000000012', incoming: 'gemini-generate-content', outgoing: 'openai-responses', modelId: 'b' } as const;
  for (const [id, model, route] of [
    ['10000000-0000-4000-8000-000000000001', 'a', routeA],
    ['10000000-0000-4000-8000-000000000002', 'b', routeB],
  ] as const) {
    await state.fixture!.registry.upsertAccount({ providerId: 'models:custom', accountId: id, secret: KEY,
      meta: { displayName: 'Acme', customModel: { preset: null, endpoints: atAcme.endpoints, models: [{ id: model }], routes: [route] } } });
  }
  expect((await listCustomModels()).map(connection => connection.routes)).toEqual([[routeA], [routeB]]);
});

it('a connection added anyway stays unverified until a save the address answers', async () => {
  const added = await saveCustomModel({ ...atAcme, apiKey: KEY, unverified: true, models: [{ id: 'a' }] });
  expect(added.unverified).toBe(true);
  // Switching a model off says nothing about the key: the mark stays.
  const toggled = await saveCustomModel({ ...atAcme, id: added.id, models: [{ id: 'b' }], disabledModels: [{ id: 'a' }] });
  expect(toggled.unverified).toBe(true);
  const checked = await saveCustomModel({ ...atAcme, id: added.id, unverified: false, models: [{ id: 'b' }] });
  expect(checked.unverified).toBeUndefined();
  expect((await listCustomModels()).find(({ id }) => id === added.id)?.unverified).toBeUndefined();
});

/** The keychain refuses this one stored key, as macOS does when it may not ask the user (-25308). */
function refuseKeyOf(credentialRef: string) {
  const store = state.fixture!.secretStore;
  const read = store.getSecret.bind(store);
  return vi.spyOn(store, 'getSecret').mockImplementation(async (key) => {
    if (key === credentialRef) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
    return read(key);
  });
}

it('lists a connection whose saved key this device cannot read as that connection’s state, the others as before (#4043)', async () => {
  const locked = await saveCustomModel({ name: 'Locked', apiKey: KEY, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: ACME }], models: [{ id: 'm' }] });
  const open = await saveCustomModel({ name: 'Open', apiKey: ROTATED, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://open.example.test/v1' }], models: [{ id: 'n' }] });
  refuseKeyOf(locked.credentialRef);
  const listed = await listCustomModels();
  const lockedView = listed.find(connection => connection.id === locked.id)!;
  expect(lockedView).toMatchObject({ keySaved: false, keyUnreadable: true });
  expect(lockedView).not.toHaveProperty('keyLast4');
  const openView = listed.find(connection => connection.id === open.id)!;
  expect(openView).toMatchObject({ keySaved: true, keyLast4: 'QRST' });
  expect(openView).not.toHaveProperty('keyUnreadable');
});

it('offers no discovered copy of a stored connection whose key cannot be read (#4043)', async () => {
  const mine = await saveCustomModel({ name: 'My Acme', apiKey: ROTATED, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: ACME }], models: [{ id: 'mine' }] });
  refuseKeyOf(mine.credentialRef);
  await twoFound();
  const listed = await listCustomModels();
  expect(listed.map(connection => connection.name)).not.toContain('Acme Gateway');
  expect(listed.find(connection => connection.id === mine.id)).toMatchObject({ keyUnreadable: true });
  expect(rows().filter(row => row.accountId !== mine.id).map(row => row.meta?.displayName)).not.toContain('Acme Gateway');
});

it('still lists when the connections found on this machine cannot be saved (#4043)', async () => {
  await twoFound();
  vi.spyOn(state.fixture!.secretStore, 'setSecret').mockRejectedValue(new Error('keychain refused'));
  const listed = await listCustomModels();
  expect(listed.map(connection => connection.name)).toEqual(expect.arrayContaining(['OpenAI', 'Acme Gateway']));
});

it('keeps legacy IDs, credentials, routes, defaults and session selections unchanged until explicit review', async () => {
  const id = '10000000-0000-4000-8000-000000000001';
  await legacy(id, KEY, 'a');
  session('old', 'codex', customModelOptionId({ connectionId: id, modelId: 'a' }));
  const row = (await state.fixture!.registry.getAccount('models:custom', id))!;
  const config = state.fixture!.db.select().from(sessions).all();
  const defaults = await state.fixture!.registry.getDefaultAccountId('models:custom');
  const old = (await listCustomModels())[0]!;
  expect(old.confirmedAt).toBeUndefined();
  expect(old.keySaved).toBe(true);
  await validateCustomModelSelection('codex', { kind: 'custom', connectionId: id, modelId: 'a' });
  expect((await resolveCustomModel('codex', 'old'))?.models).toEqual(['a']);
  expect(await state.fixture!.registry.getAccount('models:custom', id)).toEqual(row);
  const reviewed = await confirm(old);
  expect(reviewed).toMatchObject({ id, credentialRef: row.credentialRef, endpoints: old.endpoints, models: old.models, confirmedAt: expect.any(Number) });
  expect(await state.fixture!.registry.getDefaultAccountId('models:custom')).toBe(defaults);
  expect(state.fixture!.db.select().from(sessions).all()).toEqual(config);
  expect((await resolveCustomModel('codex', 'old'))?.models).toEqual(['a']);
  expect((await confirm(reviewed)).confirmedAt).toBe(reviewed.confirmedAt);
});

it('previews an explicitly configured provider with a missing environment key, without guessing or storing one', async () => {
  await acmeConfig();
  const found = await named('Acme Gateway');
  expect(found).toMatchObject({ pendingImport: true, keySaved: false, models: [{ id: 'acme-large' }], discovered: { keyAvailable: false } });
  expect(rows()).toEqual([]);
  expect(state.fixture!.secretStore.secrets.size).toBe(0);
});

it('confirms a missing-key candidate with a typed key and does not rediscover it when that environment key later appears', async () => {
  await acmeConfig();
  const found = await named('Acme Gateway');
  const saved = await saveCustomModel({ id: found.id, name: found.name, preset: found.preset, endpoints: found.endpoints, models: found.models, apiKey: KEY });
  vi.stubEnv('ACME_API_KEY', KEY);
  expect((await listCustomModels()).map(model => model.id)).toEqual([saved.id]);
});

it('refuses to start on a key that cannot be decrypted, by its reason, until the person types it again', async () => {
  const acme = { name: 'Acme', preset: null, endpoints: [{ protocol: 'openai-responses' as const, baseUrl: ACME }], models: [{ id: 'm' }] };
  const saved = await saveCustomModel({ ...acme, apiKey: KEY });
  session('s', 'codex', customModelOptionId({ connectionId: saved.id, modelId: 'm' }));
  // Only the bytes sealed before are unreadable: what is typed now is sealed with today's key.
  const store = state.fixture!.secretStore;
  const reading = vi.spyOn(store, 'getSecret').mockImplementation(async (key) => {
    const secret = store.secrets.get(key) ?? null;
    if (secret === KEY) throw new SecretUnreadableError('cannot decrypt');
    return secret;
  });
  const failure: Error = await resolveCustomModel('codex', 's').then(() => { throw new Error('started'); }, (error) => error);
  expect(guguReasonInText(failure.message)).toBe('key-unreadable');
  expect(failure.message).toContain('Enter it again');
  await saveCustomModel({ ...acme, id: saved.id, apiKey: ROTATED });
  expect((await resolveCustomModel('codex', 's'))?.models[0]).toBe('m');
  reading.mockRejectedValue(new Error('LOCKED'));
  await expect(resolveCustomModel('codex', 's')).rejects.toThrow(/^LOCKED$/);
});

it('passes on a level the custom model offers to the installed CLI, never one it does not', async () => {
  state.cliNamesDeclared = true;
  const saved = await saveCustomModel({ name: 'Relay', preset: null, apiUrl: ACME, apiKey: KEY,
    endpoints: [{ protocol: 'openai-responses', baseUrl: ACME }], models: [
      { id: 'relay', efforts: ['high'], persistent: true },
      { id: 'chosen', efforts: ['low', 'high'], defaultEffort: 'high', persistent: true },
      { id: 'stale-default', efforts: ['low'], defaultEffort: 'max' },
      { id: 'only', efforts: [], persistent: true },
    ] });
  const armed = (modelId: string, effort: string) =>
    customModelArmedEffort('codex', { kind: 'custom', connectionId: saved.id, modelId }, effort);
  expect(await armed('relay', 'persistent')).toBe('persistent');
  expect(await armed('relay', 'high')).toBe('high');
  // Not offered, no default: the first level; with a default: the default, unless it is not offered either.
  expect(await armed('relay', 'max')).toBe('high');
  expect(await armed('chosen', 'max')).toBe('high');
  expect(await armed('stale-default', 'high')).toBe('low');
  state.cliNamesDeclared = false;
  expect(await armed('relay', 'persistent')).toBe('high');
  expect(await armed('chosen', 'persistent')).toBe('high');
  expect(await armed('only', 'persistent')).toBeNull();
});

it('shows a chat that is not running the level its start will send', async () => {
  const saved = await saveCustomModel({ name: 'Relay', preset: null, apiUrl: ACME, apiKey: KEY,
    endpoints: [{ protocol: 'openai-responses', baseUrl: ACME }], models: [
      { id: 'relay', efforts: ['low', 'medium', 'high'], persistent: true },
      { id: 'shallow', efforts: ['low', 'medium'], persistent: true },
    ] });
  const codex = pluginRegistry.get('codex')!;
  // How a page's agent list says this engine reaches a connection.
  const agent = { id: 'codex', capabilities: customModelHarnessCapabilities('codex', codex.capabilities.sessionBundle) };
  for (const names of [true, false]) {
    state.cliNamesDeclared = names;
    // What a page holds: the saved connections, and the agent list's levels (declared-only ones the CLI names).
    const customModels = await listCustomModels();
    const effortCapability = names ? codex.capabilities.effort : { ...codex.capabilities.effort, declaredOnlyOptions: {} };
    for (const modelId of ['relay', 'shallow']) for (const recorded of ['persistent', 'xhigh', 'medium']) {
      const ref = { kind: 'custom' as const, connectionId: saved.id, modelId };
      expect(shownCustomEffort({ customModels, ref, agent, effortCapability, recorded }))
        .toBe(await customModelArmedEffort('codex', ref, recorded) ?? undefined);
    }
  }
});

it('starts Pi with the readable models while another saved key cannot be read', async () => {
  const locked = await saveCustomModel({ name: 'Locked', apiKey: KEY, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: ACME }], models: [{ id: 'm' }] });
  const open = await saveCustomModel({ name: 'Open', apiKey: ROTATED, preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://open.example.test/v1' }], models: [{ id: 'n' }] });
  session('pi-s', 'pi', customModelOptionId({ connectionId: open.id, modelId: 'n' }));
  const offered = async () => {
    const launch = await resolveCustomModelLaunch('pi', 'pi-s');
    return launch && 'piProviders' in launch ? launch.piProviders.flatMap((provider) => provider.models.map((model) => model.id)).sort() : null;
  };
  expect(await offered()).toEqual(['m', 'n']);
  refuseKeyOf(locked.credentialRef);
  expect(await offered()).toEqual(['n']);
});

it('hands an engine that reads its level from the launch file the level the chat shows', async () => {
  const saved = await saveCustomModel({ name: 'Relay', preset: null, apiUrl: ACME, apiKey: KEY,
    endpoints: [{ protocol: 'openai-chat-completions', baseUrl: ACME }], models: [{ id: 'relay', efforts: ['low', 'medium'] }] });
  const ref = { kind: 'custom' as const, connectionId: saved.id, modelId: 'relay' };
  state.fixture!.db.insert(sessions).values({ id: 'recorded-high', projectId: 'project', provider: 'opencode', runtime: 'pty',
    config: { version: '1', type: 'pty', model: customModelOptionId(ref), effort: 'high' } }).run();
  expect((await resolveCustomModel('opencode', 'recorded-high'))?.effort).toBe('medium');
  expect(await customModelArmedEffort('opencode', ref, 'high')).toBe('medium');
});
