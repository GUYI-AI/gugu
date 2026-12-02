import { GitMerge, GitPullRequestArrow, GitPullRequestClosed, GitPullRequestDraft } from '@/lib/icons'
import { type ReactNode } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import { cn } from '@renderer/utils/utils';
import { type PullRequest } from '@shared/core/pull-requests/pull-requests';

type PrStatusIconInput = Pick<PullRequest, 'status' | 'isDraft'>;

export function StatusIcon({ pr }: { pr: PrStatusIconInput }) {
  const { status, isDraft } = pr;
  const renderTooltip = (children: ReactNode, text: string) => {
    return (
      <Tooltip>
        <TooltipTrigger>{children}</TooltipTrigger>
        <TooltipContent>{text}</TooltipContent>
      </Tooltip>
    );
  };

  if (status === 'merged') {
    return renderTooltip(
      <GitMerge className={cn('size-4 shrink-0 text-foreground-merged', 'size-4')} />,
      'Merged'
    );
  }
  if (status === 'closed') {
    return renderTooltip(
      <GitPullRequestClosed className={cn('size-4 shrink-0 text-foreground-error', 'size-4')} />,
      'Closed'
    );
  }
  if (status === 'open' && isDraft) {
    return renderTooltip(
      <GitPullRequestDraft className={cn('size-4 shrink-0 text-foreground-muted', 'size-4')} />,
      'Draft'
    );
  }
  return renderTooltip(
    <GitPullRequestArrow className={cn('size-4 shrink-0 text-foreground-success', 'size-4')} />,
    'Open'
  );
}
