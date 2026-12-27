import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { boxedGit } from '@gugu/session-runtime/box';
import { sql } from 'drizzle-orm';
import { sessionHostCopy } from '@main/core/host-copy';
import { sandboxDenyWrite, sandboxFolder } from '@main/core/sessions/sandbox-home';
import { getGitExecutable } from '@main/core/utils/exec';
import { db } from '@main/db/client';
import { sessions, workspaces } from '@main/db/schema';
import { hostText } from '../../../../../shared/host-localization';

const isIn = (path: string, folder: string) => `${path}${sep}`.startsWith(folder + sep);
const real = (path: string) => realpath(path).catch(() => path);
const pointed = (file: string) => readFile(file, 'utf8').then((said) => resolve(dirname(file), said.replace(/^gitdir:/, '').trim()));

/** The nearest `.git` at or above a folder, and where it leads: this worktree's folder in the repository, and the one all its worktrees share. */
async function dotGit(from: string) {
  let top = from;
  while (!existsSync(join(top, '.git'))) { if (dirname(top) === top) return undefined; top = dirname(top); }
  const link = join(top, '.git'), it = await lstat(link), gitDir = it.isFile() ? await pointed(link) : link;
  return { top, link, it, gitDir, commonDir: await pointed(join(gitDir, 'commondir')).catch(() => gitDir) };
}

/**
 * The folders of sandboxed sessions whose agents can write what git reads here: those that are this one, around it or inside
 * it, and those around its repository, which another worktree of it may be.
 */
async function sandboxesAt(folder: string): Promise<string[]> {
  // The folders first: there are few, and a session's config is only read in those.
  const all = db.select({ path: workspaces.path }).from(workspaces).where(sql`exists (select 1 from ${sessions}
    where ${sessions.workspaceId} = ${workspaces.id} and json_extract(${sessions.config}, '$.sandbox'))`).all().flatMap(({ path }) => path ?? []);
  if (!all.length) return [];
  const found = await dotGit(folder), repository = found ? await Promise.all([found.gitDir, found.commonDir].map(real)) : [];
  const reached = await Promise.all(all.map(async (path) => {
    if (isIn(folder, path) || isIn(path, folder)) return true;
    const around = await real(path);
    return repository.some((part) => isIn(part, around));
  }));
  return all.filter((_, at) => reached[at]);
}
export const sandboxWorksIn = async (folder: string): Promise<boolean> => (await sandboxesAt(folder)).length > 0;

/**
 * What git needs here from outside the folder an agent can write. That folder's own `.git` may say anything, so one that leads
 * out of it counts only when the repository there, which the agent cannot write, names it back, as for a linked worktree.
 */
async function repositoryOutside(from: string, agentFolder?: string): Promise<string[]> {
  const agents = (path: string) => agentFolder !== undefined && isIn(path, agentFolder);
  const found = await dotGit(from);
  if (!found) return [];
  const { top, link, it, gitDir, commonDir } = found, outside = agents(top) ? [] : [top];
  if (it.isDirectory()) return outside;
  if (!it.isFile() || (agents(top) && !agents(gitDir) && await pointed(join(gitDir, 'gitdir')).catch(() => undefined) !== link)) throw new Error(hostText(sessionHostCopy().sandbox.repositoryOutside, { folder: top }));
  return agents(gitDir) ? outside : [...outside, commonDir];
}

/**
 * The folder all worktrees of this repository share, when it is inside a sandboxed session's: a merge preview writes there what
 * it works out. All of it, not only `objects`: the box mounts what it may read over what it may write inside it.
 */
async function writableRepository(folder: string, sandboxes: readonly string[]): Promise<string[]> {
  const found = await dotGit(folder);
  if (!found) return [];
  const repository = await real(found.commonDir), around = await Promise.all(sandboxes.map(real));
  return around.some((path) => isIn(repository, path)) ? [repository] : [];
}

const launchers = new Map<string, Promise<string>>();

/**
 * @@@git-program - the git that reads this folder for Gugu, by itself or for a page. Where a sandboxed session works it runs in
 * a box of its own, for a repository's settings can name programs, and git runs them. What a person does with git (commit,
 * push, pull) runs as in their terminal.
 */
export async function gitProgram(folder: string): Promise<string> {
  const git = getGitExecutable(), sandboxes = await sandboxesAt(folder);
  if (!sandboxes.length) return git;
  const own = sandboxes.filter((path) => isIn(folder, path)).sort((a, b) => b.length - a.length).slice(0, 1);
  const read = await repositoryOutside(folder, own[0]);
  // A folder above the sessions' that is in no repository: there are no settings here an agent wrote, and a box would hide it.
  if (!own.length && !read.length) return git;
  // Not for a session's own folder: what its agent wrote there must not reach a repository it cannot.
  const write = own.length ? own : await writableRepository(folder, sandboxes);
  const place = { write, read, denyWrite: own.flatMap(sandboxDenyWrite) }, key = JSON.stringify(place);
  let launcher = launchers.get(key);
  if (!launcher) {
    const file = sandboxFolder(`git-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`);
    launcher = mkdir(dirname(file), { recursive: true }).then(() => boxedGit(file, git, place, sessionHostCopy().sandbox.start));
    launchers.set(key, launcher);
    launcher.catch(() => launchers.delete(key));
  }
  return launcher;
}
