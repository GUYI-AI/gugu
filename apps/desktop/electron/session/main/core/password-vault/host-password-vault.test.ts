import { describe, expect, it, vi } from 'vitest';
import { VaultError } from '../../../../foundation/password-vault/vault-error';
import { VaultError as ContractsVaultError } from '../../../../password-vault/contracts';
import { bindHostPasswordVault, hostPasswordVault, type HostPasswordVault } from './host-password-vault';

const input = { origin: 'https://example.com', name: 'example', account: 'me', password: 'secret' };

describe('hostPasswordVault', () => {
  it('rejects every call with the vault error UNAVAILABLE until the host binds its vault', async () => {
    expect(ContractsVaultError).toBe(VaultError);
    for (const call of [
      () => hostPasswordVault.list('example.com'),
      () => hostPasswordVault.save(input),
      () => hostPasswordVault.secret('credential-1', 'example.com'),
      () => hostPasswordVault.remove('credential-1'),
    ]) {
      const error = await call().then(() => null, (reason: unknown) => reason);
      expect(error).toBeInstanceOf(ContractsVaultError);
      expect(error).toMatchObject({ name: 'VaultError', code: 'UNAVAILABLE', message: 'UNAVAILABLE' });
    }
  });

  it('passes every call and its answer through to the bound vault', async () => {
    const vault: HostPasswordVault = {
      list: vi.fn(async () => []),
      save: vi.fn(async () => 'credential-2'),
      secret: vi.fn(async () => 'value'),
      remove: vi.fn(async () => undefined),
    };
    bindHostPasswordVault(vault);
    await expect(hostPasswordVault.list('example.com')).resolves.toEqual([]);
    await expect(hostPasswordVault.save(input, 'credential-1')).resolves.toBe('credential-2');
    await expect(hostPasswordVault.secret('credential-2', 'example.com')).resolves.toBe('value');
    await expect(hostPasswordVault.remove('credential-2')).resolves.toBeUndefined();
    expect(vault.list).toHaveBeenCalledWith('example.com');
    expect(vault.save).toHaveBeenCalledWith(input, 'credential-1');
    expect(vault.secret).toHaveBeenCalledWith('credential-2', 'example.com');
    expect(vault.remove).toHaveBeenCalledWith('credential-2');
  });
});
