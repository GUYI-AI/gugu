import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, readlink, realpath, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { homePath } from '@gugu/core/local/state/localData';
import { agentHomesHome } from '@gugu/session-core/agents/plugins';
import type { BoundExec } from '@gugu/session-core/exec';
import { startedByPerson } from '@gugu/session-core/git/git-env';
import { sessionHostCopy } from '@main/core/host-copy';
import { hostText } from '../../../../../shared/host-localization';
import { KEPT_IN_GIT } from './project-guard';

/**
 * @@@sandboxed-projects - the projects a sandbox has run in, on this computer, whichever account's. What the agent left there
 * stays after its session, so Gugu goes by this, not by which sessions run now. One file each, in the machine's Gugu home.
 * Nothing here changes what Gugu does in any other project.
 */
interface SandboxedProject {
  project: string;
  /** Links in its git folder and where each leads, as found before the first sandbox ran there; never updated. */
  links: Record<string, string>;
}

const folder = () => homePath(agentHomesHome(process.env), 'sandboxed-projects');
const under = (path: string, project: string) => path === project || path.startsWith(project + sep);

/** By file name: once there, a file never changes. */
const known = new Map<string, SandboxedProject>();
async function sandboxedProjects(): Promise<SandboxedProject[]> {
  const names = await readdir(folder()).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return []; });
  return Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) => {
    const project = known.get(name) ?? JSON.parse(await readFile(join(folder(), name), 'utf8')) as SandboxedProject;
    known.set(name, project);
    return project;
  }));
}

/** Before a sandbox starts in `project`; whether it is the first there. */
export async function rememberSandboxedProject(project: string): Promise<boolean> {
  if ((await sandboxedProjects()).some((one) => one.project === project)) return false;
  await mkdir(folder(), { recursive: true, mode: 0o700 });
  const record: SandboxedProject = { project, links: await linksIn(join(project, '.git')) };
  const file = join(folder(), createHash('sha256').update(project).digest('hex')), written = `${file}.${randomUUID()}`;
  await writeFile(written, JSON.stringify(record), { mode: 0o600 });
  // Whole at once, and never over another process's.
  await link(written, `${file}.json`).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  await unlink(written);
  return true;
}

/** The sandboxed project this folder is, is in, or has in it. */
export async function sandboxedAround(path: string): Promise<string | null> {
  const projects = await sandboxedProjects();
  if (!projects.length) return null;
  const real = await realpath(path).catch(() => path);
  return projects.find(({ project }) => under(real, project) || under(project, real))?.project ?? null;
}

/** Every link in a git folder that git could write through. What an agent cannot write (`KEPT_IN_GIT`) is not looked into. */
async function linksIn(gitDir: string): Promise<Record<string, string>> {
  const links: Record<string, string> = {};
  const look = async (dir: string, deep: boolean): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.map(async (entry) => {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) links[path] = await readlink(path);
      else if (entry.isDirectory() && deep && !(dir === gitDir && KEPT_IN_GIT.includes(entry.name))) {
        await look(path, dir !== join(gitDir, 'objects'));
      }
    }));
  };
  if ((await lstat(gitDir).catch(() => null))?.isDirectory()) await look(gitDir, true);
  return links;
}

/** The nearest folder from here up that has a `.git`: which projects a command may touch. Whose git folder it is, git says. */
async function repositoryAbove(path: string): Promise<string> {
  if (await lstat(join(path, '.git')).catch(() => null)) return path;
  return dirname(path) === path ? path : repositoryAbove(dirname(path));
}

/** Where git itself, as it would run in `folder`, finds the repository, and the folder with its settings; `rev-parse` runs nothing. */
async function gitDirs(git: BoundExec, folder: string): Promise<{ own: string; common: string }> {
  const { stdout } = await git.withCwd(folder).exec(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
  const [own, common] = await Promise.all(stdout.trim().split('\n').map((path) => realpath(path)));
  return { own: own!, common: common! };
}

/**
 * Whether what git reads in `folder`, inside a sandboxed project, is what the sandbox keeps read-only: the git folder of the
 * repository the project is in, or that of a submodule or linked worktree of it. A repository the agent made has its settings
 * elsewhere, whatever it is laid out like. Throws git's own error where git finds none.
 */
async function isKept(git: BoundExec, project: string, folder: string): Promise<boolean> {
  const { own, common } = await gitDirs(git, folder);
  const { common: kept } = await gitDirs(git, project).catch(() => ({ common: null }));
  if (!kept || (under(kept, project) && !(kept === join(project, '.git') && (await lstat(kept)).isDirectory()))) return false;
  const [modules, worktrees] = [join(kept, 'modules'), join(kept, 'worktrees')];
  return (own === kept || under(own, modules) || under(own, worktrees)) && (common === kept || under(common, modules));
}

/** These neither write nor run anything, whatever the settings say. */
const HARMLESS = /^(rev-parse |symbolic-ref |branch --show-current$|remote( -v)?$)/;

const refused = (why: keyof ReturnType<typeof sessionHostCopy>['gitNotRun'], names: Record<string, string>) =>
  new Error(hostText(sessionHostCopy().gitNotRun[why], names));

/**
 * Asked before any git Gugu runs, with that very git; true when a sandbox has run in this repository, or in a folder of it.
 * Then it throws, in words for the person, where git would run or write what the agent put there: with settings the sandbox
 * does not keep (`isKept`; for what a person starts, in each submodule too, since git goes into them), and through a link
 * that was not there before. Between this and git's own look the agent could still change it, while its session runs.
 */
export async function requireTrustedGit(git: BoundExec, args: readonly string[]): Promise<boolean> {
  const projects = await sandboxedProjects();
  if (!projects.length) return false;
  const [folderArg, named] = args[0] === '-C' ? [args[1]!, args.slice(2)] : ['.', args];
  const at = await realpath(resolve(git.cwd, folderArg)).catch(() => null);
  if (!at) return false;
  const above = await repositoryAbove(at);
  const here = projects.filter(({ project }) => under(at, project) || under(project, above));
  if (!here.length || HARMLESS.test(named.join(' '))) return here.length > 0;
  const submodules = startedByPerson(named) ? await submodulePaths(git.withCwd(at)) : [];
  for (const { project, links } of here) {
    for (const folder of [at, ...submodules]) if (under(folder, project) && !await isKept(git, project, folder)) throw refused(folder === project ? 'project' : 'folder', { folder, project });
    const { common } = await gitDirs(git, at);
    const added = under(common, project) ? Object.entries(await linksIn(common)).find(([path, to]) => links[path] !== to) : undefined;
    if (added) throw refused('link', { link: added[0], to: added[1] });
  }
  return true;
}

/** The folders the index names as submodules, those that are there. */
async function submodulePaths(git: BoundExec): Promise<string[]> {
  const top = (await git.exec(['rev-parse', '--show-toplevel'])).stdout.trim();
  const { stdout } = await git.withCwd(top).exec(['ls-files', '--stage', '-z']);
  const paths = stdout.split('\0').filter((line) => line.startsWith('160000 ')).map((line) => join(top, line.slice(line.indexOf('\t') + 1)));
  return (await Promise.all(paths.map((path) => realpath(path).catch(() => null)))).filter((path) => path !== null);
}
