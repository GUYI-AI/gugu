import { cp, lstat, mkdir, readdir, rm, symlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { resolveGuguHome } from '@gugu/core';
import { homePath } from '@gugu/core/local/state/localData';
import { PROJECT_CONFIG_FILE_NAMES } from '@shared/core/project-settings/project-settings';

/**
 * @@@sandbox-home - every sandboxed session has a config folder of its own, for its engine's settings, state and records.
 * Its engine writes there and never in the one all other sessions of that engine share. It stays for as long as the
 * session does and goes with it when that is permanently deleted.
 */
export function sandboxFolder(sessionId: string): string {
  if (!/^[\w-]+$/.test(sessionId)) throw new Error(`Not a session id: ${sessionId}`);
  return homePath(resolveGuguHome(process.env), 'sandbox-homes', sessionId);
}

/** What a sandbox may not write in its project: Gugu runs the scripts these name outside it. */
export const sandboxDenyWrite = (project: string): string[] => PROJECT_CONFIG_FILE_NAMES.map((name) => join(project, name));

/** The config folder of this sandboxed session's engine. */
export const sandboxConfigRoot = (sessionId: string): string => join(sandboxFolder(sessionId), 'config');

const missing = (error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return null; };

/** A name in the config folder that the box may not write, for srt then keeps the folder where it is. Nothing is kept there. */
export const sandboxConfigPin = (config: string): string => join(config, '.kept');

/** The config folder, for a start. A link in its place is an agent's: what Gugu clears there, or lets a box write, would be behind it. */
export async function sandboxConfigFolder(sessionId: string): Promise<string> {
  const config = sandboxConfigRoot(sessionId);
  if ((await lstat(config).catch(missing))?.isSymbolicLink()) await rm(config);
  await mkdir(config, { recursive: true, mode: 0o700 });
  // Linux's box keeps only what is there: whatever an agent left under that name would be kept with it.
  await rm(sandboxConfigPin(config), { recursive: true, force: true });
  return config;
}

/** A folder is linked entry by entry: Codex adds its own skills beside the person's. Its own ones start with a dot. */
async function linkTo(from: string, to: string): Promise<void> {
  const shared = await lstat(from).catch(missing);
  if (!shared) return;
  if (!shared.isDirectory()) return symlink(from, to);
  await mkdir(to);
  for (const name of await readdir(from)) if (!name.startsWith('.')) await symlink(join(from, name), join(to, name));
}

/** Ordinary folders and files only: a link there is the agent's, and may lead anywhere. */
const ordinary = async (path: string) => { const it = await lstat(path); return it.isDirectory() || it.isFile(); };

/**
 * Readies the config folder before the engine starts: the person's skills and instructions as links to the shared ones,
 * as they are now, and for the first start of a fork its source's records.
 */
export async function prepareSandboxHome(sessionId: string, bring: readonly string[], fork?: { source: string; records: readonly string[] }): Promise<string> {
  const config = await sandboxConfigFolder(sessionId);
  const clear = async (name: string) => { await rm(join(config, name), { recursive: true, force: true }); return join(config, name); };
  for (const from of bring) await linkTo(from, await clear(basename(from)));
  for (const name of fork?.records ?? []) {
    const from = join(await sandboxConfigFolder(fork!.source), name), to = await clear(name);
    if (await lstat(from).catch(missing)) await cp(from, to, { recursive: true, filter: ordinary });
  }
  return config;
}

export const dropSandboxHome = (sessionId: string): Promise<void> => rm(sandboxFolder(sessionId), { recursive: true, force: true });
