import { computed, makeObservable, observable, reaction, runInAction, when } from 'mobx';
import { type PullRequestSource } from '@renderer/features/sessions/stores/pr-store';
import { type GitWorktreeStore } from '../../stores/git-worktree-store';
import { PrComposerStore } from './pr-composer-store';

export type SelectionState = 'all' | 'none' | 'partial';

export interface ExpandedSections {
  unstaged: boolean;
  staged: boolean;
  branch: boolean;
  pullRequests: boolean;
}

/** null = the person has not touched it: it follows its content. */
type StoredSections = Omit<ExpandedSections, 'branch'> & { branch: boolean | null };

export class ChangesViewStore {
  unstagedSelection = observable.set<string>();
  stagedSelection = observable.set<string>();
  /** The current branch has commits main does not have, and no pull request shows them already: open once nothing is left to commit. */
  branchHasCommits = false;
  private stored: StoredSections = { unstaged: true, staged: true, branch: null, pullRequests: false };
  /** The person folded the last open section: leave them all folded. */
  private allFolded = false;

  /** While 提交 stages everything by itself, the page keeps showing what was there: the list, and what is open. */
  held: { changes: GitWorktreeStore['unstagedFileChanges']; sections: ExpandedSections } | null = null;

  /** One composer for each branch: what was typed, picked or closed on a branch stays its own. */
  private readonly prComposers = new Map<string, PrComposerStore>();

  private _disposeReactions: Array<() => void> = [];
  private initialized = false;
  private _suppressAutoExpand = new Set<keyof ExpandedSections>();

  constructor(
    private readonly gitWorktree: GitWorktreeStore,
    private readonly pr: PullRequestSource
  ) {
    makeObservable<this, 'stored' | 'allFolded'>(this, {
      branchHasCommits: observable,
      stored: observable.ref,
      allFolded: observable,
      held: observable.ref,
      expandedSections: computed,
      unstagedSelectionState: computed,
      stagedSelectionState: computed,
    });
  }

  /** What is open on the page. When everything has emptied, the changes stay open and say so. */
  get expandedSections(): ExpandedSections {
    if (this.held) return this.held.sections;
    const open = { ...this.stored, branch: this.stored.branch ?? (this.branchHasCommits && this.gitWorktree.unstagedFileChanges.length + this.gitWorktree.stagedFileChanges.length === 0) };
    return this.allFolded || Object.values(open).some(Boolean) ? open : { ...open, unstaged: true };
  }

  hold(): void {
    runInAction(() => { this.held ??= { changes: this.gitWorktree.unstagedFileChanges.slice(), sections: this.expandedSections }; });
  }

  release(): void {
    runInAction(() => { this.held = null; });
  }

  setBranchHasCommits(next: boolean): void {
    runInAction(() => { this.branchHasCommits = next; });
  }

  follow(): void {
    // Prune stale paths from selections whenever the file lists change.
    this._disposeReactions.push(
      reaction(
        () => ({
          unstaged: this.gitWorktree.unstagedFileChanges.map((c) => c.path),
          staged: this.gitWorktree.stagedFileChanges.map((c) => c.path),
        }),
        ({ unstaged, staged }) => {
          const unstagedSet = new Set(unstaged);
          const stagedSet = new Set(staged);
          runInAction(() => {
            for (const p of this.unstagedSelection) {
              if (!unstagedSet.has(p)) this.unstagedSelection.delete(p);
            }
            for (const p of this.stagedSelection) {
              if (!stagedSet.has(p)) this.stagedSelection.delete(p);
            }
          });
        },
        { fireImmediately: true }
      )
    );

    // Set sensible initial expanded state once the first git load completes.
    if (!this.initialized) this._disposeReactions.push(
      when(
        () => !this.gitWorktree.isLoading && !this.gitWorktree.error,
        () => {
          this.initialized = true;
          const hasUnstaged = this.gitWorktree.unstagedFileChanges.length > 0;
          const hasStaged = this.gitWorktree.stagedFileChanges.length > 0;
          const hasPullRequests = this.pr.pullRequests.length > 0;

          runInAction(() => {
            this.stored = {
              ...this.stored,
              unstaged: hasUnstaged,
              staged: hasStaged,
              // Local work comes first: the pull request waits under its header.
              pullRequests: hasPullRequests && !hasUnstaged && !hasStaged,
            };
          });
        }
      )
    );

    // What was opened by hand on one branch says nothing about the next, whose section may not even be on the page.
    this._disposeReactions.push(
      reaction(
        () => this.gitWorktree.branchName,
        () => runInAction(() => {
          this.stored = { ...this.stored, branch: null };
          this.allFolded = false;
        })
      )
    );

    // Auto-collapse when a section empties; auto-expand when it gains entries from zero.
    this._disposeReactions.push(
      reaction(
        () => ({
          unstaged: this.gitWorktree.unstagedFileChanges.length,
          staged: this.gitWorktree.stagedFileChanges.length,
          pullRequests: this.pr.pullRequests.length,
        }),
        (curr, prev) => {
          runInAction(() => {
            const next = { ...this.stored };
            let changed = false;

            if (curr.unstaged === 0 && prev.unstaged > 0) {
              next.unstaged = false;
              changed = true;
            } else if (curr.unstaged > 0 && prev.unstaged === 0) {
              if (this._suppressAutoExpand.has('unstaged')) {
                this._suppressAutoExpand.delete('unstaged');
              } else {
                next.unstaged = true;
                changed = true;
              }
            }

            if (curr.staged === 0 && prev.staged > 0) {
              next.staged = false;
              changed = true;
            } else if (curr.staged > 0 && prev.staged === 0) {
              if (this._suppressAutoExpand.has('staged')) {
                this._suppressAutoExpand.delete('staged');
              } else {
                next.staged = true;
                changed = true;
              }
            }

            if (curr.pullRequests === 0 && prev.pullRequests > 0) {
              next.pullRequests = false;
              changed = true;
            } else if (curr.pullRequests > 0 && prev.pullRequests === 0) {
              if (this._suppressAutoExpand.has('pullRequests')) {
                this._suppressAutoExpand.delete('pullRequests');
              } else {
                next.pullRequests = true;
                changed = true;
              }
            }

            if (changed) { this.stored = next; this.allFolded = false; }
          });
        }
      )
    );
  }

