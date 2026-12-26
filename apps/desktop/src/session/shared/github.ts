export interface GitHubUser {
  id: number;
  login: string;
  name: string;
  email: string;
  avatar_url: string;
}

export type GitHubTokenSource = 'secure_storage' | 'cli' | 'emdash_oauth' | 'device_flow' | null;

export type GitHubCredentialSource = Exclude<GitHubTokenSource, null>;

export interface GitHubAccountSummary {
  accountId: string;
  host: string;
  login: string;
  avatarUrl: string;
  credentialSource: GitHubCredentialSource;
  isDefault: boolean;
}

export type GitHubAccountState = {
  connected: boolean;
  accounts: GitHubAccountSummary[];
  defaultAccountId: string | null;
};

export type GitHubSetDefaultAccountResponse =
  | { success: true; account: GitHubAccountSummary }
  | { success: false; error: string };

export type GitHubImportCliAccountsResponse =
  // `cliOutdated`: that computer's gh is too old to be read, so nothing was imported.
  | { success: true; accounts: GitHubAccountSummary[]; importedAccountIds: string[]; cliOutdated?: boolean }
  | { success: false; error: string };

export type GitHubRemoveAccountResponse =
  | { success: true; accounts: GitHubAccountSummary[] }
  | { success: false; error: string };

export type GitHubAuthResponse =
  | { success: true; account: GitHubAccountSummary; user?: GitHubUser }
  | { success: false; error: string };
