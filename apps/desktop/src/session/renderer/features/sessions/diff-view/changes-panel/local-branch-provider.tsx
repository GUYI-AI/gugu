import type { BranchAction, BranchActionError } from '@gugu/session-core/git';
import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { ofMachine, replica, useReplica, valueOf } from '@/lib/replica';
import { messageForUser } from '@/lib/userFacingError';
import { useSessionViewContext, useWorkspace, useWorkspaceId, useWorkspaceSurface } from '@renderer/features/sessions/session-view-context';
import { workspaceRpc } from '@renderer/features/sessions/workspace-backend/workspace-backend';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { LocalBranchesContext, type LocalBranches, type MergeBlock } from './local-branch';

const SAID_MS = 4_000;

/** `at` names the branch and the commits compared, so a commit or a switch is another reading. */
const branchState = replica({
  name: 'localBranchState',
  ...ofMachine,
  keep: 60_000,
  read: async (_device: string, projectId: string, workspaceId: string, base: string, branch: string | null, _at: string) => {
    const result = await workspaceRpc(projectId).gitWorktree.getBranchState(projectId, workspaceId, base);
    if (!result.success) throw new Error('message' in result.error ? result.error.message : result.error.type);
    return { branch, ...result.data };
  },
});

/**
 * The folder's own branches, read from git and changed through it. Only where the repository is at hand (a session on
 * another machine has none), and only read while the page is shown.
 */
export const LocalBranchesProvider = observer(function LocalBranchesProvider({ shown, children }: { shown: boolean; children: React.ReactNode }) {
  const { gitRepository, gitWorktree } = useWorkspace();
  const { prStore } = useWorkspaceSurface();
  const { projectId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const { locale, translate } = useSessionMessages();
  const [said, setSaid] = useState<{ words: string } | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  const local = gitRepository?.localBranches ?? [];
  // The local branch of the project's main line: what the page compares with and merges into.
  const base = local.find((branch) => branch.branch === gitRepository?.defaultBranch?.branch) ?? null;
  const current = gitWorktree.branchName;
  const headOid = gitWorktree.headOid;
  const reading = useReplica(
    branchState,
    base ? [projectId, workspaceId, base.branch, current, `${headOid}:${base.oid}`] : null,
    { read: shown, keepPrevious: true }
  );

  if (!gitRepository) return children;
  // A reading of the branch just left says nothing about this one.
  const last = valueOf(reading);
  const state = last && last.branch === current ? last : null;
  const dirty = gitWorktree.stagedFileChanges.length + gitWorktree.unstagedFileChanges.length > 0;
  const block: MergeBlock | null = dirty ? { kind: 'dirty' }
    : state?.conflicts ? { kind: 'conflicts', files: state.conflicts }
    : state?.elsewhere ? { kind: 'elsewhere', path: state.elsewhere }
    : null;

  const refusal = (error: BranchActionError, merging: boolean): string => {
    switch (error.type) {
      case 'overwrites':
        return translate(merging ? 'git.mergeOverwrites' : 'git.switchOverwrites', { files: new Intl.ListFormat(locale, { type: 'unit' }).format(error.files) });
      case 'conflicts':
        return translate('git.mergeConflicts', { base: error.base, count: error.files });
      case 'dirty':
        return translate(merging ? 'git.mergeDirty' : 'git.switchDirty');
      case 'old_git':
        return translate('git.mergeOldGit');
      case 'elsewhere':
        return merging
          ? translate('git.mergeElsewhere', { base: error.branch, path: error.path })
          : translate('git.baseElsewhere', { branch: error.branch, path: error.path });
      case 'git_error':
        return error.message;
    }
  };

  /** Null when done (and said); otherwise why not. `notice` goes to the agents working in this folder. */
  const change = async (action: BranchAction, notice: string, words: (kept: boolean, moved: boolean) => string) => {
    try {
      const result = await workspaceRpc(projectId).gitWorktree.changeBranch(projectId, workspaceId, action, notice);
      if (!result.success) return refusal(result.error, action.kind === 'merge');
      setSaid({ words: words(result.data.kept, result.data.switchedTo !== null) });
      return null;
    } catch (error) {
      return messageForUser(error);
    }
  };
  const to = (action: Extract<BranchAction, { kind: 'switch' | 'create' }>) =>
    change(action, translate('git.noticeSwitched', { name: action.name }), () => translate('git.switchedTo', { branch: action.name }));

  const branches: LocalBranches = {
    base: base?.branch ?? null,
    current,
    local: local.map((branch) => branch.branch),
    ahead: state?.ahead ?? false,
    block,
    lastCommit: state?.lastCommit ?? null,
    said: said?.words ?? null,
    switchTo: (name) => to({ kind: 'switch', name }),
    create: (name) => to({ kind: 'create', name }),
    mergeToBase: async ({ deleteBranch }) => {
      if (!base || !current) return null;
      return change(
        { kind: 'merge', base: base.branch, deleteBranch },
        translate('git.noticeMerged', { name: current, base: base.branch }),
        (kept, moved) => !moved && kept
          ? translate('git.mergedKeptHere', { base: base.branch, branch: current })
          : translate('git.mergedInto', { base: base.branch })
      );
    },
    backToBase: async ({ deleteBranch }) => {
      const merged = (prStore?.pullRequests ?? []).filter((pr) => pr.status === 'merged' && pr.headRefName === current);
      // The one that ends where the branch does, if the name was used for more than one.
      const pr = merged.find((candidate) => candidate.headRefOid === headOid) ?? merged[0];
      if (!base || !current || !pr) return null;
      return change(
        { kind: 'back', base: base.branch, mergedHead: pr.headRefOid, deleteBranch },
        translate('git.noticeSwitched', { name: base.branch }),
        (kept) => kept
          ? translate('git.switchedKept', { base: base.branch, branch: current })
          : translate('git.switchedTo', { branch: base.branch })
      );
    },
  };
  return <LocalBranchesContext.Provider value={branches}>{children}</LocalBranchesContext.Provider>;
});
