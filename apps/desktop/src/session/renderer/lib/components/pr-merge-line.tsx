import { ArrowRight } from '@/lib/icons'
import { GitBranch } from '@/lib/icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import type { PullRequest } from '@shared/core/pull-requests/pull-requests';
import { parseRepositoryRef } from '@shared/repository-ref';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';

const ACTION: Record<PullRequest['status'], SessionMessageLookupKey> = {
  open: 'pr.mergeLine.open',
  merged: 'pr.mergeLine.merged',
  closed: 'pr.mergeLine.closed',
};

export function PrMergeLine({ pr }: { pr: PullRequest }) {
  const { translate } = useSessionMessages();
  const author = pr.author?.userName;
  const baseOwner = parseRepositoryRef(pr.repositoryUrl)?.owner;
  const baseBranch = pr.baseRefName;
  const headOwner = parseRepositoryRef(pr.headRepositoryUrl)?.owner ?? author;
  const headBranch = pr.headRefName;

  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-foreground-muted">
      <div className="flex flex-wrap items-center gap-x-1">
        {author && <span className="font-medium">{author}</span>}
        <span>{translate(ACTION[pr.status])}</span>
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <PrBranchBadge owner={headOwner} branch={headBranch} />
        <ArrowRight className="size-3 shrink-0 text-foreground-passive" />
        <PrBranchBadge owner={baseOwner} branch={baseBranch} />
      </div>
    </div>
  );
}

function PrBranchBadge({ owner, branch }: { owner?: string; branch: string }) {
  const name = owner ? `${owner}:${branch}` : branch;
  return (
    <Tooltip>
      <TooltipTrigger className="min-w-0">
        <span className="flex min-w-0 items-center gap-1 py-0.5 font-mono text-tiny font-medium">
          <GitBranch className="size-3 shrink-0" />
          <span className="truncate">{name}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  );
}
