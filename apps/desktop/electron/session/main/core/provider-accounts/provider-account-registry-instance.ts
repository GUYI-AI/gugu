import { encryptedAppSecretsStore } from '@main/core/secrets/encrypted-app-secrets-store';
import { db } from '@main/db/client';
import { hostPasswordVault } from '@main/core/password-vault/host-password-vault';
import { ProviderAccountRegistry, vaultCredentialOf, type ProviderAccountSecretStore } from './provider-account-registry';

const secretStore: ProviderAccountSecretStore = {
  getSecret: async (key, site) => { const id = vaultCredentialOf(key); return id ? hostPasswordVault.secret(id, site) : encryptedAppSecretsStore.getSecret(key); },
  setSecret: async (key, value) => {
    if (vaultCredentialOf(key)) throw new Error('A vault credential is saved through the vault, then its ref is given to the account');
    await encryptedAppSecretsStore.setSecret(key, value);
  },
  deleteSecret: async (key) => { const id = vaultCredentialOf(key); if (id) await hostPasswordVault.remove(id); else await encryptedAppSecretsStore.deleteSecret(key); },
  // Conditional replacement (a refreshed OAuth token) is the app store's: no vault-kept secret is refreshed in place.
  sealedSecret: (tx, key) => (vaultCredentialOf(key) ? null : encryptedAppSecretsStore.sealedSecret(tx, key)),
  openSealed: (sealed) => encryptedAppSecretsStore.openSealed(sealed),
  atomicSecretCompareAndSwap: (database, key, expected, replacement) => {
    if (vaultCredentialOf(key)) throw new Error('A vault credential is not replaced conditionally');
    return encryptedAppSecretsStore.atomicSecretCompareAndSwap(database, key, expected, replacement);
  },
};

export const providerAccountRegistry = new ProviderAccountRegistry(db, secretStore);
