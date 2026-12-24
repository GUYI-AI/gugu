/**
 * Branch work that needs no remote: switch, create, merge into the local main line, and leave a
 * branch whose pull request merged. An action either finishes or leaves git as it found it.
 */
import { ExecError, type BoundExec } from '../exec';
import { gitErrorMessage } from './errors';

export type LocalBranchState = {
  /** The current branch has commits the base does not. */
  ahead: boolean;
  /** Files git cannot settle by itself if the current branch is merged into base. */
  conflicts: number;
  /** Another worktree that has base checked out with uncommitted changes. */
  elsewhere: string | null;
  lastCommit: { subject: string; date: string } | null;
};

export type BranchAction =
  | { kind: 'switch'; name: string }
  | { kind: 'create'; name: string }
  | { kind: 'merge'; base: string; deleteBranch: boolean }
  | { kind: 'back'; base: string; mergedHead: string; deleteBranch: boolean };

export type BranchActionOutcome = {
  /** The branch this folder is on now; null = it did not move (merged in the worktree holding base). */
  switchedTo: string | null;
  /** The branch that was asked to be deleted is still there. */
  kept: boolean;
};

export type BranchActionError =
  | { type: 'overwrites'; files: string[] }
  | { type: 'conflicts'; base: string; files: number }
  | { type: 'dirty' }
  /** Another worktree has `branch` checked out, so it cannot be used here. */
  | { type: 'elsewhere'; branch: string; path: string }
  | { type: 'git_error'; message: string };

type Done = { ok: true; value: BranchActionOutcome } | { ok: false; error: BranchActionError };

const done = (switchedTo: string | null, kept = false): Done => ({ ok: true, value: { switchedTo, kept } });
const refused = (error: BranchActionError): Done => ({ ok: false, error });

export async function readBranchState(exec: BoundExec, base: string): Promise<LocalBranchState> {
  const [current, lastCommit] = await Promise.all([currentBranch(exec), readLastCommit(exec)]);
  const state: LocalBranchState = { ahead: false, conflicts: 0, elsewhere: null, lastCommit };
  if (!current || current === base) return state;

  const { stdout } = await exec.exec(['rev-list', '--count', `refs/heads/${base}..HEAD`]);
  if (Number(stdout.trim()) === 0) return state;
  const [conflicts, holder] = await Promise.all([conflictCount(exec, base), worktreeHolding(exec, base)]);
  const elsewhere = holder && (await hasTrackedChanges(exec, holder)) ? holder : null;
  return { ...state, ahead: true, conflicts, elsewhere };
}

export async function runBranchAction(exec: BoundExec, action: BranchAction): Promise<Done> {
  try {
    switch (action.kind) {
      case 'switch': {
        const path = await worktreeHolding(exec, action.name);
        if (path) return refused({ type: 'elsewhere', branch: action.name, path });
        await exec.exec(['switch', '--end-of-options', action.name]);
        return done(action.name);
      }
      case 'create':
        await exec.exec(['switch', '-c', action.name]);
        return done(action.name);
      case 'merge':
        return await mergeIntoBase(exec, action.base, action.deleteBranch);
      case 'back':
        return await backToBase(exec, action.base, action.mergedHead, action.deleteBranch);
    }
  } catch (error) {
    const message = gitErrorMessage(error);
    const files = overwrittenFiles(message);
    return refused(files.length ? { type: 'overwrites', files } : { type: 'git_error', message });
  }
}

/** Fast-forwards where git can, otherwise makes a merge commit. */
async function mergeIntoBase(exec: BoundExec, base: string, deleteBranch: boolean): Promise<Done> {
  const branch = await currentBranch(exec);
  if (!branch || branch === base) return refused({ type: 'git_error', message: `Not on a branch to merge into ${base}` });
  if (await isDirty(exec)) return refused({ type: 'dirty' });

  const holder = await worktreeHolding(exec, base);
  if (holder) {
    if (await hasTrackedChanges(exec, holder)) return refused({ type: 'elsewhere', branch: base, path: holder });
    const failure = await merge(exec, ['-C', holder], base, branch);
    // This folder stays on the branch, so git cannot delete it.
    return failure ? refused(failure) : done(null, deleteBranch);
  }

  await exec.exec(['switch', base]);
  const failure = await merge(exec, [], base, branch);
  if (failure) {
    await exec.exec(['switch', branch]);
    return refused(failure);
  }
  if (!deleteBranch) return done(base);
  // With an upstream set, `-d` asks whether the branch was pushed; here the question is whether base has it.
  await succeeds(exec, ['branch', '--unset-upstream', branch]);
  return done(base, !(await succeeds(exec, ['branch', '-d', branch])));
}

