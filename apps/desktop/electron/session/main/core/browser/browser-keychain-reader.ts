import type { MacHelperClient } from '../../../../device-actions/native/mac-helper-client';

/**
 * Reading a browser's "Safe Storage" secret on macOS goes through Gugu's own Mac helper (native/mac-helper Keychain.swift,
 * SecItemCopyMatching), not `security find-generic-password`, so macOS's dialogs name Gugu instead of "security". It still
 * asks twice in a row: the item belongs to the browser, and macOS checks its access list and then its partition list.
 *
 * The desktop's main provides the helper (main.ts); the cookie import is reached from the window's entry alone, so the
 * server never reaches this. The secret only passes through: never logged, never in an error, never returned to the page.
 */
type KeychainEntry = { account: string; service: string; timeoutMs?: number };
type KeychainRead = { ok: true; password: string } | { ok: false; error: string };

let getHelper: (() => MacHelperClient | null) | null = null;

export function provideBrowserKeychainHelper(get: () => MacHelperClient | null): void {
  if (getHelper) throw new Error('The browser keychain helper is already provided');
  getHelper = get;
}

/** For sweet-cookie's `macKeychainPassword` (patches/@steipete__sweet-cookie@0.4.4.patch). */
export async function readKeychainThroughHelper(entry: KeychainEntry): Promise<KeychainRead> {
  const helper = getHelper?.();
  if (!helper) return { ok: false, error: 'Gugu’s Mac helper is not available to read the keychain' };
  const ready = helper.available();
  if (!ready.ok) return { ok: false, error: ready.message };
  try {
    const result = await helper.call<{ password?: unknown }>('keychain.genericPassword',
      { service: entry.service, account: entry.account }, entry.timeoutMs ? { timeoutMs: entry.timeoutMs } : {});
    if (typeof result?.password !== 'string') return { ok: false, error: `The keychain item ${entry.service} came back empty` };
    return { ok: true, password: result.password };
  } catch (error) {
    // NativeCallError carries the helper's message, which never holds the secret (Keychain.swift).
    const code = (error as { code?: unknown }).code;
    return { ok: false, error: `${typeof code === 'string' ? `${code}: ` : ''}${error instanceof Error ? error.message : String(error)}` };
  }
}
