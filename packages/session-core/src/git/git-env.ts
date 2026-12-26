import { createBoundExec, type BoundExec } from '../exec';

type CreateGitExecOptions = {
  cwd: string;
  executable?: string;
  env?: NodeJS.ProcessEnv;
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

/**
 * @@@git-untrusted-submodules - Gugu runs `status`/`diff` on a worktree a (sandboxed) agent can write to, by itself (the
 * changes watcher, the revalidate interval, branch changes). A submodule's own `.git/config`, or a `.gitmodules` with
 * `ignore = none`, would otherwise have git descend into the submodule's work tree and run its `fsmonitor`/filters there,
 * outside the sandbox. A command-line `--ignore-submodules=dirty` overrides both of those (config and `.gitmodules`), and
 * still shows a submodule's committed pointer move; only a change made inside a submodule's work tree is no longer shown.
 * `--no-ext-diff`/`--no-textconv` keep a diff from running a driver. The agent cannot do this in the super-repo itself: its
 * `.git/config`, `.git/commondir` and `.git/config.worktree` are read-only in the sandbox (`sandbox-plan.ts`).
 */
export function hardenGitArgs(args: readonly string[]): string[] {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) i += GLOBAL_WITH_VALUE.has(args[i]!) ? 2 : 1;
  const subcommand = args[i];
  const add = subcommand === 'status' ? ['--ignore-submodules=dirty']
    : subcommand === 'diff' ? ['--ignore-submodules=dirty', '--no-ext-diff', '--no-textconv']
      : [];
  const missing = add.filter((flag) => !args.includes(flag) && !args.includes(flag.split('=')[0]!));
  return [...(subcommand && !RUNS_HOOKS.has(subcommand) ? ['-c', 'core.hooksPath=/dev/null'] : []), ...args.slice(0, i + 1), ...missing, ...args.slice(i + 1)];
}

/** A git exec whose `status`/`diff` never run a submodule's or a diff driver's command on an agent-writable worktree. */
function hardenedGitExec(base: BoundExec): BoundExec {
  return {
    file: base.file, cwd: base.cwd, env: base.env,
    exec: (args, options) => base.exec(hardenGitArgs(args), options),
    execStreaming: (args, onStdout, options) => base.execStreaming(hardenGitArgs(args), onStdout, options),
    execBuffer: (args, options) => base.execBuffer(hardenGitArgs(args), options),
    withCwd: (cwd) => hardenedGitExec(base.withCwd(cwd)),
  };
}

export function createGitExec(options: CreateGitExecOptions): BoundExec {
  return hardenedGitExec(createBoundExec({
    file: options.executable ?? 'git',
    cwd: options.cwd,
    env: gitEnv(options.env),
  }));
}