/** Null when merged; a failed merge is aborted before answering. */
async function merge(exec: BoundExec, at: string[], base: string, branch: string): Promise<BranchActionError | null> {
  try {
    await exec.exec([...at, 'merge', '--ff', '--no-edit', `refs/heads/${branch}`]);
    return null;
  } catch (error) {
    const { stdout } = await exec.exec([...at, 'diff', '--name-only', '--diff-filter=U', '-z']);
    const unmerged = stdout.split('\0').filter(Boolean).length;
    await succeeds(exec, [...at, 'merge', '--abort']);
    if (unmerged) return { type: 'conflicts', base, files: unmerged };
    const message = gitErrorMessage(error);
    const files = overwrittenFiles(message);
    return files.length ? { type: 'overwrites', files } : { type: 'git_error', message };
  }
}

/** The pull request merged on the server: back to base, fast-forwarded, then drop the branch. */
async function backToBase(exec: BoundExec, base: string, mergedHead: string, deleteBranch: boolean): Promise<Done> {
  const branch = await currentBranch(exec);
  if (!branch || branch === base) return refused({ type: 'git_error', message: `Not on a branch to leave for ${base}` });
  if (await isDirty(exec)) return refused({ type: 'dirty' });
  const holder = await worktreeHolding(exec, base);
  if (holder) return refused({ type: 'elsewhere', branch: base, path: holder });

  await exec.exec(['switch', base]);
  try {
    await exec.exec(['pull', '--ff-only', '--no-rebase']);
  } catch (error) {
    await exec.exec(['switch', branch]);
    throw error;
  }
  if (!deleteBranch) return done(base);
  // A squash merge leaves the commits unmerged as far as git knows: delete only what the pull request had.
  const covered = await succeeds(exec, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, mergedHead]);
  if (covered) await exec.exec(['branch', '-D', branch]);
  return done(base, !covered);
}

async function succeeds(exec: BoundExec, args: string[]): Promise<boolean> {
  try {
    await exec.exec(args);
    return true;
  } catch {
    return false;
  }
}

async function currentBranch(exec: BoundExec): Promise<string | null> {
  try {
    return (await exec.exec(['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim() || null;
  } catch {
    return null;
  }
}

async function readLastCommit(exec: BoundExec): Promise<LocalBranchState['lastCommit']> {
  try {
    const { stdout } = await exec.exec(['log', '-1', '--format=%cI%x00%s']);
    const [date, subject] = stdout.replace(/\n$/, '').split('\0');
    return date ? { date, subject: subject ?? '' } : null;
  } catch {
    return null;
  }
}

/** Everything the review page lists as changed, untracked files included. */
async function isDirty(exec: BoundExec): Promise<boolean> {
  return (await exec.exec(['status', '--porcelain'])).stdout.trim() !== '';
}

/** Untracked files do not hold a merge back: git refuses by itself to overwrite one. */
async function hasTrackedChanges(exec: BoundExec, worktree: string): Promise<boolean> {
  const { stdout } = await exec.exec(['-C', worktree, 'status', '--porcelain', '--untracked-files=no']);
  return stdout.trim() !== '';
}

/** Every checkout of this repository, with the branch it is on (null = detached or bare). */
export async function listWorktrees(exec: BoundExec): Promise<{ path: string; branch: string | null }[]> {
  const { stdout } = await exec.exec(['worktree', 'list', '--porcelain', '-z']);
  const worktrees: { path: string; branch: string | null }[] = [];
  for (const line of stdout.split('\0')) {
    if (line.startsWith('worktree ')) worktrees.push({ path: line.slice('worktree '.length), branch: null });
    else if (line.startsWith('branch refs/heads/')) worktrees.at(-1)!.branch = line.slice('branch refs/heads/'.length);
  }
  return worktrees;
}

async function worktreeHolding(exec: BoundExec, branch: string): Promise<string | null> {
  return (await listWorktrees(exec)).find((worktree) => worktree.branch === branch)?.path ?? null;
}

async function conflictCount(exec: BoundExec, base: string): Promise<number> {
  try {
    await exec.exec(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `refs/heads/${base}`, 'HEAD']);
    return 0;
  } catch (error) {
    // Exit 1 = conflicts, listed after the tree id. Anything else (an old git): the merge itself will refuse.
    if (!(error instanceof ExecError) || error.exitCode !== 1) return 0;
    return error.stdout.split('\0').filter(Boolean).length - 1;
  }
}

/** The tab-indented list under git's "would be overwritten by checkout / merge". */
function overwrittenFiles(message: string): string[] {
  if (!message.includes('would be overwritten')) return [];
  return message.split('\n').filter((line) => line.startsWith('\t')).map((line) => line.trim());
}