  get unstagedSelectionState(): SelectionState {
    const total = this.gitWorktree.unstagedFileChanges.length;
    const selected = this.unstagedSelection.size;
    if (total === 0 || selected === 0) return 'none';
    if (selected === total) return 'all';
    return 'partial';
  }

  get stagedSelectionState(): SelectionState {
    const total = this.gitWorktree.stagedFileChanges.length;
    const selected = this.stagedSelection.size;
    if (total === 0 || selected === 0) return 'none';
    if (selected === total) return 'all';
    return 'partial';
  }

  toggleUnstagedItem(path: string): void {
    if (this.unstagedSelection.has(path)) {
      this.unstagedSelection.delete(path);
    } else {
      this.unstagedSelection.add(path);
    }
  }

  toggleAllUnstaged(): void {
    if (this.unstagedSelectionState === 'all') {
      this.unstagedSelection.clear();
    } else {
      for (const c of this.gitWorktree.unstagedFileChanges) {
        this.unstagedSelection.add(c.path);
      }
    }
  }

  removeUnstagedSelection(paths: readonly string[]): void {
    for (const path of paths) {
      this.unstagedSelection.delete(path);
    }
  }

  toggleStagedItem(path: string): void {
    if (this.stagedSelection.has(path)) {
      this.stagedSelection.delete(path);
    } else {
      this.stagedSelection.add(path);
    }
  }

  toggleAllStaged(): void {
    if (this.stagedSelectionState === 'all') {
      this.stagedSelection.clear();
    } else {
      for (const c of this.gitWorktree.stagedFileChanges) {
        this.stagedSelection.add(c.path);
      }
    }
  }

  removeStagedSelection(paths: readonly string[]): void {
    for (const path of paths) {
      this.stagedSelection.delete(path);
    }
  }

  toggleExpanded(section: keyof ExpandedSections): void {
    runInAction(() => {
      const next = { ...this.expandedSections, [section]: !this.expandedSections[section] };
      this.stored = section === 'branch' ? next : { ...next, branch: this.stored.branch };
      this.allFolded = !Object.values(next).some(Boolean);
    });
  }

  setExpanded(next: Partial<ExpandedSections>): void {
    runInAction(() => {
      this.stored = { ...this.stored, ...next };
      this.allFolded = false;
    });
  }

  /** Gives the composer the room: the pull request section opens, and a section with nothing in it folds. */
  showPrComposer(): void {
    const { unstaged, staged } = this.expandedSections;
    this.setExpanded({
      unstaged: unstaged && this.gitWorktree.unstagedFileChanges.length > 0,
      staged: staged && this.gitWorktree.stagedFileChanges.length > 0,
      pullRequests: true,
    });
  }

  expandForActiveFileType(group: 'disk' | 'staged' | 'git' | 'pr'): void {
    const section = group === 'disk' ? 'unstaged' : group === 'staged' ? 'staged'
      : group === 'git' && this.pr.pullRequests.length === 0 ? 'branch' : 'pullRequests';
    if (!this.expandedSections[section]) {
      this.setExpanded({ [section]: true });
    }
  }

  suppressNextAutoExpand(section: keyof ExpandedSections): void {
    this._suppressAutoExpand.add(section);
  }

  /** Made on first use, also while rendering: the map itself is not observed. */
  prComposerFor(branch: string): PrComposerStore {
    let composer = this.prComposers.get(branch);
    if (!composer) this.prComposers.set(branch, (composer = new PrComposerStore()));
    return composer;
  }

  dispose(): void {
    for (const dispose of this._disposeReactions) dispose();
    this._disposeReactions = [];
  }
}
