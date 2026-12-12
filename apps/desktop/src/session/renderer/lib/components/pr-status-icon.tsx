import { GitMerge, GitPullRequestArrow, GitPullRequestClosed, GitPullRequestDraft } from '@/lib/icons'
import { type ReactNode } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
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
      <GitMerge className="size-4 shrink-0 text-foreground-merged" />,
      'Merged'
    );
  }
  if (status === 'closed') {
    return renderTooltip(
      <GitPullRequestClosed className="size-4 shrink-0 text-foreground-error" />,
      'Closed'
    );
  }
  if (status === 'open' && isDraft) {
    return renderTooltip(
      <GitPullRequestDraft className="size-4 shrink-0 text-foreground-muted" />,
      'Draft'
    );
  }
  return renderTooltip(
    <GitPullRequestArrow className="size-4 shrink-0 text-foreground-success" />,
    'Open'
  );
}
