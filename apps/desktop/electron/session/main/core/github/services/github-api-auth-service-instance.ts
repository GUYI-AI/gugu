import { providerAccountRegistry } from '@main/core/provider-accounts/provider-account-registry-instance';
import { githubAccountReconciliationService } from '../accounts/github-account-reconciliation-instance';
import { ensureGitHubTokensInVault } from '../accounts/github-token-vault-instance';
import { GitHubApiAuthService } from './github-api-auth-service';
import { githubCliTokenReader } from './github-cli-token-reader-instance';

export const githubApiAuthService = new GitHubApiAuthService(
  providerAccountRegistry,
  githubCliTokenReader,
  async () => {
    await githubAccountReconciliationService.reconcileOnce();
    await ensureGitHubTokensInVault();
  }
);
