import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { createGitExec } from '@gugu/session-core/git/git-env';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { installedOfferedAgents } from '@main/core/dependencies/installed-offered-agents';
import { PROJECT_CONFIG_FILE_NAMES } from '@shared/core/project-settings/project-settings';

/**
 * @@@project-guard - the one list of what is read in a project outside any sandbox and then acted on, by Gugu itself, by the
 * git Gugu runs, or by a harness. A sandboxed agent may not write any of it. A project's own code (`package.json` scripts, a
 * `Makefile`, `.husky`) is not here: the agent is there to change it, and it runs when a person runs it.
 */
export async function projectGuard(project: string): Promise<string[]> {
  return [...new Set([
    ...PROJECT_CONFIG_FILE_NAMES.map((name) => join(project, name)),
    ...harnessSettings(project),
    ...await plannedGitGuard(project),
    ...await gitProgramFiles(project),
  ])];
}

/** Of every harness what is there; what is not there only for those on this computer, for each missing one takes a stand-in. */
function harnessSettings(project: string): string[] {
  const installed = installedOfferedAgents();
  return pluginRegistry.getAll().flatMap(({ metadata, capabilities }) => capabilities.sessionBundle.projectSettings
    .map((name) => join(project, name))
    .filter((path) => !installed || installed.includes(metadata.id) || existsSync(path)));
}

/**
 * What a sandboxed agent may not write in a git folder, and so what the look for new links there (`linksIn`) passes over:
 * `hooks` and `config`, the redirect files `commondir` and `config.worktree`, the same of each linked worktree and submodule
 * (`worktrees`, `modules`), `info`, which Gugu writes itself, and `lfs`, the files git-lfs keeps.
 */
export const KEPT_IN_GIT: readonly string[] = ['hooks', 'config', 'commondir', 'config.worktree', 'worktrees', 'modules', 'info', 'lfs'];

/**
 * @@@git-redirect-guard - what git runs a command from in a project, and the files that say where it reads those from.
 * A real repo: `KEPT_IN_GIT`. No repo, or the `.git` file of a linked worktree or submodule: the whole `.git`, so the agent
 * cannot forge one that Gugu's own `git status`/`diff` would then read.
 */
async function plannedGitGuard(project: string): Promise<string[]> {
  const gitDir = join(project, '.git');
  const stat = await lstat(gitDir).catch(() => null);
  if (!stat?.isDirectory()) return [gitDir];
  return KEPT_IN_GIT.map((name) => join(gitDir, name));
}

/** The git settings whose command Gugu's own git runs. */
const GIT_COMMANDS = /^(filter\..+\.(clean|smudge|process)|core\.(fsmonitor|sshcommand|askpass|gitproxy|editor)|credential\.(.+\.)?helper|hook\..+\.command|remote\..+\.(uploadpack|receivepack)|merge\..+\.driver|gpg\.(.+\.)?program)$/;
/** The value is another settings file, whether its condition holds now or not. */
const GIT_INCLUDES = /^include(if\..+)?\.path$/;

/**
 * Files of the project that git's settings lead to: other settings files they include, and what their commands name (only
 * that, not what such a script goes on to load). The settings are those git reads there, of a bigger repository around the
 * project too, and those of its submodules and linked worktrees.
 */
async function gitProgramFiles(project: string): Promise<string[]> {
  const git = createGitExec({ cwd: project });
  const said = (...args: string[]) => git.exec(args).then(({ stdout }) => stdout, () => '');
  const files: string[] = [], read = new Set<string>();
  /** `file`: where this is set; `top`: the work tree it is for, where its commands run. */
  const look = async (key: string, value: string, file: string, top: string): Promise<void> => {
    if (GIT_INCLUDES.test(key)) {
      const included = resolve(dirname(file), value.replace(/^~(?=\/)/, homedir()));
      files.push(included);
      await lookIn(included, top);
    }
    if (!GIT_COMMANDS.test(key)) return;
    for (const word of value.split(/[\s'"=;|&()]+/).filter(Boolean)) {
      if (word.includes('/') || await lstat(join(top, word)).catch(() => null)) files.push(resolve(top, word));
    }
  };
  const lookIn = async (file: string, top: string): Promise<void> => {
    if (read.has(file)) return;
    read.add(file);
    for (const [key, value] of entriesOf(await said('config', '--file', file, '--list', '-z'))) await look(key, value, file, top);
  };
  // An include is listed whether its condition holds now or not, but only one that holds is followed.
  const top = (await said('rev-parse', '--show-toplevel')).trim() || project;
  const all = (await said('config', '--list', '--show-origin', '-z')).split('\0');
  for (let i = 0; i + 1 < all.length; i += 2) {
    const [[key, value]] = entriesOf(all[i + 1]!) as [[string, string]];
    await look(key, value, resolve(top, all[i]!.replace(/^file:/, '')), top);
  }
  for (const [file, worktree] of await innerSettings(join(project, '.git'))) await lookIn(file, worktree);
  // One that is a link is run from where it leads.
  const real = await Promise.all(files.map((file) => realpath(file).catch(() => file)));
  return [...new Set([...files, ...real])].filter((file) => file.startsWith(project + sep));
}

/** The settings files of a repository's submodules and linked worktrees, each with its work tree. */
async function innerSettings(gitDir: string): Promise<[file: string, worktree: string][]> {
  const text = (file: string) => readFile(file, 'utf8').then((said) => said.trim(), () => null);
  const worktrees = await readdir(join(gitDir, 'worktrees')).catch(() => []);
  const found = await Promise.all(worktrees.map(async (name): Promise<[string, string][]> => {
    const own = join(gitDir, 'worktrees', name), leadsTo = await text(join(own, 'gitdir'));
    return leadsTo ? [[join(own, 'config.worktree'), dirname(resolve(own, leadsTo))]] : [];
  }));
  // A submodule's name can have slashes, and it can have submodules of its own.
  const modules = async (dir: string): Promise<[string, string][]> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    if (entries.some((entry) => entry.name === 'HEAD')) {
      const worktree = /^\s*worktree\s*=\s*(.+)$/m.exec(await text(join(dir, 'config')) ?? '')?.[1] ?? '.';
      return [[join(dir, 'config'), resolve(dir, worktree)], ...await modules(join(dir, 'modules'))];
    }
    return (await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => modules(join(dir, entry.name))))).flat();
  };
  return [...found.flat(), ...await modules(join(gitDir, 'modules'))];
}

/** `git config --list -z`: the name, a new line, the value; no new line when it has none. */
const entriesOf = (list: string): [string, string][] => list.split('\0').filter(Boolean).map((entry) => {
  const at = entry.indexOf('\n');
  return at < 0 ? [entry, ''] : [entry.slice(0, at), entry.slice(at + 1)];
});
