import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFixture, type FixtureDb } from '@tooling/utils/db';
import { EncryptedAppSecretsStore } from '../secrets/encrypted-app-secrets-store';
import { ProviderAccountRegistry } from '../provider-accounts/provider-account-registry';
import { IntegrationCredentialStore } from './integration-credential-store';
import { McpReauthorizationRequiredError } from './mcp-oauth-flow';

/**
 * A token refresh or a connection check that is still on the network must not write its
 * credentials back over a change the person made meanwhile. Before this fix both paths
 * upserted unconditionally, so a disconnect during the refresh brought the account back
 * and a reauthorization during it was overwritten by the refreshed old grant.
 * Real SQLite, real registry and encrypted store; only safeStorage, the OAuth refresh and
 * the plugin's verify call are doubles (they are network).
 */

const ID = 'fixture-mcp';
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const doubles = vi.hoisted(() => ({
  store: null as unknown,
  refresh: null as null | ((credentials: unknown) => Promise<unknown>),
  verify: null as null | ((credentials: unknown) => Promise<unknown>),
}));
vi.mock('./integration-credential-store-instance', () => ({ get integrationCredentialStore() { return doubles.store; } }));
// The renewal asks the shared store whether it can save; the credentials below go to this test's own store.
vi.mock('../secrets/encrypted-app-secrets-store', async original => ({
  ...(await original<typeof import('../secrets/encrypted-app-secrets-store')>()),
  encryptedAppSecretsStore: { readyToSave: async () => {} },
}));
vi.mock('./platform-credentials-instance', () => ({ platformCredentials: { isPlatformProvider: () => false, custody: () => 'local' } }));
vi.mock('./mcp-oauth-flow', async original => ({
  ...(await original<typeof import('./mcp-oauth-flow')>()),
  refreshMcpCredentials: (credentials: unknown) => doubles.refresh!(credentials),
}));
vi.mock('@gugu/session-plugins/integrations', async original => {
  const actual = await original<typeof import('@gugu/session-plugins/integrations')>();
  const plugin = {
    metadata: { name: 'Fixture MCP' },
    capabilities: { auth: { methods: [
      { kind: 'mcp-oauth', serverUrl: 'https://fixture.invalid/mcp' },
      { kind: 'form', fields: [{ id: 'host' }, { id: 'token', secret: true }] },
    ] } },
    behavior: { auth: { verify: (_ctx: unknown, credentials: unknown) => doubles.verify!(credentials) } },
  };
  return { ...actual, integrationPluginRegistry: { ...actual.integrationPluginRegistry,
    get: (id: string) => id === ID ? plugin : actual.integrationPluginRegistry.get(id) } };
});
const { IntegrationConnectionService } = await import('./integration-connection-service');

const safeStorage = { isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(`sealed:${value}`),
  decryptString: (value: Buffer) => value.toString().slice(7) };
const oauth = (access: string, expiresIn = 1) => ({ serverUrl: 'https://fixture.invalid/mcp', redirectUrl: 'http://127.0.0.1/callback',
  clientInformation: { client_id: 'fixture' }, tokens: { access_token: access, refresh_token: `${access}-refresh`, token_type: 'bearer', expires_in: expiresIn },
  obtainedAt: expiresIn === 1 ? 0 : Date.now() });
const CAPABILITIES = { requiresRepositoryUrl: false, supportsIssueContext: false };

let fixture: FixtureDb;
let store: IntegrationCredentialStore;
beforeEach(async () => {
  fixture = await openFixture('empty');
  const registry = new ProviderAccountRegistry(fixture.db, new EncryptedAppSecretsStore(fixture.db, safeStorage as never, 'darwin'));
  store = new IntegrationCredentialStore(registry, { secrets: { getSecret: async () => null, deleteSecret: async () => {} },
    kv: Object.fromEntries(['jira', 'gitlab', 'forgejo', 'plane'].map(k => [k, { get: async () => null, del: async () => {} }])) as never },
  { warn: () => {} });
  doubles.store = store;
  await store.upsertAccount(ID, { accountId: 'account', credentials: oauth('old') as never });
});
afterEach(() => fixture?.close());

const stored = async () => (await store.getAccount(ID, 'account'))?.credentials as { tokens?: { access_token?: string } } | undefined;

describe('editing a locally stored connection', () => {
  const saved = { host: 'https://original.invalid', token: 'fixture-secret' };
  beforeEach(async () => { await store.upsertAccount(ID, { accountId: 'account', credentials: saved }); });

  it('keeps a saved secret for the unchanged host and replaces the old account after verification', async () => {
    const verify = vi.fn(async () => ({ connected: true, account: { id: 'person', host: saved.host }, displayName: 'Verified' }));
    doubles.verify = verify;
    const result = await new IntegrationConnectionService().connect(ID, { host: saved.host, token: '' }, 'account', true);
    const accountId = `${saved.host}:person`;
    expect(verify).toHaveBeenCalledExactlyOnceWith(saved);
    expect(result).toMatchObject({ success: true, accountId, displayName: 'Verified' });
    expect(await store.getAccount(ID, accountId)).toMatchObject({ credentials: saved });
    expect(await store.getAccount(ID, 'account')).toBeNull();
  });

  it('asks for the secret again when the host changes and keeps the stored account', async () => {
    const verify = vi.fn(async () => ({ connected: true }));
    doubles.verify = verify;
    const result = await new IntegrationConnectionService().connect(ID, { host: 'https://replacement.invalid', token: '' }, 'account');
    expect(result).toMatchObject({ success: false, errorType: 'secret_required' });
    expect(verify).not.toHaveBeenCalled();
    expect(await store.getAccount(ID, 'account')).toMatchObject({ credentials: saved });
  });
});

