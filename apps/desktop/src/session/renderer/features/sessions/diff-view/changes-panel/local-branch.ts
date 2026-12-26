import { createContext, useContext } from 'react';

export type MergeBlock = { kind: 'dirty' } | { kind: 'conflicts'; files: number } | { kind: 'elsewhere'; path: string };

/** The folder's own branches: everything here works without a remote. */
export interface LocalBranches {
  /** The local main line; null = none found, or still being read. */
  base: string | null;
  current: string | null;
  local: readonly string[];
  /** Commits of the current branch that main does not have. */
  ahead: boolean;
  block: MergeBlock | null;
  lastCommit: { subject: string; date: string } | null;
  /** What just happened, in words, for a few seconds: 已合并到 main. */
  said: string | null;
  // Each answers null when done, or the sentence that says why not; git is left as it was.
  switchTo(name: string): Promise<string | null>;
  create(name: string): Promise<string | null>;
  mergeToBase(options: { deleteBranch: boolean }): Promise<string | null>;
  /** After a PR merged on GitHub: back to main, brought up to date. */
  backToBase(options: { deleteBranch: boolean }): Promise<string | null>;
}

export const LocalBranchesContext = createContext<LocalBranches | null>(null);
export const useLocalBranches = () => useContext(LocalBranchesContext);

/** A name git takes: spaces become hyphens as they are typed; the rest is refused with a reason. */
export const branchNameOf = (typed: string) => typed.replace(/\s+/g, '-');
export const isBranchName = (name: string) =>
  name.length > 0 && !/[~^:?*[\]\\\u0000-\u001f\u007f]|\.\.|@\{|\/\/|^[-/.]|[/.]$|\.lock$|\/\./.test(name);
