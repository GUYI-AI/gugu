import { randomUUID } from 'node:crypto';
import { hostCopy } from '../host-locale-store';
import { SecretUnreadableError } from './secret-unreadable';
import { SecureStorageUnavailableError } from './secure-storage-unavailable';

/**
 * @@@window-keys - The person's secrets on a desktop are sealed by the system's keychain, which only the window reaches.
 * An account's process asks the window over the two pipes it was started with (server/desktop-account-control.ts), never
 * over a socket: nobody else holds an end of them. Installed by the `desktop-account` command alone (server-entry.ts); a
 * Gugu server has no window and keeps its own key file (electron-shim.ts @@@host-secret-key).
 *
 * Only the secret store asks. No App, agent or plugin is given these.
 */
export type WindowKeys = (method: 'seal' | 'open', value: string) => Promise<string>;
export type WindowKeyAnswer = { id?: unknown; result?: unknown; error?: { name?: unknown } };

/** Not read or not saved this time; what is stored is as it was. */
export class SecretsAwayError extends Error {
  override readonly name = 'SecretsAwayError';
  constructor() { super(hostCopy().hostErrors.secretsAway); }
}

let installed: WindowKeys | null = null;
/** Null where no window keeps the keys: in the window itself, and on a server. */
export const windowKeys = (): WindowKeys | null => installed;

/** `write` puts a line on the pipe to the window. Returns what takes the window's answers, and the pipe's end. */
export function installWindowKeys(write: (line: string) => void, timeoutMs = 10_000): { answered(answer: WindowKeyAnswer): void; ended(): void } {
  const asked = new Map<string, (answer: WindowKeyAnswer) => void>();
  let over = false;
  installed = async (method, value) => {
    if (over) throw new SecretsAwayError();
    const id = randomUUID(), { promise, resolve } = Promise.withResolvers<WindowKeyAnswer>();
    asked.set(id, resolve);
    const timer = setTimeout(() => resolve({ error: {} }), timeoutMs);
    try {
      write(`${JSON.stringify({ event: 'keys', id, method, value })}\n`);
      const { result, error } = await promise;
      if (error?.name === 'SecureStorageUnavailableError') throw new SecureStorageUnavailableError('Secure secret storage is unavailable on this system.');
      if (error?.name === 'SecretUnreadableError') throw new SecretUnreadableError('A saved secret cannot be decrypted on this computer.');
      if (error || typeof result !== 'string') throw new SecretsAwayError();
      return result;
    } finally {
      clearTimeout(timer);
      asked.delete(id);
    }
  };
  return {
    answered(answer) { asked.get(String(answer.id))?.(answer); },
    ended() {
      over = true;
      for (const answer of asked.values()) answer({ error: {} });
    },
  };
}
