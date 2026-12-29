import { openSecret, sealSecret, type CipherApi } from '../foundation/secrets/system-cipher'

/** What the window's keychain does for the account's process that asks over its own pipe (foundation/secrets/window-keys.ts). */
export const answerWindowKeys = (system: CipherApi) => async (method: unknown, value: unknown): Promise<string> => {
  if ((method !== 'seal' && method !== 'open') || typeof value !== 'string') throw new Error('Not something the window does with its keys')
  return method === 'seal' ? sealSecret(value, system) : openSecret(value, system)
}
