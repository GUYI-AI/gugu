import { rendererLogger } from '@/lib/log';
import { messageForUser } from '@/lib/userFacingError';
import { ExternalLink } from '@/lib/icons'
import { observer } from 'mobx-react-lite';
import { useCallback, useState } from 'react';
import {
  useSessionViewContext,
  useWorkspaceSurface,
} from '@renderer/features/sessions/session-view-context';
import { PrMergeLine } from '@renderer/lib/components/pr-merge-line';
import { PrNumberBadge } from '@renderer/lib/components/pr-number-badge';
import { StatusIcon } from '@renderer/lib/components/pr-status-icon';
import { PrUrlCopyButton } from '@renderer/lib/components/pr-url-copy-button';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import { type SplitButtonAction } from '@renderer/lib/ui/split-button';
import { ToggleGroup, ToggleGroupItem } from '@renderer/lib/ui/toggle-group';
import { cn } from '@renderer/utils/utils';
import { getPrNumber, type PullRequest } from '@shared/core/pull-requests/pull-requests';
import { PrChecksList } from './checks-list';
import { CommitRangeCommitsList } from './commits-list';
import { PrFilesList } from './files-list';
import { MergeFooter } from './merge-footer';
import { computeMergeUiState } from './merge-ui-state';
import { useKeepPullRequestFresh } from './use-keep-pr-fresh';
import { commitRangeForPullRequest } from './use-commits';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

type MergeMode = 'merge' | 'squash' | 'rebase';

export const PullRequestEntry = observer(function PullRequestEntry({ pr }: { pr: PullRequest }) {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const sessionView = useWorkspaceSurface();
  const prStore = sessionView.prStore!;
  const diffView = sessionView.diffView;
  const [isMerging, setIsMerging] = useState(false);
  const [isMarkingReady, setIsMarkingReady] = useState(false);
  const [bypassRequirements, setBypassRequirements] = useState(false);
  const refreshPr = useCallback((url: string) => prStore.refresh(url), [prStore]);
  const freshWhileShown = useKeepPullRequestFresh(refreshPr, pr.url, pr.status === 'open');
  if (!diffView) return null;
  const tab = diffView.effectivePrTab;
  const isOpen = pr.status === 'open';

  const uiState = computeMergeUiState(pr);
  const shouldBypassRequirements = uiState.canBypassRequirements && bypassRequirements;

  const doMerge = async (strategy: MergeMode, bypassRequirements: boolean) => {
    setIsMerging(true);
    try {
      const result = await prStore.mergePr(pr.url, {
        strategy,
        commitHeadOid: pr.headRefOid,
        bypassRequirements,
      });
      if (!result.success) {
        toast({
          title: translate(bypassRequirements ? 'pr.mergeBypassFailed' : 'pr.mergeFailed'),
          description: messageForUser(result.error),
          variant: 'destructive',
        });
      }
    } finally {
      setIsMerging(false);
    }
  };

  const handleMergeClick = (strategy: MergeMode) => {
    if (uiState.canMerge) {
      void doMerge(strategy, false);
    } else if (shouldBypassRequirements) {
      void doMerge(strategy, true);
    }
  };

  const mergeActions: SplitButtonAction[] = (['merge', 'squash', 'rebase'] as const).map(
    (strategy) => ({
      value: strategy,
      label: translate(shouldBypassRequirements ? `pr.mergeMethod.${strategy}Bypass` : `pr.mergeMethod.${strategy}`),
      description: translate(shouldBypassRequirements ? `pr.mergeMethod.${strategy}BypassHint` : `pr.mergeMethod.${strategy}Hint`),
      action: () => handleMergeClick(strategy),
    })
  );

  return (
    <div ref={freshWhileShown} className={cn('flex min-h-0 flex-1 flex-col border-t border-border')}>
      <div className="flex w-full flex-col gap-2 px-4 py-3">
        <div className="group/header relative flex items-center">
          <button
            className="group relative flex min-w-0 flex-1 items-center gap-2"
            onClick={() => rpc.app.openExternal(pr.url)}
          >
            <StatusIcon pr={pr} />
            <span className="min-w-0 flex-1 truncate text-left text-sm font-normal">{pr.title}</span>
            <div className="transition-opacity duration-[var(--dur-fast,120ms)] group-hover/header:opacity-0 group-header-kbd-focus:opacity-0">
              <PrNumberBadge number={getPrNumber(pr) ?? 0} />
            </div>
            <span className="absolute right-0 flex items-center bg-linear-to-r from-transparent via-background via-25% to-background pl-20 opacity-0 transition-opacity duration-[var(--dur-fast,120ms)] group-hover/header:opacity-100 group-header-kbd-focus:opacity-100">
              <ExternalLink className="size-3.5 text-foreground-muted" />
            </span>
          </button>
          {/* Left of the open mark, over the title's end: the number keeps the page's right edge, and still opens the PR. */}
          <span className="absolute right-8 flex">
            <PrUrlCopyButton url={pr.url} />
          </span>
        </div>
        <PrMergeLine pr={pr} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <ToggleGroup
          value={[tab]}
          size={'xs'}
          className="mx-4 w-auto shrink-0"
          onValueChange={([value]) => {
            if (value) {
              diffView.setPrTab(value as 'files' | 'commits' | 'checks');
            }
          }}
        >
          <ToggleGroupItem className="flex-1 data-pressed:bg-row-selected" value="files" disabled={!isOpen}>
            {translate('pr.files')}
          </ToggleGroupItem>
          <ToggleGroupItem className="flex-1 data-pressed:bg-row-selected" value="commits">
            {translate('pr.commits')}
          </ToggleGroupItem>
          <ToggleGroupItem className="flex-1 data-pressed:bg-row-selected" value="checks">
            {translate('pr.checks')}
          </ToggleGroupItem>
        </ToggleGroup>
        {/* Its rows hang their hover band 8 outside the page's edges, as the lists above do. */}
        {/* The files and commits tabs scroll inside their lists; checks scroll here. */}
        <div className={cn('min-h-0 flex-1 overflow-y-auto px-1', tab === 'checks' && '[scrollbar-gutter:stable] pointer-fine:pr-0')}>
          {tab === 'files' && <PrFilesList pr={pr} />}
          {tab === 'commits' && <CommitRangeCommitsList range={commitRangeForPullRequest(pr)} />}
          {tab === 'checks' && <PrChecksList projectId={projectId} pr={pr} />}
        </div>
      </div>
      {pr.status === 'open' && (
        <MergeFooter
          uiState={uiState}
          mergeActions={mergeActions}
          isMerging={isMerging}
          isMarkingReady={isMarkingReady}
          bypassRequirements={bypassRequirements}
          onMarkReady={() => {
            setIsMarkingReady(true);
            prStore
              .markReadyForReview(pr.url)
              .catch((error) => { rendererLogger('actions/pr-entry').error({ error: error }, 'action failed');
                toast({
                  title: translate('pr.markReadyFailed'),
                  description: messageForUser(error),
                  variant: 'destructive',
                });
              })
              .finally(() => setIsMarkingReady(false));
          }}
          onBypassRequirementsChange={setBypassRequirements}
        />
      )}
    </div>
  );
});
