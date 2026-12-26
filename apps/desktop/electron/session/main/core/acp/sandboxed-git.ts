import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { boxedGit } from '@gugu/session-runtime/box';
import { sql } from 'drizzle-orm';
import { sessionHostCopy } from '@main/core/host-copy';
import { sandboxFolder } from '@main/core/sessions/sandbox-home';
import { getGitExecutable } from '@main/core/utils/exec';
import { db } from '@main/db/client';
import { sessions, workspaces } from '@main/db/schema';
import { projectGuard } from './project-guard';
import { hostText } from '../../../../../shared/host-localization';

const isIn = (path: string, folder: string) => `${path}${sep}`.startsWith(folder + sep);

/** The folders of sandboxed sessions that are this one, around it or inside it: their agents can write what git reads here. */
function sandboxesAt(folder: string): string[] {
  const within = (path: unknown, around: unknown) => sql`substr(${path}, 1, length(${around}) + 1) = ${around} || ${sep}`;
  // The folders first: there are few, and a session's config is only read in those.
  return db.select({ path: workspaces.path }).from(workspaces).where(sql`(${workspaces.path} = ${folder} or ${within(folder, workspaces.path)} or ${within(workspaces.path, folder)})
    and exists (select 1 from ${sessions} where ${sessions.workspaceId} = ${workspaces.id} and json_extract(${sessions.config}, '$.sandbox'))`).all().map(({ path }) => path!);
}
export const sandboxWorksIn = (folder: string): boolean => sandboxesAt(folder).length > 0;

/**
 * What git needs here from outside the folder an agent can write. That folder's own `.git` may say anything, so one that leads
 * out of it counts only when the repository there, which the agent cannot write, names it back, as for a linked worktree.
 */
async function repositoryOutside(from: string, agentFolder?: string): Promise<string[]> {
  const agents = (path: string) => agentFolder !== undefined && isIn(path, agentFolder);
  let top = from;
  while (!existsSync(join(top, '.git'))) { if (dirname(top) === top) return []; top = dirname(top); }
  const link = join(top, '.git'), it = await lstat(link), outside = agents(top) ? [] : [top];
  if (it.isDirectory()) return outside;
  const text = (file: string) => readFile(file, 'utf8').then((said) => resolve(dirname(file), said.replace(/^gitdir:/, '').trim()));
  const repository = it.isFile() ? await text(link) : undefined;
  if (!repository || (agents(top) && !agents(repository) && await text(join(repository, 'gitdir')).catch(() => undefined) !== link)) throw new Error(hostText(sessionHostCopy().sandbox.repositoryOutside, { folder: top }));
  return agents(repository) ? outside : [...outside, await text(join(repository, 'commondir')).catch(() => repository)];
}

const launchers = new Map<string, Promise<string>>();

/**
 * @@@git-program - the git that reads this folder for Gugu, by itself or for a page. Where a sandboxed session works it runs in
 * a box of its own, for a repository's settings can name programs, and git runs them. What a person does with git (commit,
 * push, pull) runs as in their terminal.
 */
export async function gitProgram(folder: string): Promise<string> {
  const git = getGitExecutable(), sandboxes = sandboxesAt(folder);
  if (!sandboxes.length) return git;
  const own = sandboxes.filter((path) => isIn(folder, path)).sort((a, b) => b.length - a.length).slice(0, 1);
  const place = { write: own, read: await repositoryOutside(folder, own[0]), keep: own.flatMap(projectGuard) }, key = JSON.stringify(place);
  let launcher = launchers.get(key);
  if (!launcher) {
    const file = sandboxFolder(`git-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`);
    launcher = mkdir(dirname(file), { recursive: true }).then(() => boxedGit(file, git, place, sessionHostCopy().sandbox.start));
    launchers.set(key, launcher);
    launcher.catch(() => launchers.delete(key));
  }
  return launcher;
}
