import type { MacHelperClient } from '../../../../device-actions/native/mac-helper-client';

/**
 * Reading a browser's "Safe Storage" secret on macOS goes through Gugu's own Mac helper (native/mac-helper Keychain.swift,
 * SecItemCopyMatching), not `security find-generic-password`, so macOS's dialogs name Gugu instead of "security". It still
 * asks twice in a row: the item belongs to the browser, and macOS checks its access list and then its partition list.
 *
 * The desktop's main provides the helper (main.ts); the cookie import is reached from the window's entry alone, so the
 * server never reaches this. The secret only passes through: never logged, never in an error, never returned to the page.
 */
type KeychainEntry = { account: string; service: string };
type KeychainRead = { ok: true; password: string } | { ok: false; error: string };

/**
 * How long one read may wait for the person at the macOS dialogs (both of them). Past it the read ends as "authorization
 * not completed"; a person can end it sooner with Cancel. The helper is left running: it answers each request on its own
 * (main.swift starts a Task per request), so a read still waiting on a dialog blocks no other call, and its late reply is dropped unlogged
 * (mac-helper-client.ts).
 */
export const KEYCHAIN_AUTHORIZATION_LIMIT_MS = 10 * 60_000;

let getHelper: (() => MacHelperClient | null) | null = null;

export function provideBrowserKeychainHelper(get: () => MacHelperClient | null): void {
  if (getHelper) throw new Error('The browser keychain helper is already provided');
  getHelper = get;
}

/**
 * One import's keychain reads, for sweet-cookie's `macKeychainPassword` (patches/@steipete__sweet-cookie@0.4.4.patch).
 * `waiting` is true while a read is out (the import shows it as waiting for the person); `ended` says why a read ended
 * without the secret when that was the limit or the cancel, so the import reports those and not a refusal.
 */
export function keychainReads(signal: AbortSignal, limitMs = KEYCHAIN_AUTHORIZATION_LIMIT_MS) {
  let out = 0;
  let ended: 'timeout' | 'cancelled' | null = null;
  return {
    get waiting() { return out > 0; },
    get ended() { return ended; },
    read: async (entry: KeychainEntry): Promise<KeychainRead> => {
      out++;
      try {
        const read = await readKeychainThroughHelper(entry, { signal, timeoutMs: limitMs });
        if (!read.ok && signal.aborted) ended = 'cancelled';
        else if (!read.ok && read.error.startsWith('timeout: ')) ended = 'timeout';
        return read;
      } finally {
        out--;
      }
    },
  };
}

async function readKeychainThroughHelper(entry: KeychainEntry, options: { signal: AbortSignal; timeoutMs: number }): Promise<KeychainRead> {
  const helper = getHelper?.();
  if (!helper) return { ok: false, error: 'Gugu’s Mac helper is not available to read the keychain' };
  const ready = helper.available();
  if (!ready.ok) return { ok: false, error: ready.message };
  try {
    const result = await helper.call<{ password?: unknown }>('keychain.genericPassword',
      { service: entry.service, account: entry.account }, { signal: options.signal, timeoutMs: options.timeoutMs });
    if (typeof result?.password !== 'string') return { ok: false, error: `The keychain item ${entry.service} came back empty` };
    return { ok: true, password: result.password };
  } catch (error) {
    // NativeCallError carries the helper's message, which never holds the secret (Keychain.swift).
    const code = (error as { code?: unknown }).code;
    return { ok: false, error: `${typeof code === 'string' ? `${code}: ` : ''}${error instanceof Error ? error.message : String(error)}` };
  }
}
