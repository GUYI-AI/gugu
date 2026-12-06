import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { directoryLinkType, linkPersonHome } from '@gugu/session-core/agents/plugins/helpers';

/** A saved account keeps its sign-in as a file in its own vault, never in the shared OS keyring. Apply only to an explicitly
 * saved account; the native CLI account keeps its existing storage and environment.
 * `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` is the switch agy honours (its log: "Using file-based token storage because
 * AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set"). SSH mode alone stopped being enough in agy 1.5.16 ("when your login Keychain
 * is unlocked, `agy` now reuses it"): on macOS a second account's sign-in went into the shared keychain item, replacing
 * the first account and leaving its vault without a token. SSH_CONNECTION stays for agy before the switch existed
 * (https://github.com/google-antigravity/antigravity-cli/issues/1610) and as the saved-account marker the plugin reads.
 */
export const ANTIGRAVITY_ACCOUNT_ENV = {
  SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 2',
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
} as const;

/** Keep native history and customizations in the managed root; each account owns only its sign-in/settings. */
export async function ensureAntigravityVault(root: string, managed: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const relative of ['config', 'skills']) await share(relative);
  for (const product of ['antigravity-cli', 'antigravity-acp']) {
    await mkdir(join(root, product), { recursive: true, mode: 0o700 });
    for (const entry of ['conversations', 'brain']) await share(`${product}/${entry}`);
  }
  // An account's own home runs agy with HOME swapped like the managed one: the same links back to the person's home.
  await linkPersonHome(dirname(root), { HOME: dirname(root) }, homedir());
  // A new subscription account must not inherit an API-key provider selection.
  await writeFile(join(root, 'antigravity-cli/settings.json'), '{}\n', { flag: 'wx', mode: 0o600 })
    .catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
  async function share(relative: string) {
    const source = join(managed, relative);
    await mkdir(source, { recursive: true, mode: 0o700 });
    await symlink(source, join(root, relative), directoryLinkType(source))
      .catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
  }
}

export async function antigravitySignInSaved(root: string): Promise<boolean> {
  try {
    const stored: { token?: { refresh_token?: unknown } | null } | null = JSON.parse(await readFile(join(root, 'antigravity-cli/antigravity-oauth-token'), 'utf8'));
    return typeof stored?.token?.refresh_token === 'string' && !!stored.token.refresh_token.trim();
  } catch { return false; }
}
