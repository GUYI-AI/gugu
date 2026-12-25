import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { AlertTriangle, GitMerge } from '@/lib/icons';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { notify } from '@/lib/notices';
import { useSessionViewContext, useWorkspace, useWorkspaceId } from '@renderer/features/sessions/session-view-context';
import { Button } from '@renderer/lib/ui/button';
import { Checkbox } from '@renderer/lib/ui/checkbox';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@renderer/lib/ui/popover';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { CommitRangeCommitsList } from './components/pr-entry/commits-list';
import { type CommitRange, useCommits } from './components/pr-entry/use-commits';
import { SectionHeader } from './components/section-header';
import type { LocalBranches } from './local-branch';

/** What this branch has that main does not, and the way to bring it there. Needs no remote. */
export const BranchSection = observer(function BranchSection({
  branches,
  byPullRequest,
  collapsed,
  onToggleCollapsed,
}: {
  branches: LocalBranches;
  /** Pull requests are how this branch gets to main: one way to finish, not two. */
  byPullRequest: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}) {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspace();
  // The same local main the merge goes into.
  const baseOid = workspace.gitRepository?.localBranches.find((branch) => branch.branch === branches.base)?.oid;
  const headOid = workspace.gitWorktree.headOid;
  const range: CommitRange | undefined =
    branches.ahead && baseOid && headOid ? { source: 'branch', baseRefOid: baseOid, headRefOid: headOid } : undefined;
  const { first } = useCommits(projectId, workspaceId, range);
  const base = branches.base ?? '';
  const { block } = branches;
  const blocked = !range ? translate('git.nothingToMerge', { base })
    : block?.kind === 'dirty' ? translate('git.mergeDirty')
    : block?.kind === 'conflicts' ? translate('git.mergeConflicts', { base, count: block.files })
    : block?.kind === 'elsewhere' ? translate('git.mergeElsewhere', { base, path: block.path })
    : null;
  return (
    <>
      <SectionHeader
        label={translate('changes.branchCommits')}
        count={!range ? 0 : first.state === 'value' ? first.value.aheadCount : null}
        collapsed={collapsed}
        onToggleCollapsed={onToggleCollapsed}
        actions={!byPullRequest && (
          <LeaveBranch
            label={translate('git.mergeInto', { base })}
            confirm={translate('git.merge')}
            icon={<GitMerge className="size-3" />}
            hint={translate('git.mergeIntoHint', { base, branch: branches.current ?? '' })}
            note={workspace.gitRepository?.remotes.length ? translate('git.mergeLocalOnly', { base }) : undefined}
            branch={branches.current ?? ''}
            disabledReason={blocked}
            run={branches.mergeToBase}
          />
        )}
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-border">
        {/* Uncommitted changes are the ordinary state: the button's hint says it. These two need a hand. */}
        {range && blocked && !byPullRequest && block?.kind !== 'dirty' ? (
          <p className="flex shrink-0 items-start gap-2 px-4 pt-2 text-xs text-foreground-muted">
            <AlertTriangle className="size-4 shrink-0 text-foreground-warning" />
            {blocked}
          </p>
        ) : null}
        <div className="min-h-0 flex-1 px-1">
          <CommitRangeCommitsList
            range={range}
            emptyState={{ label: translate('pr.noCommits'), description: translate('git.noBranchCommitsYet') }}
          />
        </div>
      </div>
    </>
  );
});

/** A button that finishes a branch: the small window beside it says what happens and asks about the branch itself. */
export function LeaveBranch({ label, confirm, icon, hint, note, branch, disabledReason, run }: {
  label: string;
  confirm: string;
  icon?: React.ReactNode;
  hint: string;
  note?: string;
  branch: string;
  disabledReason: string | null;
  run: (options: { deleteBranch: boolean }) => Promise<string | null>;
}) {
  const { translate } = useSessionMessages();
  const [open, setOpen] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const problem = await run({ deleteBranch });
      if (problem) notify({ title: problem, tier: 'error' });
      else setOpen(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
      <PopoverTrigger render={<Button variant="outline" size="xs" disabled={disabledReason !== null} disabledReason={disabledReason ?? undefined} />}>
        {icon}
        <span className="max-w-40 truncate">{label}</span>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-72 gap-3">
        <div className="flex flex-col gap-1">
          <PopoverTitle>{label}</PopoverTitle>
          <p className="text-xs text-foreground-muted">{hint}</p>
          {note && <p className="text-xs text-foreground-muted">{note}</p>}
        </div>
        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <span className="flex h-5 shrink-0 items-center"><Checkbox checked={deleteBranch} disabled={busy} onCheckedChange={(next) => setDeleteBranch(Boolean(next))} /></span>
          <span className="min-w-0 break-words">{translate('git.deleteBranchAfter', { branch })}</span>
        </label>
        <div className="flex justify-end">
          <Button size="sm" className="min-w-16" disabled={busy} onClick={() => void submit()}>
            {busy ? <LoadingIndicator size="inline" /> : confirm}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
