import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultCredentialRef } from './provider-account-registry';

describe('ProviderAccountRegistry', () => {
  let fixture: RegistryFixture;

  beforeEach(async () => {
    fixture = await openRegistryFixture('empty');
  });

  afterEach(() => {
    fixture?.close();
  });

  async function upsert(providerId: string, accountId: string, secret = `secret-${accountId}`) {
    return fixture.registry.upsertAccount({ providerId, accountId, secret });
  }

  it('atomically commits native reference, duplicate aliases and the default, with idempotent journal replay', async () => {
    await fixture.registry.upsertAccount({ providerId: 'harness:codex', accountId: 'native', meta: { harnessConnection: { kind: 'native' } } });
    await fixture.registry.upsertAccount({ providerId: 'harness:codex', accountId: 'old', meta: { displayName: 'Keep label', harnessConnection: { kind: 'account' } } });
    await fixture.registry.setDefaultAccount('harness:codex', 'old');
    const commit = { operationId: 'fixture-operation', root: '/synthetic/native', identity: '["chatgpt","person","workspace"]',
      expected: await fixture.registry.listAccounts('harness:codex'), aliases: ['old'], retained: [], defaultId: 'native' };
    await fixture.registry.commitCodexNativeReference(commit);
    await fixture.registry.commitCodexNativeReference(commit);
    const rows = await fixture.registry.listAccounts('harness:codex');
    expect(rows).toHaveLength(2);
    expect(rows.filter(row => row.isDefault).map(row => row.accountId)).toEqual(['native']);
    expect(rows.find(row => row.accountId === 'old')?.meta).toMatchObject({ displayName: 'Keep label', harnessConnection: { migratedTo: 'native', removed: true } });
    expect(rows.find(row => row.accountId === 'native')?.meta?.harnessConnection?.nativeOAuth).toEqual({ root: commit.root, identity: commit.identity, operationId: commit.operationId });
    expect(fixture.secretStore.secrets.size).toBe(0);
  });

  it('does not partially publish a native reference when a connection changed after preparation', async () => {
    await fixture.registry.upsertAccount({ providerId: 'harness:codex', accountId: 'native', meta: { harnessConnection: { kind: 'native' } } });
    const expected = await fixture.registry.listAccounts('harness:codex');
    await fixture.registry.renameAccount('harness:codex', 'native', 'New label');
    await expect(fixture.registry.commitCodexNativeReference({ operationId: 'stale', root: '/synthetic/native', identity: 'fixture',
      expected, aliases: [], retained: [{ id: 'independent', name: 'Independent' }], defaultId: 'independent' })).rejects.toThrow('changed during credential migration');
    expect(await fixture.registry.listAccounts('harness:codex')).toHaveLength(1);
    expect((await fixture.registry.getAccount('harness:codex', 'native'))?.meta?.harnessConnection?.nativeOAuth).toBeUndefined();
  });

  it('relocates a secret: the row points at the new ref, the old secret goes, a missing account changes nothing', async () => {
    await upsert('mail', 'one', 'old');
    const previous = (await fixture.registry.getAccount('mail', 'one'))!.credentialRef;
    fixture.secretStore.secrets.set('vault:c1', 'old');
    await fixture.registry.relocateSecret('mail', 'one', 'vault:c1');
    expect((await fixture.registry.getAccount('mail', 'one'))?.credentialRef).toBe('vault:c1');
    expect(fixture.secretStore.secrets.has(previous)).toBe(false);
    await expect(fixture.registry.resolveSecret('mail', 'one')).resolves.toBe('old');
    await expect(fixture.registry.relocateSecret('mail', 'gone', 'vault:c2')).rejects.toThrow('no longer exists');
  });

  it('asks for a secret with the host its account is on', async () => {
    await fixture.registry.upsertAccount({ providerId: 'github', accountId: 'ghe.example:42', secret: 'token', meta: { host: 'ghe.example' } });
    await fixture.registry.upsertAccount({ providerId: 'github', accountId: 'github.com:42', secret: 'token' });
    const read = vi.spyOn(fixture.secretStore, 'getSecret');
    await fixture.registry.resolveSecret('github', 'ghe.example:42');
    await fixture.registry.resolveSecret('github', 'github.com:42');
    expect(read.mock.calls.map((call) => (call as unknown[])[1])).toEqual(['ghe.example', 'github.com']);
  });

  it('notifies only after durable account mutations and removes an unsubscribed observer', async () => {
    const snapshots: Promise<unknown>[] = [];
    const listener = vi.fn(() => { snapshots.push(fixture.registry.listAccounts('mail')); });
    const off = fixture.registry.onChanged(listener);
    await upsert('mail', 'one');
    await upsert('mail', 'two');
    await fixture.registry.setDefaultAccount('mail', 'two');
    await fixture.registry.removeAccount('mail', 'one');
    const rows = await Promise.all(snapshots) as { accountId: string; isDefault: boolean }[][];
    expect(rows.map(items => items.map(item => item.accountId))).toEqual([['one'], ['one', 'two'], ['one', 'two'], ['two']]);
    expect(rows[2]!.find(row => row.accountId === 'two')?.isDefault).toBe(true);
    expect(listener.mock.calls).toEqual([[], [], [], []]);
    await fixture.registry.listAccounts('mail');
    await fixture.registry.getAccount('mail', 'two');
    expect(listener).toHaveBeenCalledTimes(4);
    off();
    await fixture.registry.removeAllAccounts('mail');
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('keeps an account whose secret cannot be removed and says nothing changed, and observer failures are not auth failures', async () => {
    await upsert('mail', 'one');
    const listener = vi.fn();
    fixture.registry.onChanged(listener);
    fixture.registry.onChanged(() => { throw new Error('observer failed'); });
    await expect(upsert('mail', 'two')).resolves.toMatchObject({ status: 'created' });
    fixture.secretStore.deleteSecret = async () => { throw new Error('secret cleanup unavailable'); };
    await expect(fixture.registry.removeAccount('mail', 'one')).rejects.toThrow('secret cleanup unavailable');
    await expect(fixture.registry.removeAllAccounts('mail')).rejects.toThrow('secret cleanup unavailable');
    expect((await fixture.registry.listAccounts('mail')).map(row => row.accountId)).toEqual(['one', 'two']);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('creates an account with its secret behind the credentialRef', async () => {
    const { account, status } = await fixture.registry.upsertAccount({
      providerId: 'linear',
      accountId: 'default',
      secret: 'lin_api_123',
      meta: { displayName: 'Acme Linear' },
    });

    expect(status).toBe('created');
    expect(account).toMatchObject({
      providerId: 'linear',
      accountId: 'default',
      credentialRef: defaultCredentialRef('linear', 'default'),
      isDefault: true,
      meta: { version: '1', displayName: 'Acme Linear' },
    });
    expect(fixture.secretStore.secrets.get(account.credentialRef)).toBe('lin_api_123');
    await expect(fixture.registry.resolveSecret('linear', 'default')).resolves.toBe('lin_api_123');
  });

  it('updates an existing account instead of duplicating it', async () => {
    await upsert('github', 'github.com:42', 'old-token');
    const { account, status } = await fixture.registry.upsertAccount({
      providerId: 'github',
      accountId: 'github.com:42',
      secret: 'new-token',
      meta: { login: 'mona' },
    });

    expect(status).toBe('updated');
    expect(account.meta).toMatchObject({ login: 'mona' });
    await expect(fixture.registry.listAccounts('github')).resolves.toHaveLength(1);
    await expect(fixture.registry.resolveSecret('github', 'github.com:42')).resolves.toBe(
      'new-token'
    );
  });

  it('keeps the stored secret and meta on a partial update', async () => {
    await fixture.registry.upsertAccount({
      providerId: 'github',
      accountId: 'github.com:42',
      secret: 'token',
      meta: { login: 'mona' },
    });

    const { account } = await fixture.registry.upsertAccount({
      providerId: 'github',
      accountId: 'github.com:42',
    });

    expect(account.meta).toMatchObject({ login: 'mona' });
    await expect(fixture.registry.resolveSecret('github', 'github.com:42')).resolves.toBe('token');
  });

  it('never changes the credentialRef of an existing account', async () => {
    const { account: created } = await upsert('github', 'github.com:42');
    const { account: updated } = await fixture.registry.upsertAccount({
      providerId: 'github',
      accountId: 'github.com:42',
      credentialRef: 'some-other-ref',
      secret: 'refreshed',
    });

    expect(updated.credentialRef).toBe(created.credentialRef);
    expect(fixture.secretStore.secrets.get(created.credentialRef)).toBe('refreshed');
  });

  it('honors a credentialRef override for new accounts', async () => {
    const { account } = await fixture.registry.upsertAccount({
      providerId: 'github',
      accountId: 'github.com:42',
      credentialRef: 'github-account-token:github.com:42',
      secret: 'token',
    });

    expect(account.credentialRef).toBe('github-account-token:github.com:42');
    await expect(fixture.registry.resolveSecret('github', 'github.com:42')).resolves.toBe('token');
  });

  it('round-trips meta through the versioned JSON column', async () => {
    await fixture.registry.upsertAccount({
      providerId: 'github',
      accountId: 'github.com:42',
      secret: 'token',
      meta: {
        displayName: 'Mona Lisa',
        login: 'monalisa',
        avatarUrl: 'https://avatars.githubusercontent.com/u/42',
        host: 'github.com',
        providerAccountId: '42',
        credentialSource: 'emdash_oauth',
      },
    });

    const [account] = await fixture.registry.listAccounts('github');
    expect(account.meta).toEqual({
      version: '1',
      displayName: 'Mona Lisa',
      login: 'monalisa',
      avatarUrl: 'https://avatars.githubusercontent.com/u/42',
      host: 'github.com',
      providerAccountId: '42',
      credentialSource: 'emdash_oauth',
    });
  });

  it('makes the first account of a provider the default and keeps it on later inserts', async () => {
    await upsert('github', 'github.com:42');
    await upsert('github', 'github.com:84');

    await expect(fixture.registry.getDefaultAccountId('github')).resolves.toBe('github.com:42');
  });

  it('tracks defaults per provider independently', async () => {
    await upsert('github', 'github.com:42');
    await upsert('linear', 'default');

    await expect(fixture.registry.getDefaultAccountId('github')).resolves.toBe('github.com:42');
    await expect(fixture.registry.getDefaultAccountId('linear')).resolves.toBe('default');
  });

  it('switches the default account explicitly', async () => {
    await upsert('github', 'github.com:42');
    await upsert('github', 'github.com:84');

    const account = await fixture.registry.setDefaultAccount('github', 'github.com:84');

    expect(account).toMatchObject({ accountId: 'github.com:84', isDefault: true });
    await expect(fixture.registry.getDefaultAccountId('github')).resolves.toBe('github.com:84');
  });

  it('does not change the default for an unknown account id', async () => {
    await upsert('github', 'github.com:42');

    await expect(
      fixture.registry.setDefaultAccount('github', 'github.com:missing')
    ).resolves.toBeNull();
    await expect(fixture.registry.getDefaultAccountId('github')).resolves.toBe('github.com:42');
  });

  it('promotes the oldest surviving account when the default is removed', async () => {
    await upsert('github', 'github.com:42');
    await upsert('github', 'github.com:84');
    await upsert('github', 'github.com:168');
    await fixture.registry.setDefaultAccount('github', 'github.com:84');

    const removed = await fixture.registry.removeAccount('github', 'github.com:84');

    expect(removed).toMatchObject({ accountId: 'github.com:84' });
    await expect(fixture.registry.getDefaultAccountId('github')).resolves.toBe('github.com:42');
  });

  it('removes the secret together with the account', async () => {
    const { account } = await upsert('github', 'github.com:42', 'token');

    await fixture.registry.removeAccount('github', 'github.com:42');

    expect(fixture.secretStore.secrets.has(account.credentialRef)).toBe(false);
    await expect(fixture.registry.resolveSecret('github', 'github.com:42')).resolves.toBeNull();
    await expect(fixture.registry.listAccounts('github')).resolves.toEqual([]);
  });

  it('returns null when removing an unknown account', async () => {
    await expect(
      fixture.registry.removeAccount('github', 'github.com:missing')
    ).resolves.toBeNull();
  });

  it('reports no default when the last account is removed', async () => {
    await upsert('github', 'github.com:42');

    await fixture.registry.removeAccount('github', 'github.com:42');

    await expect(fixture.registry.getDefaultAccountId('github')).resolves.toBeNull();
  });

  it('self-heals a missing default flag to the oldest account', async () => {
    await upsert('github', 'github.com:42');
    await upsert('github', 'github.com:84');
    // Simulate a row set that lost its default marker (e.g. hand-edited DB).
    fixture.sqlite.prepare(`UPDATE provider_accounts SET is_default = 0`).run();

    await expect(fixture.registry.getDefaultAccountId('github')).resolves.toBe('github.com:42');
    const [first] = await fixture.registry.listAccounts('github');
    expect(first.isDefault).toBe(true);
  });

  it('resolves the default account secret when no account id is given', async () => {
    await upsert('github', 'github.com:42', 'default-token');
    await upsert('github', 'github.com:84', 'other-token');

    await expect(fixture.registry.resolveSecret('github')).resolves.toBe('default-token');
  });

  it('removes all accounts and secrets for a provider', async () => {
    await upsert('github', 'github.com:42');
    await upsert('github', 'github.com:84');
    await upsert('linear', 'default', 'lin-token');

    await fixture.registry.removeAllAccounts('github');

    await expect(fixture.registry.listAccounts('github')).resolves.toEqual([]);
    expect(fixture.secretStore.secrets.size).toBe(1);
    await expect(fixture.registry.resolveSecret('linear', 'default')).resolves.toBe('lin-token');
  });

  it('reports configuration status per provider', async () => {
    await expect(fixture.registry.isConfigured('github')).resolves.toBe(false);
    await upsert('github', 'github.com:42');
    await expect(fixture.registry.isConfigured('github')).resolves.toBe(true);
    await expect(fixture.registry.isConfigured('linear')).resolves.toBe(false);
  });
  it('retiring an account keeps its row as a removal record and drops its secret', async () => {
    const { account } = await fixture.registry.upsertAccount({
      providerId: 'models:custom', accountId: 'one', secret: 'k-one', meta: { displayName: 'One', customModel: { preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://a.example.test/v1' }], models: [{ id: 'm' }] } },
    });
    await fixture.registry.upsertAccount({ providerId: 'models:custom', accountId: 'two', secret: 'k-two' });
    const retired = await fixture.registry.retireAccount('models:custom', 'one', {
      displayName: 'One', customModel: { preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://a.example.test/v1' }], models: [{ id: 'm' }], removed: true },
    });
    expect(retired).toMatchObject({ accountId: 'one', credentialRef: account.credentialRef, meta: { customModel: { removed: true } } });
    expect(fixture.secretStore.secrets.has(account.credentialRef)).toBe(false);
    await expect(fixture.registry.resolveSecret('models:custom', 'one')).resolves.toBeNull();
    await expect(fixture.registry.resolveSecret('models:custom', 'two')).resolves.toBe('k-two');
    await expect(fixture.registry.retireAccount('models:custom', 'missing', {})).rejects.toThrow('no longer exists');
  });

  it('drops the secrets that removal records written earlier still hold, and only those', async () => {
    const meta = (removed: boolean) => ({ customModel: { preset: null, endpoints: [{ protocol: 'openai-responses' as const, baseUrl: 'https://a.example.test/v1' }], models: [{ id: 'm' }], ...(removed ? { removed } : {}) } });
    await fixture.registry.upsertAccount({ providerId: 'models:custom', accountId: 'gone', secret: 'k-gone', meta: meta(true) });
    await fixture.registry.upsertAccount({ providerId: 'models:custom', accountId: 'kept', secret: 'k-kept', meta: meta(false) });
    await fixture.registry.upsertAccount({ providerId: 'harness:kilocode', accountId: 'old', secret: 'k-old', meta: { harnessConnection: { kind: 'api-key', removed: true } } });
    await fixture.registry.upsertAccount({ providerId: 'harness:kilocode', accountId: 'live', secret: 'k-live', meta: { harnessConnection: { kind: 'api-key' } } });
    await expect(fixture.registry.dropRetiredSecrets()).resolves.toBe(2);
    expect([...fixture.secretStore.secrets.values()].sort()).toEqual(['k-kept', 'k-live']);
    await expect(fixture.registry.dropRetiredSecrets()).resolves.toBe(2);
  });
});
