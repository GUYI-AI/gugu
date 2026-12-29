import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitHubAccountService } from './github-account-service';
import { GITHUB_PROVIDER_ID, upsertGitHubAccount, type GitHubAccount } from './github-accounts';

describe('GitHubAccountService', () => {
  let fixture: RegistryFixture;
  let service: GitHubAccountService;
  let importCliAccounts: () => Promise<GitHubAccount[]>;
  let beforeList: () => Promise<void>;

  beforeEach(async () => {
    fixture = await openRegistryFixture('empty');
    importCliAccounts = async () => [];
    beforeList = async () => {};
    service = new GitHubAccountService(
      fixture.registry,
      {
        importAccounts: () => importCliAccounts(),
      },
      () => beforeList()
    );
  });

  afterEach(() => {
    fixture?.close();
  });

  async function upsertAccount(login: string, providerAccountId: string, host = 'github.com') {
    return (
      await upsertGitHubAccount(fixture.registry, {
        accessToken: `token-${host}-${providerAccountId}`,
        credentialSource: host === 'github.com' ? 'emdash_oauth' : 'cli',
        providerAccount: {
          providerId: 'github',
          providerAccountId,
          host,
          login,
          avatarUrl: `https://${host}/avatars/${providerAccountId}`,
        },
      }, fixture.vault)
    ).account;
  }

  // The connected status and the account list are this one read; a removal answers from what is stored.
  it('registers before the list is read, ❌ when answering a removal', async () => {
    let registered = 0;
    beforeList = async () => {
      registered += 1;
      await upsertAccount('from-gh', '7', 'ghe.example.com');
    };
    const account = await upsertAccount('monalisa', '42');

    await expect(service.removeAccount(account.id)).resolves.toEqual([]);
    expect(registered).toBe(0);
    await expect(service.listAccounts()).resolves.toMatchObject([{ login: 'from-gh' }]);
    expect(registered).toBe(1);
  });

  it('lists linked accounts with exactly one default account marker', async () => {
    const first = await upsertAccount('monalisa', '42');
    const second = await upsertAccount('enterprise-monalisa', '42', 'ghe.example.com');
    await fixture.registry.setDefaultAccount(GITHUB_PROVIDER_ID, second.id);

    await expect(service.listAccounts()).resolves.toEqual([
      {
        accountId: first.id,
        host: 'github.com',
        login: 'monalisa',
        avatarUrl: 'https://github.com/avatars/42',
        credentialSource: 'emdash_oauth',
        isDefault: false,
      },
      {
        accountId: second.id,
        host: 'ghe.example.com',
        login: 'enterprise-monalisa',
        avatarUrl: 'https://ghe.example.com/avatars/42',
        credentialSource: 'cli',
        isDefault: true,
      },
    ]);
  });

  it('returns null instead of changing the default for an unknown account id', async () => {
    const account = await upsertAccount('monalisa', '42');

    await expect(service.setDefaultAccount('github.com:missing')).resolves.toBeNull();
    await expect(fixture.registry.getDefaultAccountId(GITHUB_PROVIDER_ID)).resolves.toBe(
      account.id
    );
  });

  it('marks the new default account in the returned summary', async () => {
    await upsertAccount('monalisa', '42');
    const second = await upsertAccount('octocat', '84');

    await expect(service.setDefaultAccount(second.id)).resolves.toMatchObject({
      accountId: second.id,
      isDefault: true,
    });
  });

  it('imports CLI accounts and returns the refreshed account list', async () => {
    const existing = await upsertAccount('monalisa', '42');
    importCliAccounts = async () => [await upsertAccount('enterprise', '168', 'ghe.example.com')];

    const result = await service.importCliAccounts();

    expect(result.importedAccountIds).toEqual(['ghe.example.com:168']);
    expect(result.accounts).toMatchObject([
      { accountId: existing.id, login: 'monalisa', isDefault: true },
      { accountId: 'ghe.example.com:168', login: 'enterprise', isDefault: false },
    ]);
    await expect(
      fixture.registry.resolveSecret(GITHUB_PROVIDER_ID, 'ghe.example.com:168')
    ).resolves.toBe('token-ghe.example.com-168');
  });

  it('deduplicates imported account ids returned by the CLI importer', async () => {
    importCliAccounts = async () => {
      const account = await upsertAccount('monalisa', '42');
      return [account, account];
    };

    const result = await service.importCliAccounts();

    expect(result.importedAccountIds).toEqual(['github.com:42']);
  });

  it('returns the fallback default when removing the default account', async () => {
    const first = await upsertAccount('monalisa', '42');
    const second = await upsertAccount('octocat', '84');
    await fixture.registry.setDefaultAccount(GITHUB_PROVIDER_ID, second.id);

    const accounts = await service.removeAccount(second.id);

    expect(accounts).toMatchObject([{ accountId: first.id, isDefault: true }]);
    await expect(fixture.registry.resolveSecret(GITHUB_PROVIDER_ID, second.id)).resolves.toBeNull();
  });

  it('keeps an account whose token could not be removed, so that it can be removed again', async () => {
    const { id } = await upsertAccount('monalisa', '42');
    const remove = fixture.secretStore.deleteSecret.bind(fixture.secretStore);
    fixture.secretStore.deleteSecret = async () => { throw new Error('UNAVAILABLE'); };
    await expect(service.removeAccount(id)).rejects.toThrow('UNAVAILABLE');
    await expect(service.listAccounts()).resolves.toMatchObject([{ accountId: id, isDefault: true }]);
    await expect(fixture.registry.resolveSecret(GITHUB_PROVIDER_ID, id)).resolves.toBe('token-github.com-42');

    fixture.secretStore.deleteSecret = remove;
    await expect(service.removeAccount(id)).resolves.toEqual([]);
    expect(fixture.secretStore.secrets.size).toBe(0);
  });

  it('returns null when removing an unknown account id', async () => {
    await upsertAccount('monalisa', '42');

    await expect(service.removeAccount('github.com:missing')).resolves.toBeNull();
    await expect(service.listAccounts()).resolves.toHaveLength(1);
  });
});
