import type { GitChange } from '@gugu/session-core/git';
import { Plus, Undo2 } from '@/lib/icons'
import { observer } from 'mobx-react-lite';
import { notify } from '@/lib/notices';
import { activeDiffResource } from '@renderer/features/sessions/diff-view/pane-selectors';
import {
  useSessionViewContext,
  useWorkspace,
  useWorkspaceId,
  useWorkspaceSurface,
} from '@renderer/features/sessions/session-view-context';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import { EmptyState } from '@renderer/lib/ui/empty-state';
import { HEAD_REF } from '@shared/core/git/types';
import { commitRef } from '@shared/core/git/utils';
import { vcsFailureText } from '../../vcs-failure';
import { ActionCard } from './components/action-card';
import { ChangesListOrTree } from './components/changes-list-or-tree';
import { ChangesViewModeToggle } from './components/changes-view-mode-toggle';
import { CommitCard } from './components/commit-card';
import { useLocalBranches } from './local-branch';
import { SectionHeader } from './components/section-header';
import { useChangesViewMode } from './hooks/use-changes-view-mode';
import { usePrefetchDiffModels } from './hooks/use-prefetch-diff-models';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

export const UnstagedSection = observer(function UnstagedSection() {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const sessionView = useWorkspaceSurface();
  const workspace = useWorkspace();
  const git = workspace.gitWorktree;
  const diffView = sessionView.diffView;
  const changesView = diffView?.changesView;

  const changes = changesView?.held?.changes ?? git.unstagedFileChanges;
  const hasChanges = changes.length > 0;
  const hasStagedChanges = !changesView?.held && git.stagedFileChanges.length > 0;

  const _activeDiff = activeDiffResource(sessionView.activePane);
  const activePath = _activeDiff?.diffGroup === 'disk' ? _activeDiff.path : undefined;

  const prefetch = usePrefetchDiffModels(projectId, workspaceId, 'disk', HEAD_REF);

  const { mode: viewMode, setMode: setViewMode } = useChangesViewMode('unstaged');

  const branches = useLocalBranches();
  const showConfirmActionModal = useShowModal('confirmActionModal');

  if (!diffView || !changesView) return null;

  const handleSelectChange = (change: GitChange) => {
    sessionView.activePane.open(
      'diff',
      {
        activeFile: {
          path: change.path,
          type: 'disk',
          group: 'disk',
          originalRef: commitRef('HEAD'),
        },
        status: change.status,
      },
      { intent: 'navigate' }
    );
  };

  const handleDoubleClickChange = (change: GitChange) => {
    sessionView.activePane.open(
      'diff',
      {
        activeFile: {
          path: change.path,
          type: 'disk',
          group: 'disk',
          originalRef: commitRef('HEAD'),
        },
        status: change.status,
      },
      { intent: 'newTab' }
    );
  };

  const handleDiscardSelection = () => {
    const paths = [...changesView.unstagedSelection];
    showConfirmActionModal({
      title: translate('changes.discardSelectedTitle'),
      variant: 'destructive',
      description: translate('changes.discardSelectedConfirm'),
      onSuccess: () => {
        void (async () => {
          const result = await git.discardFiles(paths);
          if (!result.success) {
            notify({ title: vcsFailureText('discard', result.error, translate, 'changes.discardFailed'), tier: 'error' });
            return;
          }
          changesView.removeUnstagedSelection(paths);
        })();
      },
    });
  };

  const handleDiscardAll = () => {
    showConfirmActionModal({
      title: translate('changes.discardAllChanges'),
      variant: 'destructive',
      description: translate('changes.discardAllConfirm'),
      onSuccess: () =>
        void git.discardAllFiles().then((result) => {
          if (!result.success) {
            notify({ title: vcsFailureText('discard', result.error, translate, 'changes.discardFailed'), tier: 'error' });
          }
        }),
    });
  };

  const handleStageSelection = () => {
    const paths = [...changesView.unstagedSelection];
    void git.stageFiles(paths).then((result) => {
      if (!result.success) {
        notify({ title: vcsFailureText('stage', result.error, translate, 'changes.stageFailed'), tier: 'error' });
        return;
      }
      changesView.removeUnstagedSelection(paths);
    });
  };

  const handleStageAll = () => {
    void git.stageAllFiles().then((result) => {
      if (!result.success) {
        notify({ title: vcsFailureText('stage', result.error, translate, 'changes.stageFailed'), tier: 'error' });
      }
    });
  };

  return (
    <>
      <SectionHeader
        label={translate('changes.changed')}
        collapsed={!changesView.expandedSections.unstaged}
        onToggleCollapsed={() => changesView.toggleExpanded('unstaged')}
        count={changes.length}
        selectionState={changesView.unstagedSelectionState}
        onToggleAll={() => changesView.toggleAllUnstaged()}
        actions={hasChanges && <ChangesViewModeToggle value={viewMode} onChange={setViewMode} label={translate('changes.changed')} />}
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {!hasChanges && (
          <EmptyState
            label={translate('changes.workingTreeClean')}
            description={branches?.lastCommit && !branches.ahead ? translate('git.lastCommit', { subject: branches.lastCommit.subject }) : undefined}
          />
        )}
        {hasChanges && (
          <ActionCard
            selectedCount={changesView.unstagedSelection.size}
            selectionActions={
              <>
                <Button
                  variant="link"
                  size="xs"
                  onClick={handleDiscardSelection}
                  title={translate('changes.discardSelected')}
                  className="text-foreground-muted hover:text-foreground-destructive hover:no-underline [&:focus-visible:not([data-pointer-focus])]:text-foreground-destructive"
                >
                  <Undo2 className="size-3" />
                  {translate('changes.discard')}
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={handleStageSelection}
                  title={translate('changes.stageSelected')}
                >
                  <Plus className="size-3" />
                  {translate('changes.stage')}
                </Button>
              </>
            }
            generalActions={
              <>
                <Button
                  variant="link"
                  size="xs"
                  disabled={!hasChanges}
                  onClick={handleDiscardAll}
                  title={translate('changes.discardAllChanges')}
                  className="text-foreground-muted hover:text-foreground-destructive hover:no-underline [&:focus-visible:not([data-pointer-focus])]:text-foreground-destructive"
                >
                  <Undo2 className="size-3" />
                  {translate('changes.discardAll')}
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!hasChanges}
                  onClick={handleStageAll}
                  title={translate('changes.stageAllChanges')}
                >
                  <Plus className="size-3" />
                  {translate('changes.stageAll')}
                </Button>
              </>
            }
          />
        )}
        <div className="min-h-0 flex-1 px-1">
          <ChangesListOrTree
            foldKey="unstaged"
            viewMode={viewMode}
            changes={changes}
            rootPath={workspace.path}
            isSelected={(path) => changesView.unstagedSelection.has(path)}
            onToggleSelect={(path) => changesView.toggleUnstagedItem(path)}
            activePath={activePath}
            onSelectChange={handleSelectChange}
            onDoubleClickChange={handleDoubleClickChange}
            onPrefetch={(change) => prefetch(change.path)}
          />
        </div>
        {hasChanges && !hasStagedChanges && <CommitCard autoStage />}
      </div>
    </>
  );
});