describe('token refresh racing a change by the person', () => {
  it('stores and returns the refreshed credentials when nothing changed meanwhile', async () => {
    doubles.refresh = async () => oauth('refreshed', 3600);
    const account = await new IntegrationConnectionService().getFreshAccount(ID, 'account');
    expect((account?.credentials as { tokens: { access_token: string } }).tokens.access_token).toBe('refreshed');
    expect((await stored())?.tokens?.access_token).toBe('refreshed');
  });

  it.each(['disconnect', 'reauthorize'] as const)('does not write the refresh back after a %s during it', async change => {
    const network = deferred<unknown>();
    doubles.refresh = () => network.promise;
    const request = new IntegrationConnectionService().getFreshAccount(ID, 'account');
    await new Promise(r => setTimeout(r, 0));
    if (change === 'disconnect') await store.delete(ID, 'account');
    else await store.upsertAccount(ID, { accountId: 'account', credentials: oauth('reauthorized', 3600) as never });
    network.resolve(oauth('refreshed-old-grant', 3600));
    const returned = await request;
    if (change === 'disconnect') {
      expect(returned).toBeNull();
      expect(await store.getAccount(ID, 'account')).toBeNull();
    } else {
      // The caller gets the person's new authorization, not the refreshed old grant.
      expect((returned?.credentials as { tokens: { access_token: string } }).tokens.access_token).toBe('reauthorized');
      expect((await stored())?.tokens?.access_token).toBe('reauthorized');
    }
  });
});

describe('connection check racing a change by the person', () => {
  beforeEach(async () => { await store.upsertAccount(ID, { accountId: 'account', credentials: oauth('current', 3600) as never }); });

  // Connecting makes two readers check at once (the card's and the panel's). Both read the same record, so both answers hold.
  it('answers connected to every check running at once after connecting, and leaves the record alone', async () => {
    const service = new IntegrationConnectionService();
    const saved = { host: 'https://forge.invalid', token: 'fixture-secret' };
    const accountId = `${saved.host}:person`;
    for (let round = 0; round < 8; round += 1) {
      doubles.verify = async credentials => ({ connected: true, credentials, account: { id: 'person', host: saved.host } });
      expect(await service.connect(ID, saved)).toMatchObject({ success: true });
      const before = await store.getAccount(ID, accountId);
      const network = deferred<unknown>();
      const verify = vi.fn(() => network.promise);
      doubles.verify = verify;
      const checks = [1, 2].map(() => service.checkConnection(ID, CAPABILITIES, accountId));
      await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
      network.resolve({ connected: true, credentials: saved });
      expect((await Promise.all(checks)).map(status => status.connected)).toEqual([true, true]);
      expect(await store.getAccount(ID, accountId)).toEqual(before);
    }
  });

  it.each(['disconnect', 'reauthorize'] as const)('does not write the checked credentials back after a %s during it', async change => {
    const network = deferred<unknown>();
    doubles.verify = () => network.promise;
    const check = new IntegrationConnectionService().checkConnection(ID, CAPABILITIES, 'account');
    await new Promise(r => setTimeout(r, 0));
    if (change === 'disconnect') await store.delete(ID, 'account');
    else await store.upsertAccount(ID, { accountId: 'account', credentials: oauth('reauthorized', 3600) as never });
    network.resolve({ connected: true, credentials: oauth('checked-old-grant', 3600) });
    const status = await check;
    // Whether the account is there now, not when the check began.
    expect(status.connected).toBe(change === 'reauthorize');
    if (change === 'disconnect') expect(await store.getAccount(ID, 'account')).toBeNull();
    else expect((await stored())?.tokens?.access_token).toBe('reauthorized');
  });
});

it('reports expired authorization without verifying stale credentials when refresh requires reconnecting', async () => {
  doubles.refresh = async () => { throw new McpReauthorizationRequiredError(); };
  const verify = vi.fn(async () => ({ connected: true }));
  doubles.verify = verify;
  const status = await new IntegrationConnectionService().checkConnection(ID, CAPABILITIES, 'account');
  expect(status).toMatchObject({ connected: false, errorType: 'authorization_expired', capabilities: CAPABILITIES });
  expect(verify).not.toHaveBeenCalled();
  expect((await stored())?.tokens?.access_token).toBe('old');
});
