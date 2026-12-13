import type { GitHubAccountSummary } from '@shared/github';

export function sortGitHubAccountsByDefault(
  accounts: GitHubAccountSummary[]
): GitHubAccountSummary[] {
  return [...accounts].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}
