// The session backend's way to the host's password vault (password-vault/beta-host.ts `passwordVaultForHost`). The vault
// lives in the host; the host binds it when the sessionpage bridge loads, before it installs the vault's native host.
// Unbound, every call answers what the vault answers before that install: VaultError('UNAVAILABLE').
import { VaultError } from '../../../../foundation/password-vault/vault-error';
import type { passwordVaultForHost } from '../../../../password-vault/beta-host';

export type HostPasswordVault = Pick<typeof passwordVaultForHost, 'list' | 'save' | 'secret' | 'remove'>;

let bound: HostPasswordVault | null = null;

export function bindHostPasswordVault(vault: HostPasswordVault): void {
  bound = vault;
}

function vault(): HostPasswordVault {
  if (!bound) throw new VaultError('UNAVAILABLE');
  return bound;
}

export const hostPasswordVault: HostPasswordVault = Object.freeze({
  list: async (site) => vault().list(site),
  save: async (input, credentialId) => vault().save(input, credentialId),
  secret: async (credentialId) => vault().secret(credentialId),
  remove: async (credentialId) => vault().remove(credentialId),
});
