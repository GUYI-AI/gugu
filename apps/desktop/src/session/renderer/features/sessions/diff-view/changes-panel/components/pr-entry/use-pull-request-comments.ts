import { prErrorText } from '@renderer/features/sessions/diff-view/pr-error-text';
import { ofMachine, replica, useReplica, type Reading } from '@/lib/replica';
import { rpc } from '@renderer/lib/ipc';
import {
  getPrNumber,
  type PullRequest,
  type PullRequestComment,
} from '@shared/core/pull-requests/pull-requests';

/** A pull request's comments on its host (GitHub): no push, so read when shown and when asked for. */
const pullRequestComments = replica({
  name: 'pullRequestComments',
  ...ofMachine,
  read: async (_owner, projectId: string, repositoryUrl: string, prNumber: number): Promise<PullRequestComment[]> => {
    const response = await rpc.pullRequests.getPullRequestComments(projectId, repositoryUrl, prNumber);
    if (!response.success) throw new Error(prErrorText(response.error));
    return response.data.comments;
  },
  fresh: 30_000,
});

/** `null`: it has no number on its host. */
export function usePullRequestComments(projectId: string, pr: PullRequest): Reading<PullRequestComment[]> | null {
  const prNumber = getPrNumber(pr);
  const reading = useReplica(pullRequestComments, prNumber === null ? null : [projectId, pr.repositoryUrl, prNumber]);
  return prNumber === null ? null : reading;
}
