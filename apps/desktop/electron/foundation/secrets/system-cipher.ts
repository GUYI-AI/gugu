import type { SafeStorage } from 'electron';
import { SecretUnreadableError } from './secret-unreadable';
import { SecureStorageUnavailableError } from './secure-storage-unavailable';

export type CipherApi = Pick<SafeStorage, 'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'>;

function assertAvailable(api: CipherApi, platform: NodeJS.Platform): void {
  if (!api.isEncryptionAvailable()) {
    throw new SecureStorageUnavailableError('Secure secret storage is unavailable on this system.');
  }
  if (platform === 'linux' && api.getSelectedStorageBackend?.() === 'basic_text') {
    throw new SecureStorageUnavailableError('Secure secret storage is unavailable: Linux safeStorage backend is basic_text.');
  }
}

/** Seals and opens an app secret (base64) with this process's safeStorage; refused where that would keep it in plain sight. */
export const sealSecret = (secret: string, api: CipherApi, platform: NodeJS.Platform = process.platform): string => {
  assertAvailable(api, platform);
  return api.encryptString(secret).toString('base64');
};
export const openSecret = (sealed: string, api: CipherApi, platform: NodeJS.Platform = process.platform): string => {
  assertAvailable(api, platform);
  try {
    return api.decryptString(Buffer.from(sealed, 'base64'));
  } catch (error) {
    throw new SecretUnreadableError('A saved secret cannot be decrypted on this computer.', { cause: error });
  }
};
