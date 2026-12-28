import { useWorkspace, useWorkspaceSurface } from '../../../session-view-context';
import { useNeedsGitHubAccount } from './use-github-account';

/** The branch a pull request can be opened from, with the repository it goes to; null when it cannot. */
export function useOpenablePullRequest(): { repositoryUrl: string; branch: string } | null {
  const workspace = useWorkspace();
  const { prStore } = useWorkspaceSurface();
  const needsAccount = useNeedsGitHubAccount();
  const repositoryUrl = workspace.gitRepository?.pullRequestRepositoryUrl;
  const branch = workspace.gitWorktree.branchName;
  const onBase = workspace.gitRepository?.defaultBranch?.branch === branch;
  const hasOpenPr = prStore?.pullRequests.some((pr) => pr.status === 'open') ?? false;
  return repositoryUrl && branch && !needsAccount && !onBase && !hasOpenPr ? { repositoryUrl, branch } : null;
}
