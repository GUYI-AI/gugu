import { createHash } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { dirname, sep } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from '@gugu/core/local/childProcess';
import { boxedGit } from '@gugu/session-runtime/box';
import { eq, sql } from 'drizzle-orm';
import { sessionHostCopy } from '@main/core/host-copy';
import { sandboxFolder } from '@main/core/sessions/sandbox-home';
import { getGitExecutable } from '@main/core/utils/exec';
import { db } from '@main/db/client';
import { sessions, workspaces } from '@main/db/schema';
import { projectGuard } from './project-guard';

/** Whether a sandboxed session has this folder, one around it or one inside it: its agent can write what git reads there. */
export async function sandboxWorksIn(folder: string): Promise<boolean> {
  const rows = await db.selectDistinct({ path: workspaces.path }).from(sessions).innerJoin(workspaces, eq(sessions.workspaceId, workspaces.id)).where(sql`json_extract(${sessions.config}, '$.sandbox')`);
  const real = (path: string) => realpath(path).catch(() => path);
  const [here, ...theirs] = await Promise.all([folder, ...rows.flatMap(({ path }) => path ?? [])].map(real));
  return theirs.some((path) => `${here}${sep}`.startsWith(path + sep) || path.startsWith(here + sep));
}

const launchers = new Map<string, Promise<string>>();

/**
 * @@@git-program - the git that reads this folder for Gugu, by itself or for a page. Where a sandboxed session works it runs in
 * a box of its own, for a repository's settings can name programs, and git runs them. What a person does with git (commit,
 * push, pull) runs as in their terminal.
 */
export async function gitProgram(folder: string): Promise<string> {
  const git = getGitExecutable();
  if (!await sandboxWorksIn(folder)) return git;
  const { stdout } = await promisify(execFile)(git, ['-C', folder, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
  let launcher = launchers.get(stdout);
  if (!launcher) {
    const [folder, repository] = stdout.trim().split('\n') as [string, string];
    const file = sandboxFolder(`git-${createHash('sha256').update(stdout).digest('hex').slice(0, 16)}`);
    launcher = mkdir(dirname(file), { recursive: true }).then(() => boxedGit(file, git, { folder, repository, keep: projectGuard(folder) }, sessionHostCopy().sandbox.start));
    launchers.set(stdout, launcher);
    launcher.catch(() => launchers.delete(stdout));
  }
  return launcher;
}
