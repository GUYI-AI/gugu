import { vaultCredentialOf } from '@main/core/provider-accounts/provider-account-registry';
import { providerAccountRegistry } from '@main/core/provider-accounts/provider-account-registry-instance';
import { log } from '@main/lib/logger';
import { deviceKind } from '../../../../../../shared/device-kind';
import { hostPasswordVault } from '@main/core/password-vault/host-password-vault';
import { GITHUB_PROVIDER_ID, moveGitHubTokensIntoVault, toGitHubAccount, type GitHubTokenVault } from './github-accounts';

/** This process has no window: a gugu server, or an account's own process on a computer. */
const noWindow = process.env.GUGU_SERVER_MODE === '1';
/** Null on a gugu server: it has no vault (desktop-host-wiring.ts), so a token stays in its own encrypted store. */
export const githubTokenVault: GitHubTokenVault | null = noWindow && deviceKind() === 'server' ? null : {
  save: async (input, credentialId) => hostPasswordVault.save(input, credentialId),
};

let moving: Promise<void> | null = null;

/**
 * Run the upgrade move once per process; a failure is logged and the next GitHub read tries again. Not in an account's own
 * process: a token kept in its store works from there, and moves when the person signs in again.
 */
export function ensureGitHubTokensInVault(): Promise<void> {
  if (!githubTokenVault || noWindow) return Promise.resolve();
  moving ??= moveGitHubTokensIntoVault(providerAccountRegistry, githubTokenVault).then(
    (moved) => {
      if (moved) log.info(`Moved ${moved} GitHub token(s) into the password vault`);
    },
    (error: unknown) => {
      moving = null;
      log.error('Moving GitHub tokens into the password vault failed; retrying on the next GitHub read', error);
    }
  );
  return moving;
}

/** The vault credential behind the connector's default GitHub account on `site`, if its token is kept there. */
export async function githubDefaultCredential(site: string): Promise<string | null> {
  await ensureGitHubTokensInVault();
  const defaultId = await providerAccountRegistry.getDefaultAccountId(GITHUB_PROVIDER_ID);
  const row = defaultId ? await providerAccountRegistry.getAccount(GITHUB_PROVIDER_ID, defaultId) : null;
  if (!row || toGitHubAccount(row).host !== site) return null;
  return vaultCredentialOf(row.credentialRef);
}
