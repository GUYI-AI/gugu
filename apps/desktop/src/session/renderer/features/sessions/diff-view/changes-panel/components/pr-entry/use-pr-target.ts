import type { GitBranchRef } from '@gugu/session-core/git';
import { useMemo } from 'react';
import { getGitRepositoryStore } from '@renderer/features/projects/stores/project-selectors';
import type { PrComposerStore } from '@renderer/features/sessions/diff-view/stores/pr-composer-store';
import { useSessionViewContext, useWorkspace, useWorkspaceId } from '@renderer/features/sessions/session-view-context';
import { parseRepositoryRef } from '@shared/repository-ref';
import { resolveInitialBaseBranch } from './base-branch';
import { getTargetRemotes, resolveCreatePrTargetRemote } from './target-remote';
import { useCommits } from './use-commits';

/** `feat/add-pr-composer` → `Add pr composer`. */
function titleFromBranch(branch: string): string {
  const words = (branch.split('/').pop() ?? branch).replace(/[-_]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : branch;
}

/** What the branch has that the base does not. */
function useOwnCommits(base: GitBranchRef | undefined, branchName: string | null) {
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const headOid = useWorkspace().gitWorktree.headOid;
  const baseOid = getGitRepositoryStore(projectId)?.remoteBranches.find(
    (branch) => base?.type === 'remote' && branch.branch === base.branch && branch.remote.name === base.remote.name
  )?.oid;
  const { first } = useCommits(
    projectId,
    workspaceId,
    baseOid && headOid ? { source: 'branch', baseRefOid: baseOid, headRefOid: headOid } : undefined
  );
  const own = first.state === 'value' ? first.value : null;
  return {
    /** Commits the base does not have; null until read. */
    ownCommits: own?.aheadCount ?? null,
    /** The newest of those commits says more about the change than the branch name. */
    suggestedTitle: own?.commits[0]?.subject || titleFromBranch(branchName ?? ''),
  };
}

/**
 * Where a pull request from this branch goes and what it would carry. Whether the composer shows by itself, what it is
 * titled, what is compared and what "Create" sends all come from this one base, on the remote.
 */
export function usePrTarget(composer: PrComposerStore | undefined, repositoryUrl: string | null, branchName: string | null) {
  const { projectId } = useSessionViewContext();
  const repo = getGitRepositoryStore(projectId);
  const isOnRemote = branchName ? (repo?.isBranchOnRemote(branchName) ?? false) : false;
  const unpushed = branchName ? (repo?.getBranchDivergence(branchName)?.ahead ?? 0) : 0;
  const projectRemoteName = repo?.baseRemote.name ?? 'origin';
  const fallbackRepository = useMemo(() => parseRepositoryRef(repositoryUrl ?? ''), [repositoryUrl]);
  const targetRemotes = useMemo(
    () => (fallbackRepository ? getTargetRemotes(repo?.remotes ?? [], { host: fallbackRepository.host }) : []),
    [fallbackRepository, repo?.remotes]
  );
  const targetRemote = resolveCreatePrTargetRemote({
    options: targetRemotes,
    projectRemoteName,
    selectedRemoteName: composer?.targetRemoteName ?? undefined,
    fallbackRepositoryUrl: repositoryUrl ?? undefined,
  });
  const base: GitBranchRef | undefined =
    composer?.baseOverride ??
    resolveInitialBaseBranch(
      repo?.remoteBranches ?? [],
      undefined,
      repo?.defaultBranch,
      targetRemote?.remote.name ?? projectRemoteName
    );
  return {
    isOnRemote,
    needsPush: !isOnRemote || unpushed > 0,
    pushRemote: repo?.pushRemote,
    targetRemotes,
    targetRemote,
    targetRepositoryUrl: targetRemote?.repository.repositoryUrl ?? fallbackRepository?.repositoryUrl ?? null,
    base,
    ...useOwnCommits(base, branchName),
  };
}

export type PrTarget = ReturnType<typeof usePrTarget>;
