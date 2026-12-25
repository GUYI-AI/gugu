import { prErrorText } from '@renderer/features/sessions/diff-view/pr-error-text';
import { messageForUser } from '@/lib/userFacingError';
import { Plus, RefreshCw } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { observer } from 'mobx-react-lite';
import { getPrSyncStore } from '@renderer/features/projects/stores/project-selectors';
import { useToast } from '@renderer/lib/hooks/use-toast';
import { useGitHubAccounts } from '@renderer/lib/hooks/useGithubAccounts';
import { useEffect } from 'react';
import { valueOf } from '@/lib/replica';
import { rpc } from '@renderer/lib/ipc';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import { EmptyState } from '@renderer/lib/ui/empty-state';
import { SplitButton, type SplitButtonAction } from '@renderer/lib/ui/split-button';
import { PrNumberBadge } from '@renderer/lib/components/pr-number-badge';
import { StatusIcon } from '@renderer/lib/components/pr-status-icon';
import { getPrNumber } from '@shared/core/pull-requests/pull-requests';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import {
  useSessionViewContext,
  useWorkspace,
  useWorkspaceSurface,
} from '../../session-view-context';
import { ChangesViewModeToggle } from './components/changes-view-mode-toggle';
import { PrComposer } from './components/pr-entry/pr-composer';
import { PullRequestEntry } from './components/pr-entry/pr-entry';
import { useLocalBranches } from './local-branch';
import { SectionHeader } from './components/section-header';
import { useChangesViewMode } from './hooks/use-changes-view-mode';
import { useNeedsGitHubAccount, useProjectLibraryHost } from './hooks/use-github-account';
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
  const workspace = useWorkspace();
  const sessionView = useWorkspaceSurface();
  const prStore = sessionView.prStore;
  const repositoryUrl = workspace.gitRepository?.pullRequestRepositoryUrl ?? null;
  const sessionBranch = workspace.gitWorktree.branchName;
  const pullRequests = prStore?.pullRequests ?? [];
  const currentPr = prStore?.currentPr;
  const onBase = workspace.gitRepository?.defaultBranch?.branch === sessionBranch;
  const branches = useLocalBranches();
  const showConnectGitHub = useShowModal('githubConnectModal');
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
    : syncState.noAccount ? translate('pr.noAccount')
    : (syncState.error ?? translate('pr.syncFailed'));

  const needsAccount = useNeedsGitHubAccount();
  const host = useProjectLibraryHost();
  const accounts = useGitHubAccounts(host);
  const connected = valueOf(accounts)?.map((account) => account.accountId).join();
  // An account connected since the last reading that found none: read again.
  useEffect(() => {
    if (connected && syncState?.status === 'error' && (syncState.noAccount || syncState.accountRemoved)) {
      void rpc.pullRequests.syncPullRequests(projectId);
    }
    // Only a change of accounts starts it: a reading that fails again must not ask again.
  }, [connected, projectId]);
  const noAccount = (syncState?.status === 'error' && syncState.noAccount) || (needsAccount && !syncError);

  const openComposer =
    changesView && composer && sessionBranch && repositoryUrl
      ? (asDraft: boolean) => {
          composer.openComposer(sessionBranch);
          composer.setAsDraft(asDraft);
          changesView.showPrComposer();
        }
      : undefined;

  const prActions: SplitButtonAction[] = [
    { value: 'create-pr', label: translate('pr.create'), action: () => openComposer?.(false) },
    { value: 'create-draft-pr', label: translate('pr.createDraft'), action: () => openComposer?.(true) },
  ];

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
  // Read before the page can say there is none.
  const createPrTooltip = translate(onBase ? 'git.createBranchFirst' : hasOpenPr ? 'pr.alreadyOpen' : 'pr.createHint');

  // Shown by itself once the branch has commits of its own and no pull request; the header button opens it otherwise.
  const asked = composer !== undefined && composer.branch === sessionBranch && (composer.open || composer.created !== null);
  const composing = composer && sessionBranch && repositoryUrl && !onBase && !needsAccount && !hasOpenPr
    && (asked || branches?.ahead)
    && (!currentPr || (composer.open && composer.branch === sessionBranch));

  return (
    <>
      <SectionHeader
        label={currentPr && collapsed ? currentPr.title : translate('changes.pullRequests')}
        count={syncError && !currentPr ? undefined : pullRequests.length}
        lead={currentPr && collapsed ? <><StatusIcon pr={currentPr} /><PrNumberBadge number={getPrNumber(currentPr) ?? 0} /></> : undefined}
        collapsed={collapsed}
        onToggleCollapsed={onToggleCollapsed}
        actions={
          <>
            {currentPr && !collapsed && (
              <ChangesViewModeToggle
                value={viewMode}
                onChange={setViewMode}
                label={translate('pr.pullRequestFiles')}
              />
            )}
            <Tooltip>
              <TooltipTrigger>
                <SplitButton
                  variant="outline"
                  size="xs"
                  actions={prActions}
                  disabled={hasOpenPr || onBase || needsAccount || !openComposer}
                  icon={<Plus className="size-3" />}
                />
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
          <PrComposer composer={composer} repositoryUrl={repositoryUrl} branchName={sessionBranch} />
        ) : currentPr ? (
          <PullRequestEntry key={currentPr.url} pr={currentPr} />
        ) : pullRequests.length === 0 ? (
          <EmptyState
            label={translate(noAccount ? 'pr.noAccount' : syncError ? 'pr.loadFailed' : 'pr.none')}
            description={noAccount ? translate('pr.noAccountHint') : syncError ?? translate(onBase ? 'git.createBranchFirst' : 'pr.noneHint')}
            action={needsAccount && <Button size="xs" variant="outline" onClick={() => showConnectGitHub(host.remote ? { host } : {})}>{translate('pr.connectGitHub')}</Button>}
          />
        ) : null}
      </div>
    </>
  );
});
