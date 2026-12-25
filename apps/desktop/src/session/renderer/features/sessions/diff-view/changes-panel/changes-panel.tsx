import { MachineConnectionEmpty } from '@/components/connection/MachineConnectionNotice';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { useSessionViewContext, useWorkspace, useWorkspaceId, useWorkspaceSurface } from '@renderer/features/sessions/session-view-context';
import { getPrSyncStore } from '@renderer/features/projects/stores/project-selectors';
import { nudgeWorkspace } from '@renderer/features/sessions/stores/workspace-nudges';
import { Button } from '@renderer/lib/ui/button';
import { EmptyState } from '@renderer/lib/ui/empty-state';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { TrackCut } from '@renderer/features/tabs/pane-track-cut';
import type { ExpandedSections } from '@renderer/features/sessions/diff-view/stores/changes-view-store';
import { BranchSection } from './branch-section';
import { GitStatusSection } from './git-status-section';
import { useLocalBranches } from './local-branch';
import { PullRequestsSection, useNeedsGitHubAccount } from './pr-section';
import { SessionEditedFiles } from './session-edited-files';
import { StagedSection } from './staged-section';
import { UnstagedSection } from './unstaged-section';

const ALL_EXPANDED: ExpandedSections = { unstaged: true, staged: true, branch: true, pullRequests: true };
/** A folded section is its header (SectionHeader: py-2 around a p-2 button with a size-4 icon). */
const SECTION_HEADER_PX = 40;
const SECTION_MIN_PX = 150;
type SectionId = keyof ExpandedSections;

/** A folded section takes its header, the open ones share the rest evenly; with all folded the rest is the spacer's. */
function sectionShares(sections: readonly SectionId[], expanded: ExpandedSections, span: number): number[] {
  const header = span > 0 ? (SECTION_HEADER_PX / span) * 100 : 0;
  const open = sections.filter((key) => expanded[key]).length;
  const rest = 100 - header * (sections.length - open);
  return [...sections.map((key) => (expanded[key] ? rest / open : header)), open ? 0 : rest];
}

// The divider is drawn over a section's last pixel; a folded one would show its hidden content through it.
const Section = ({ children }: { children: React.ReactNode }) => <div className="flex h-full flex-col overflow-hidden pb-px">{children}</div>;

/** Local work is always the same three; a pull request is one more, only where the project already lives on GitHub. */
function usePageSections() {
  const { prStore } = useWorkspaceSurface();
  const { projectId } = useSessionViewContext();
  const { gitWorktree, gitRepository } = useWorkspace();
  const branches = useLocalBranches();
  const pullRequests = prStore?.pullRequests ?? [];
  const repositoryUrl = gitRepository?.pullRequestRepositoryUrl;
  const needsAccount = useNeedsGitHubAccount(repositoryUrl ? getPrSyncStore(projectId)?.getState(repositoryUrl) : undefined);
  // Where a pull request can be opened it is the one way to main; without a GitHub account, the local merge is.
  const byPullRequest = Boolean(repositoryUrl) && !needsAccount;
  // Merged on GitHub and nothing committed since: the branch is done, even where a squash left its commits "ahead".
  const finished = pullRequests.some((pr) => pr.status === 'merged' && pr.headRefOid === gitWorktree.headOid);
  const onBranch = Boolean(branches?.base && branches.current && branches.current !== branches.base) && !finished;
  const sections: SectionId[] = ['unstaged', 'staged'];
  if (onBranch) sections.push('branch');
  if (repositoryUrl) sections.push('pullRequests');
  return { branches, byPullRequest, branchHasCommits: Boolean(branches?.ahead) && onBranch && !byPullRequest, sections };
}

