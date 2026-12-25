// The session backend's way to the host's password vault (password-vault/beta-host.ts `passwordVaultForHost`). The vault
// lives in the host; the host binds it when the sessionpage bridge loads, before it installs the vault's native host.
// An account's own process has none: its host binds the window's instead (password-vault/window-relay.ts).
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
  secret: async (credentialId, site) => vault().secret(credentialId, site),
  remove: async (credentialId) => vault().remove(credentialId),
});
