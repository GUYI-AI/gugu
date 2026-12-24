import { ArrowDown, ArrowUp, CheckCircle, RefreshCcw } from '@/lib/icons'
import { GitBranch } from '@/lib/icons'
import { observer } from 'mobx-react-lite';
import { getGitRepositoryStore } from '@renderer/features/projects/stores/project-selectors';
import { getSessionPageStore } from '@renderer/features/sessions/stores/session-selectors';
import { useSessionViewContext, useWorkspace } from '@renderer/features/sessions/session-view-context';
import { useGitActions } from '@renderer/features/sessions/use-git-actions';
import { Button } from '@renderer/lib/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { BranchSwitcher } from './branch-switcher';
import { getBranchTooltipText, getPublishTooltipText } from './git-status-tooltips';
import { useLocalBranches } from './local-branch';

/** A long name loses its middle: branches are told apart by how they end. */
function BranchName({ name }: { name: string | null }) {
  if (!name || name.length <= 24) return <span className="truncate text-xs">{name}</span>;
  return (
    <span className="flex min-w-0 text-xs">
      <span className="truncate">{name.slice(0, -8)}</span>
      <span className="shrink-0">{name.slice(-8)}</span>
    </span>
  );
}

export const GitStatusSection = observer(function GitStatusSection() {
  const { translate } = useSessionMessages();
  const workspace = useWorkspace();
  const git = workspace.gitWorktree;
  const headDisplay = git.headDisplay ?? null;
  const headKind = git.headKind;
  const branches = useLocalBranches();
  return (
    <TooltipProvider>
      <div className="flex flex-col gap-2 border-t border-border px-4 py-2">
        <div className="flex items-center justify-between gap-2 text-foreground-muted">
          {branches && headKind === 'branch' ? (
            <BranchSwitcher
              branches={branches}
              remoteBranches={workspace.gitRepository?.remoteBranches ?? []}
              label={<BranchName name={headDisplay} />}
              title={getBranchTooltipText(headDisplay, headKind, translate)}
            />
          ) : (
            <Tooltip>
              <TooltipTrigger className="flex min-w-0 items-center gap-2">
                <GitBranch className="size-3 shrink-0" />
                <BranchName name={headDisplay} />
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {getBranchTooltipText(headDisplay, headKind, translate)}
              </TooltipContent>
            </Tooltip>
          )}
          {branches?.said ? (
            <span role="status" className="ml-auto flex min-w-0 items-center gap-1 text-xs">
              <CheckCircle className="size-3 shrink-0 text-foreground-success" />
              <span className="truncate">{branches.said}</span>
            </span>
          ) : null}
          {/* 拉取 / 推送 / 发布这一排靠仓库层面的读数(上游、remote 列表);别的机器上的会话没有这一层,
              推送走提交按钮里的「提交并推送」(由那台机器按它自己的上游推)。 */}
          {workspace.gitRepository ? <RepositoryActions headDisplay={headDisplay} headKind={headKind} /> : null}
        </div>
      </div>
    </TooltipProvider>
  );
});

const RepositoryActions = observer(function RepositoryActions({
  headDisplay,
  headKind,
}: {
  headDisplay: string | null;
  headKind: 'branch' | 'detached' | 'unborn';
}) {
  const { translate } = useSessionMessages();
  const { projectId, sessionId } = useSessionViewContext();
  const workspaceId = getSessionPageStore(projectId, sessionId)?.workspaceId;
  const isDetached = headKind === 'detached';
  const repositoryStore = getGitRepositoryStore(projectId);

  const {
    hasUpstream,
    aheadCount,
    behindCount,
    fetch,
    pull,
    push,
    publish,
    isPublishing,
    isFetching,
    isPulling,
    isPushing,
  } = useGitActions(projectId, sessionId);
  const pullDisabled = isPulling || behindCount === 0;
  const pushDisabled = isPushing || aheadCount === 0;
  const publishDisabled = isPublishing || !headDisplay;

  const handlePublishClick = () => {
    if (publishDisabled || isDetached || !workspaceId) return;
    publish();
  };

  // Without a remote there is nothing to send anywhere.
  if (!repositoryStore?.remotes.length) return null;
  return (
          <div className="flex shrink-0 items-center gap-1">
            {hasUpstream && !isDetached ? (
              <>
                <Tooltip>
                  <TooltipTrigger render={<span className="inline-flex" />}>
                    <Button
                      variant="outline"
                      size="icon-xs"
                      disabled={isFetching}
                      onClick={() => fetch()}
                    >
                      <RefreshCcw className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{translate(isFetching ? 'git.fetching' : 'git.fetch')}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={
                    <Button
                      variant="outline"
                      size="icon-xs"
                      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      aria-disabled={pullDisabled || undefined}
                      onClick={() => {
                        if (pullDisabled) return;
                        pull();
                      }}
                    >
                      <ArrowDown className="size-3" />
                    </Button>
                  } />
                  <TooltipContent>
                    {translate(isPulling ? 'git.pulling' : behindCount === 0 ? 'git.nothingToPull' : 'git.pull')}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={
                    <Button
                      variant="outline"
                      size="icon-xs"
                      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      aria-disabled={pushDisabled || undefined}
                      onClick={() => {
                        if (pushDisabled) return;
                        push();
                      }}
                    >
                      <ArrowUp className="size-3" />
                    </Button>
                  } />
                  <TooltipContent>
                    {translate(isPushing ? 'git.pushing' : aheadCount === 0 ? 'git.nothingToPush' : 'git.push')}
                  </TooltipContent>
                </Tooltip>
              </>
            ) : (
              !isDetached && (
                <Tooltip>
                  <TooltipTrigger render={
                    <Button
                      variant="outline"
                      size="xs"
                      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      aria-disabled={publishDisabled || undefined}
                      onClick={handlePublishClick}
                    >
                      <ArrowUp className="size-3" />
                      {translate(isPublishing ? 'git.publishing' : 'git.publish')}
                    </Button>
                  } />
                  <TooltipContent>
                    {getPublishTooltipText({
                      isPublishing,
                      headDisplay,
                      headKind,
                      shouldOfferAddRemote: false,
                    }, translate)}
                  </TooltipContent>
                </Tooltip>
              )
            )}
          </div>
  );
});
