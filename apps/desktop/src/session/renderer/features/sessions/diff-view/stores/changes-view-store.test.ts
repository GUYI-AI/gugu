import { observable, runInAction } from 'mobx';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { PullRequestSource } from '@renderer/features/sessions/stores/pr-store';
import type { GitWorktreeStore } from '../../stores/git-worktree-store';
import { ChangesViewStore } from './changes-view-store';

function page(unstaged: string[] = []) {
  const git = observable({
    unstagedFileChanges: unstaged.map((path) => ({ path })),
    stagedFileChanges: [] as { path: string }[],
    branchName: 'feature' as string | null,
    isLoading: false,
    error: null,
  });
  const store = new ChangesViewStore(git as unknown as GitWorktreeStore, observable({ pullRequests: [] }) as unknown as PullRequestSource);
  store.follow();
  onTestFinished(() => store.dispose());
  const files = (paths: string[]) => paths.map((path) => ({ path }));
  return { git, store, files };
}

describe('what is open on the review page', () => {
  it('keeps the changes open when there is nothing anywhere', () => {
    expect(page().store.expandedSections).toEqual({ unstaged: true, staged: false, branch: false, pullRequests: false });
  });

  it('opens the branch commits once nothing is left to commit', () => {
    const { git, store, files } = page(['a.txt']);
    store.setBranchHasCommits(true);
    expect(store.expandedSections.branch).toBe(false);

    runInAction(() => { git.unstagedFileChanges = files([]); });
    expect(store.expandedSections.branch).toBe(true);
  });

  it('forgets a section opened by hand when the folder leaves the branch', () => {
    const { git, store } = page();
    store.toggleExpanded('branch');
    store.toggleExpanded('unstaged');
    expect(store.expandedSections).toMatchObject({ unstaged: false, branch: true });

    runInAction(() => { git.branchName = 'main'; });
    expect(store.expandedSections).toMatchObject({ unstaged: true, branch: false });
  });

  it('does not stay blank after the only open section left the page with the branch', () => {
    const { git, store } = page();
    store.setBranchHasCommits(true);
    store.toggleExpanded('branch');
    expect(Object.values(store.expandedSections).some(Boolean)).toBe(false);

    runInAction(() => { git.branchName = 'main'; });
    store.setBranchHasCommits(false);
    expect(store.expandedSections.unstaged).toBe(true);
  });

  it('gives the pull request composer its section and folds the ones with nothing in them', () => {
    const { store } = page(['a.txt']);
    store.setExpanded({ unstaged: true, staged: true });
    store.showPrComposer();
    expect(store.expandedSections).toEqual({ unstaged: true, staged: false, branch: false, pullRequests: true });
  });

  it('keeps what was typed, picked or closed on one branch from the next one', () => {
    const { store } = page();
    const first = store.prComposerFor('feat/part2');
    first.setBase({ type: 'remote', branch: 'feat/part1', remote: { name: 'origin', url: '' } });
    first.setTitle('typed on part2');
    const next = store.prComposerFor('feat/part1');
    expect([next.baseOverride, next.title]).toEqual([null, null]);
    next.openComposer();
    expect(store.prComposerFor('feat/part2')).toBe(first);
    expect([first.open, first.title]).toEqual([false, 'typed on part2']);
  });

  it('shows the same list and sections while committing stages everything by itself', () => {
    const { git, store, files } = page(['a.txt']);
    store.hold();
    runInAction(() => {
      git.unstagedFileChanges = files([]);
      git.stagedFileChanges = files(['a.txt']);
    });
    expect(store.held?.changes.map((change) => change.path)).toEqual(['a.txt']);
    expect(store.expandedSections).toMatchObject({ unstaged: true, staged: false });

    store.release();
    expect(store.expandedSections).toMatchObject({ unstaged: false, staged: true });
  });
});
