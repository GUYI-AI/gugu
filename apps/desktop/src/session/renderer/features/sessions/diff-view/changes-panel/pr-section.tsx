import { prErrorText } from '@renderer/features/sessions/diff-view/pr-error-text';
import { messageForUser } from '@/lib/userFacingError';
import { Plus, RefreshCw } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { observer } from 'mobx-react-lite';
import { getPrSyncStore } from '@renderer/features/projects/stores/project-selectors';
import { useToast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import { Button } from '@renderer/lib/ui/button';
import { EmptyState } from '@renderer/lib/ui/empty-state';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { Unknown } from '@/components/ui/Unknown';
import { retryOf } from '@/lib/replica';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import {
  useSessionViewContext,
  useWorkspace,
  useWorkspaceId,
  useWorkspaceSurface,
} from '../../session-view-context';
import { ChangesViewModeToggle } from './components/changes-view-mode-toggle';
import { CommitRangeCommitsList } from './components/pr-entry/commits-list';
import { PrComposer } from './components/pr-entry/pr-composer';
import { PullRequestEntry } from './components/pr-entry/pr-entry';
import { type CommitRange, useCommits } from './components/pr-entry/use-commits';
import { SectionHeader } from './components/section-header';
import { useChangesViewMode } from './hooks/use-changes-view-mode';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';

export const PullRequestsSection = observer(function PullRequestsSection({
  collapsed,
  onToggleCollapsed,
}: {
  collapsed: boolean;
  onToggleCollapsed: () => void;
}) {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspace();
  const sessionView = useWorkspaceSurface();
  const prStore = sessionView.prStore;
  const repositoryUrl = workspace.gitRepository?.pullRequestRepositoryUrl ?? null;
  const sessionBranch = workspace.gitWorktree.branchName;
  const pullRequests = prStore?.pullRequests ?? [];
  const currentPr = prStore?.currentPr;
  const defaultBranch = workspace.gitRepository?.defaultBranch;
  const headOid = workspace.gitWorktree.headOid;
  const branchCommitRange: CommitRange | undefined =
    !currentPr && defaultBranch?.oid && headOid && defaultBranch.oid !== headOid
      ? {
          source: 'branch',
          baseRefOid: defaultBranch.oid,
          headRefOid: headOid,
        }
      : undefined;
  const branchCommits = useCommits(projectId, workspaceId, branchCommitRange);
  const branchHead = branchCommitRange ? branchCommits.first : undefined;
  const changesView = sessionView.diffView?.changesView;
  const composer = changesView?.prComposer;
  const { toast } = useToast();
  const prSyncStore = getPrSyncStore(projectId);

  const hasOpenPr = pullRequests.some((p) => p.status === 'open');
  const isRefreshing = repositoryUrl ? (prSyncStore?.isSyncing(repositoryUrl) ?? false) : false;
  const syncState = repositoryUrl ? prSyncStore?.getState(repositoryUrl) : undefined;
  const syncError = syncState?.status !== 'error' ? null
    : syncState.signedOutLogin ? translate('pr.signInExpired', { login: syncState.signedOutLogin })
    : syncState.accountRemoved ? translate('pr.accountRemoved')
    : (syncState.error ?? translate('pr.syncFailed'));

  const openComposer = () => {
    composer?.openComposer(sessionBranch ?? '');
    changesView?.showPrComposer();
  };

  const handleRefresh = async () => {
    try {
      const result = await rpc.pullRequests.syncPullRequests(projectId);
      if (!result.success) {
        toast({
          title: translate('pr.refreshFailed'),
          description: messageForUser(prErrorText(result.error)),
          variant: 'destructive',
        });
      }
    } catch (error) {
      toast({
        title: translate('pr.refreshFailed'),
        description: messageForUser(error),
        variant: 'destructive',
      });
    }
  };

  const { mode: viewMode, setMode: setViewMode } = useChangesViewMode('pr');
  const branchUnread = branchHead !== undefined && branchHead.state !== 'value';
  const branchCommitCount = branchHead?.state === 'value' ? branchHead.value.aheadCount : null;
  const showBranchCommits = branchCommitCount !== null && branchCommitCount > 0;
  const sectionLabel = branchHead?.state === 'unknown'
    ? null
    : translate(showBranchCommits || branchHead?.state === 'error' ? 'changes.branchCommits' : 'changes.pullRequests');
  const sectionCount = branchUnread ? null : showBranchCommits ? branchCommitCount : pullRequests.length;
  const canCompose = Boolean(composer && sessionBranch && repositoryUrl);
  // Shown by itself once the branch has commits of its own and no pull request; the header button opens it otherwise.
  const composing = composer && sessionBranch && repositoryUrl && !hasOpenPr
    && ((composer.branch === sessionBranch && (composer.open || composer.created)) || showBranchCommits)
    && (!currentPr || (composer.open && composer.branch === sessionBranch));
  const createPrTooltip = !repositoryUrl
    ? translate('pr.unavailable')
    : translate(hasOpenPr ? 'pr.alreadyOpen' : 'pr.createHint');

  return (
    <>
      <SectionHeader
        label={sectionLabel}
        count={sectionCount}
        collapsed={collapsed}
        onToggleCollapsed={onToggleCollapsed}
        actions={
          <>
            {currentPr && (
              <ChangesViewModeToggle
                value={viewMode}
                onChange={setViewMode}
                label={translate('pr.pullRequestFiles')}
              />
            )}
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>
                <Button
                  variant="outline"
                  size="icon-xs"
                  aria-label={translate('pr.create')}
                  onClick={openComposer}
                  disabled={hasOpenPr || !canCompose}
                >
                  <Plus className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{createPrTooltip}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>
                <Button
                  variant="outline"
                  size="icon-xs"
                  onClick={() => void handleRefresh()}
                  disabled={isRefreshing}
                >
                  {isRefreshing ? <LoadingIndicator size="inline" /> : <RefreshCw className="size-3" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{translate('pr.refresh')}</TooltipContent>
            </Tooltip>
          </>
        }
      />
      <div className={cn('flex min-h-0 flex-1 flex-col', composing ? 'overflow-y-auto' : 'overflow-hidden')}>
        {composing ? (
          <>
            <PrComposer composer={composer} repositoryUrl={repositoryUrl} branchName={sessionBranch} />
            {showBranchCommits && branchCommitRange && (
              <div className="flex min-h-40 flex-1 flex-col">
                <BranchCommitsEntry range={branchCommitRange} />
              </div>
            )}
          </>
        ) : currentPr ? (
          <PullRequestEntry key={currentPr.url} pr={currentPr} />
        ) : branchHead?.state === 'unknown' ? (
          <div className="border-t border-border px-4 py-2">
            <Unknown className="h-[39px] w-full" />
          </div>
        ) : branchHead?.state === 'error' ? (
          <ReadFailedLine
            className="border-t border-border px-4 py-2"
            message={translate('pr.commitsFailed')}
            onRetry={retryOf(branchHead)}
          />
        ) : showBranchCommits && branchCommitRange ? (
          <BranchCommitsEntry range={branchCommitRange} />
        ) : !repositoryUrl ? (
          <EmptyState
            label={translate('pr.unavailable')}
            description={translate('pr.unavailableHint')}
          />
        ) : pullRequests.length === 0 ? (
          <EmptyState
            label={translate(syncError ? 'pr.loadFailed' : 'pr.none')}
            description={syncError ?? translate('pr.noneHint')}
          />
        ) : null}
      </div>
    </>
  );
});

function BranchCommitsEntry({ range }: { range: CommitRange }) {
  const { translate } = useSessionMessages();
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-border">
      <div className="min-h-0 flex-1 px-1">
        <CommitRangeCommitsList range={range} emptyState={{ label: translate('pr.noCommits'), description: translate('pr.noBranchCommits') }} />
      </div>
    </div>
  );
}
