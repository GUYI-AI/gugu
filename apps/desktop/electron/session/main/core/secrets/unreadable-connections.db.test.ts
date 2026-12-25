import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture, type FixtureDb } from '@tooling/utils/db';
import { safeStorage } from '../../../headless/electron-shim';
import { GITHUB_PROVIDER_ID, moveGitHubTokensIntoVault } from '../github/accounts/github-accounts';
import { GitHubApiAuthService } from '../github/services/github-api-auth-service';
import { IntegrationCredentialStore, type IntegrationLegacyStores } from '../integrations/integration-credential-store';
import { McpReauthorizationRequiredError } from '../integrations/mcp-oauth-flow';
import { saveSignIn, signInHeader } from '../mcp-library/sign-in';
import { ProviderAccountRegistry } from '../provider-accounts/provider-account-registry';
import { EncryptedAppSecretsStore } from './encrypted-app-secrets-store';

// Every secret here is sealed by the real store; one is then replaced with bytes no key of this computer opens.
const shared = vi.hoisted(() => ({ store: null as unknown }));
vi.mock('@main/db/client', () => ({ db: null }));
vi.mock('electron', () => ({ safeStorage: null, app: { getPath: () => '' }, shell: {} }));
vi.mock('./encrypted-app-secrets-store', async (load) => ({
  ...await load<object>(), get encryptedAppSecretsStore() { return shared.store; },
}));

let fixture: FixtureDb;
let home: string;
let store: EncryptedAppSecretsStore;
let registry: ProviderAccountRegistry;
beforeEach(async () => {
  fixture = await openFixture('empty');
  home = mkdtempSync(join(tmpdir(), 'unreadable-'));
  vi.stubEnv('GUGU_TASK_HOST_USER_DATA', home);
  shared.store = store = new EncryptedAppSecretsStore(fixture.db, safeStorage as never, 'darwin');
  registry = new ProviderAccountRegistry(fixture.db, store);
});
afterEach(() => { vi.unstubAllEnvs(); fixture.close(); rmSync(home, { recursive: true, force: true }); });

const garble = (key: string) => store.setEncryptedSecret(key, randomBytes(60).toString('base64'));

async function account(providerId: string, accountId: string, secret: string, meta: object = {}): Promise<string> {
  await registry.upsertAccount({ providerId, accountId, secret, meta });
  return (await registry.getAccount(providerId, accountId))!.credentialRef;
}

const github = (id: string, login: string) =>
  account(GITHUB_PROVIDER_ID, `github.com:${id}`, `gho_${login}`, { host: 'github.com', login, credentialSource: 'emdash_oauth' });

it('moves the other GitHub tokens into the vault when one cannot be read', async () => {
  await garble(await github('1', 'broken'));
  await github('2', 'mona');
  const save = vi.fn(async () => 'cred-1');
  await expect(moveGitHubTokensIntoVault(registry, { save })).resolves.toBe(1);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ account: 'mona' }));
});

it('answers a GitHub token it cannot read as a missing one, to connect again', async () => {
  await garble(await github('1', 'broken'));
  const service = new GitHubApiAuthService(registry, { readToken: async () => null });
  await expect(service.getToken('github.com')).resolves.toMatchObject({ success: false, error: { type: 'token_missing' } });
});

it('lists and reads the other accounts of a connector when one cannot be read', async () => {
  const none = { get: async () => null, del: async () => {} };
  const legacy: IntegrationLegacyStores = { secrets: { getSecret: async () => null, deleteSecret: async () => {} },
    kv: { jira: none, gitlab: none, forgejo: none, plane: none } };
  const connectors = new IntegrationCredentialStore(registry, legacy, { warn: () => {} });
  await garble(await account('gitea', 'broken', '{"accessToken":"t1"}'));
  await account('gitea', 'open', '{"accessToken":"t2"}');
  await expect(connectors.listAccountsDetailed('gitea')).resolves.toMatchObject({ accounts: [{ accountId: 'open' }], unreadable: ['broken'] });
  await expect(connectors.getAccount('gitea', 'broken')).resolves.toBeNull();
});

it('asks to sign in again to a connector whose sign-in cannot be read', async () => {
  await saveSignIn('docs', { serverUrl: 'https://docs.example.test/mcp' } as never);
  await garble('mcp-library-oauth:docs');
  await expect(signInHeader('docs', 'https://docs.example.test/mcp')).rejects.toBeInstanceOf(McpReauthorizationRequiredError);
});