export const ChangesPanel = observer(function ChangesPanel({ isVisible }: { isVisible?: boolean }) {
  const sessionView = useWorkspaceSurface();
  const workspace = useWorkspace();
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const diffView = sessionView.diffView;
  const changesView = diffView?.changesView;
  const shown = isVisible ?? sessionView.isChangesPanelVisible;

  // 改动面板切到眼前:让这个工作区的 git status 重算一次(一个目录一个 watch 的平台上,没人盯着的目录里的改动靠这一下)。
  useEffect(() => {
    if (!shown || !diffView) return;
    void nudgeWorkspace(projectId, workspaceId);
    return diffView.showChanges();
  }, [shown, projectId, workspaceId, diffView]);

  const expanded = changesView?.expandedSections ?? ALL_EXPANDED;
  const { branches, byPullRequest, branchHasCommits, sections } = usePageSections();
  useEffect(() => changesView?.setBranchHasCommits(branchHasCommits), [changesView, branchHasCommits]);
  const shape = sections.join();
  // Where the person dragged the dividers to, until a section opens or folds (then the open ones share the room again).
  const [dragged, setDragged] = useState<{ for: ExpandedSections; shape: string; shares: number[] } | null>(null);
  const shares = dragged?.for === expanded && dragged.shape === shape ? dragged.shares : (span: number) => sectionShares(sections, expanded, span);

  if (!shown || !diffView || !changesView) return null;
  // 不是 git 仓库:同一张审阅页,来源换成本会话「已编辑」卡,git 才有的部分不画。
  if (!sessionView.unreachableLabel && workspace.gitWorktree.problem?.kind === 'not-repository') return <SessionEditedFiles />;
  if (sessionView.unreachableLabel || !workspace.gitWorktree.hasData || workspace.gitWorktree.problem) {
    return <ChangesPanelState />;
  }

  const folding = (id: SectionId) => ({ collapsed: !expanded[id], onToggleCollapsed: () => changesView.toggleExpanded(id) });
  const sectionNode = (id: SectionId) =>
    id === 'unstaged' ? <UnstagedSection />
    : id === 'staged' ? <StagedSection />
    : id === 'branch' ? branches && <BranchSection branches={branches} byPullRequest={byPullRequest} {...folding(id)} />
    : <PullRequestsSection {...folding(id)} />;

  return (
    <div className="flex h-full flex-col">
      <TrackCut
        axis="y"
        shares={shares}
        items={[
          ...sections.map((id) => ({
            id, min: expanded[id] ? SECTION_MIN_PX : SECTION_HEADER_PX, fixed: !expanded[id], node: <Section>{sectionNode(id)}</Section>,
          })),
          // The room no open section takes (all folded): an empty fill under the headers.
          { id: 'spacer', min: 0, fixed: true, node: null },
        ]}
        animate
        onShares={(next) => setDragged({ for: expanded, shape, shares: next })}
        onEqualize={() => setDragged(null)}
      />
      <GitStatusSection />
    </div>
  );
});

/** 画不出改动清单时的那一格:那台机器离线 / 还在读 / 改动太多 / 读失败(可重试)。❌ 空白一片。 */
const ChangesPanelState = observer(function ChangesPanelState() {
  const { translate } = useSessionMessages();
  const surface = useWorkspaceSurface();
  const git = useWorkspace().gitWorktree;
  const problem = git.problem;
  if (surface.unreachableLabel) return <MachineConnectionEmpty reason={surface.unreachableLabel} onRetry={async () => {
    await git.resync();
    return !surface.unreachableLabel;
  }} />;
  if (problem?.kind === 'too-many-files') return <EmptyState label={translate('changes.tooManyChanges')} />;
  if (problem?.kind === 'failed') {
    return (
      <EmptyState
        label={problem.message || translate('changes.loadFailed')}
        action={
          <Button size="xs" variant="outline" onClick={() => void git.resync()}>
            {translate('workspace.retry')}
          </Button>
        }
      />
    );
  }
  return (
    <div className="flex h-full items-center justify-center">
      <LoadingIndicator ariaLabel={translate('session.loading')} label={translate('session.loading')} />
    </div>
  );
});
