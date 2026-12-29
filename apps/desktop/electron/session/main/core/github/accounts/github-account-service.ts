import type { GitHubAccountSummary, GitHubImportCliAccountsResponse } from '@shared/github';
import { GitHubCliOutdatedError } from '../services/github-cli-token-reader';
import {
  GITHUB_PROVIDER_ID,
  toGitHubAccount,
  type GitHubAccount,
  type GitHubAccountStore,
} from './github-accounts';
import type { GitHubCliAccountImportService } from './github-cli-account-import';

type GitHubAccountServiceStore = Pick<
  GitHubAccountStore,
  'listAccounts' | 'getDefaultAccountId' | 'setDefaultAccount' | 'removeAccount'
>;

type GitHubCliAccountImporter = Pick<GitHubCliAccountImportService, 'importAccounts'>;

export class GitHubAccountService {
  constructor(
    private readonly accountStore: GitHubAccountServiceStore,
    private readonly cliAccountImporter: GitHubCliAccountImporter,
    /** Registers what is not registered yet before the list answers a question (gh's logins, @@@3130). Never rejects. */
    private readonly beforeList: () => Promise<unknown> = async () => {}
  ) {}

  async listAccounts(): Promise<GitHubAccountSummary[]> {
    await this.beforeList();
    return this.storedAccounts();
  }

  /** The list as stored: what an import or a removal answers with, ❌ registering again what was just removed. */
  private async storedAccounts(): Promise<GitHubAccountSummary[]> {
    const [accounts, defaultAccountId] = await Promise.all([
      this.accountStore.listAccounts(GITHUB_PROVIDER_ID),
      this.accountStore.getDefaultAccountId(GITHUB_PROVIDER_ID),
    ]);
    return accounts
      .map(toGitHubAccount)
      .map((account) => this.toAccountSummary(account, defaultAccountId));
  }

  async importCliAccounts(): Promise<Extract<GitHubImportCliAccountsResponse, { success: true }>> {
    let imported: GitHubAccount[] = [];
    let cliOutdated = false;
    try {
      imported = await this.cliAccountImporter.importAccounts();
    } catch (error) {
      if (!(error instanceof GitHubCliOutdatedError)) throw error;
      cliOutdated = true;
    }
    const importedAccountIds = [...new Set(imported.map((account) => account.id))];
    return {
      success: true,
      accounts: await this.storedAccounts(),
      importedAccountIds,
      ...(cliOutdated ? { cliOutdated } : {}),
    };
  }

  async setDefaultAccount(accountId: string): Promise<GitHubAccountSummary | null> {
    const account = await this.accountStore.setDefaultAccount(GITHUB_PROVIDER_ID, accountId);
    if (!account) return null;
    return this.toAccountSummary(toGitHubAccount(account), account.accountId);
  }

  async removeAccount(accountId: string): Promise<GitHubAccountSummary[] | null> {
    const removed = await this.accountStore.removeAccount(GITHUB_PROVIDER_ID, accountId);
    return removed ? this.storedAccounts() : null;
  }

  private toAccountSummary(
    account: GitHubAccount,
    defaultAccountId: string | null
  ): GitHubAccountSummary {
    return {
      accountId: account.id,
      host: account.host,
      login: account.login,
      avatarUrl: account.avatarUrl,
      credentialSource: account.credentialSource,
      isDefault: account.id === defaultAccountId,
    };
  }
}
