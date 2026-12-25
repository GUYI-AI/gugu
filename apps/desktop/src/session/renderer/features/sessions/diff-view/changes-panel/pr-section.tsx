import { prErrorText } from '@renderer/features/sessions/diff-view/pr-error-text';
import { messageForUser } from '@/lib/userFacingError';
import { Plus, RefreshCw } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { observer } from 'mobx-react-lite';
import { getPrSyncStore } from '@renderer/features/projects/stores/project-selectors';
import { useToast } from '@renderer/lib/hooks/use-toast';
import { useGitHubAccounts } from '@renderer/lib/hooks/useGithubAccounts';
import { rpc } from '@renderer/lib/ipc';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import { EmptyState } from '@renderer/lib/ui/empty-state';
import { SplitButton, type SplitButtonAction } from '@renderer/lib/ui/split-button';
import { PrNumberBadge } from '@renderer/lib/components/pr-number-badge';
import { StatusIcon } from '@renderer/lib/components/pr-status-icon';
import { getPrNumber, type PrSyncProgress } from '@shared/core/pull-requests/pull-requests';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import {
  useSessionViewContext,
  useWorkspace,
  useWorkspaceId,
  useWorkspaceSurface,
} from '../../session-view-context';
import { ChangesViewModeToggle } from './components/changes-view-mode-toggle';
import { PullRequestEntry } from './components/pr-entry/pr-entry';
import { useLocalBranches } from './local-branch';
import { SectionHeader } from './components/section-header';
import { useChangesViewMode } from './hooks/use-changes-view-mode';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** No GitHub account connected, or the last reading of pull requests found none it could use; until either says so, there is one. */
export function useNeedsGitHubAccount(state: PrSyncProgress | undefined): boolean {
  const accounts = useGitHubAccounts();
  if (accounts.state === 'value' && accounts.value.length === 0) return true;
  return state?.status === 'error' && Boolean(state.noAccount || state.accountRemoved || state.signedOutLogin);
}

export const PullRequestsSection = observer(function PullRequestsSection({
  collapsed,
  onToggleCollapsed,
}: {
  collapsed: boolean;
  onToggleCollapsed: () => void;
}) {
  const { translate } = useSessionMessages();
  const { projectId, sessionId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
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
  const showCreatePrModal = useShowModal('createPrModal');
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

  const needsAccount = useNeedsGitHubAccount(syncState);
  const noAccount = (syncState?.status === 'error' && syncState.noAccount) || (needsAccount && !syncError);

  const onCreatePr =
    sessionBranch && repositoryUrl
      ? () =>
          showCreatePrModal({
            projectId,
            sessionId,
            repositoryUrl,
            branchName: sessionBranch,
            draft: false,
            workspaceId,
            suggestedTitle: branches?.lastCommit?.subject,
            onSuccess: () => {},
          })
      : undefined;

  const onCreateDraftPr =
    sessionBranch && repositoryUrl
      ? () =>
          showCreatePrModal({
            projectId,
            sessionId,
            repositoryUrl,
            branchName: sessionBranch,
            draft: true,
            workspaceId,
            suggestedTitle: branches?.lastCommit?.subject,
            onSuccess: () => {},
          })
      : undefined;

  const prActions: SplitButtonAction[] = [
    { value: 'create-pr', label: translate('pr.create'), action: () => onCreatePr?.() },
    { value: 'create-draft-pr', label: translate('pr.createDraft'), action: () => onCreateDraftPr?.() },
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
                  disabled={hasOpenPr || onBase || needsAccount || !onCreatePr || !onCreateDraftPr}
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
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {currentPr ? (
          <PullRequestEntry key={currentPr.url} pr={currentPr} />
        ) : pullRequests.length === 0 ? (
          <EmptyState
            label={translate(noAccount ? 'pr.noAccount' : syncError ? 'pr.loadFailed' : 'pr.none')}
            description={noAccount ? translate('pr.noAccountHint') : syncError ?? translate(onBase ? 'git.createBranchFirst' : 'pr.noneHint')}
            action={needsAccount && <Button size="xs" variant="outline" onClick={() => showConnectGitHub({})}>{translate('pr.connectGitHub')}</Button>}
          />
        ) : null}
      </div>
    </>
  );
});
