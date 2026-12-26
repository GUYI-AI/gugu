import { createBoundExec, type BoundExec } from '../exec';

type CreateGitExecOptions = {
  cwd: string;
  executable?: string;
  env?: NodeJS.ProcessEnv;
  /** A sandbox has run in this project (`@@@git-sandboxed-project`). */
  sandboxed?: boolean;
};

/**
 * Full child environment for git invocations. Git needs the process env (PATH, HOME,
 * SSH_AUTH_SOCK, credential helpers), so it is composed in deliberately — exec itself
 * never merges `process.env`.
 */
function gitEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    LC_ALL: 'C',
    LANG: 'C',
    LANGUAGE: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
  };
}

/** git globals that take the next token as their value, so the token after is not the subcommand. */
const GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);

/**
 * @@@git-own-no-hooks - a project's hooks run in what a person starts, these. What Gugu runs by itself, reads and the fetch
 * every two minutes, runs none.
 */
const RUNS_HOOKS = new Set(['add', 'branch', 'checkout', 'clean', 'clone', 'commit', 'init', 'merge', 'pull', 'push', 'reset', 'switch']);

/** Where the subcommand is among the arguments. */
function subcommandAt(args: readonly string[]): number {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) i += GLOBAL_WITH_VALUE.has(args[i]!) ? 2 : 1;
  return i;
}

/** A command a person started, not one Gugu runs by itself. */
export const startedByPerson = (args: readonly string[]): boolean => RUNS_HOOKS.has(args[subcommandAt(args)] ?? '');

/**
 * @@@git-untrusted-submodules - Gugu runs `status`/`diff` by itself (the changes watcher, the revalidate interval, branch
 * changes). A submodule's own `.git/config`, or a `.gitmodules` with `ignore = none`, would have git descend into the
 * submodule's work tree and run its `fsmonitor`/filters there. A command-line `--ignore-submodules=dirty` overrides both of
 * those (config and `.gitmodules`), and still shows a submodule's committed pointer move; only a change made inside a
 * submodule's work tree is no longer shown. `--no-ext-diff`/`--no-textconv` keep a diff from running a driver.
 */
const HARDENED: Readonly<Record<string, readonly string[]>> = {
  status: ['--ignore-submodules=dirty'],
  diff: ['--ignore-submodules=dirty', '--no-ext-diff', '--no-textconv'],
};

/**
 * @@@git-sandboxed-project - in a project a sandbox has run in, its agent could change more than the work tree: a submodule's
 * own `.git`, or a link where git writes. There, `fetch` and `pull` do not go into submodules and `add` runs no `fsmonitor` in
 * one; and a read writes nothing: `status` and `diff` leave `.git/index` as it is. `diff --name-status` and `--quiet` then
 * also name files that were only touched; `--numstat` does not. What git runs or takes settings from in the project itself is
 * read-only in the sandbox (`project-guard.ts`). In every other project git runs as it always did.
 */
const SANDBOXED: Readonly<Record<string, readonly string[]>> = { fetch: ['--no-recurse-submodules'], pull: ['--no-recurse-submodules'] };
/** In a sandboxed project large files come from the LFS server only. */
const NO_LFS_FOLDER = 'lfs.customtransfer.lfs-standalone-file.path=false';
const SANDBOXED_CONFIG: Readonly<Record<string, readonly string[]>> = { diff: ['diff.autoRefreshIndex=false'], add: ['core.fsmonitor=false'] };

export function hardenGitArgs(args: readonly string[], sandboxed = false): string[] {
  const i = subcommandAt(args);
  const subcommand = args[i];
  if (!subcommand) return [...args];
  const missing = [...HARDENED[subcommand] ?? [], ...(sandboxed && SANDBOXED[subcommand]) || []]
    .filter((flag) => !args.includes(flag) && !args.includes(flag.split('=')[0]!));
  const config = [...(RUNS_HOOKS.has(subcommand) ? [] : ['core.hooksPath=/dev/null']), ...(sandboxed ? [NO_LFS_FOLDER, ...SANDBOXED_CONFIG[subcommand] ?? []] : [])];
  const locks = sandboxed && subcommand === 'status' && !args.includes('--no-optional-locks') ? ['--no-optional-locks'] : [];
  return [...config.flatMap((one) => ['-c', one]), ...locks, ...args.slice(0, i + 1), ...missing, ...args.slice(i + 1)];
}

/** A git exec that runs nothing a project's submodules, diff drivers or (Gugu's own commands) hooks name. */
function hardenedGitExec(base: BoundExec, sandboxed: boolean): BoundExec {
  return {
    file: base.file, cwd: base.cwd, env: base.env,
    exec: (args, options) => base.exec(hardenGitArgs(args, sandboxed), options),
    execStreaming: (args, onStdout, options) => base.execStreaming(hardenGitArgs(args, sandboxed), onStdout, options),
    execBuffer: (args, options) => base.execBuffer(hardenGitArgs(args, sandboxed), options),
    withCwd: (cwd) => hardenedGitExec(base.withCwd(cwd), sandboxed),
  };
}

export function createGitExec(options: CreateGitExecOptions): BoundExec {
  return hardenedGitExec(createBoundExec({
    file: options.executable ?? 'git',
    cwd: options.cwd,
    env: gitEnv(options.env),
  }), options.sandboxed ?? false);
}
