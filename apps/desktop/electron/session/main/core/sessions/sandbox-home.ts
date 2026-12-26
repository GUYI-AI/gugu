import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { resolveGuguHome } from '@gugu/core';
import { openRecord } from '@gugu/core/local/files/openChecked';
import { homePath } from '@gugu/core/local/state/localData';

/**
 * @@@sandbox-home - every sandboxed session has a config folder of its own, for its engine's settings, state and records.
 * Its engine writes there and never in the one all other sessions of that engine share. It stays for as long as the
 * session does and goes with it when that is permanently deleted.
 *
 * The agent can put a link anywhere in `config`. So what Gugu makes is made beside it, where the agent cannot write, and
 * takes its place there by one rename; what Gugu reads in it is opened by `openRecord`.
 */
function sandboxFolder(sessionId: string): string {
  if (!/^[\w-]+$/.test(sessionId)) throw new Error(`Not a session id: ${sessionId}`);
  return homePath(resolveGuguHome(process.env), 'sandbox-homes', sessionId);
}

/** The config folder of this sandboxed session's engine. */
export const sandboxConfigRoot = (sessionId: string): string => join(sandboxFolder(sessionId), 'config');

const missing = (error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return null; };

/** A folder is linked entry by entry: Codex adds its own skills beside the person's. Its own ones start with a dot. */
async function linkTo(from: string, to: string): Promise<void> {
  if (!(await lstat(from)).isDirectory()) return symlink(from, to);
  await mkdir(to);
  for (const name of await readdir(from)) if (!name.startsWith('.')) await symlink(join(from, name), join(to, name));
}

/** Ordinary files only: a link there is the agent's, and may lead anywhere. */
async function copyRecords(from: string, to: string): Promise<void> {
  await mkdir(to);
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    if (entry.isDirectory()) await copyRecords(source, target);
    else if (entry.isFile()) {
      const file = await openRecord(source);
      try { await pipeline(file.createReadStream({ autoClose: false }), createWriteStream(target, { mode: 0o600 })); }
      finally { await file.close(); }
    }
  }
}

/**
 * Readies the config folder before the engine starts: the person's skills and instructions as links to the shared ones,
 * as they are now, and for the first start of a fork its source's records, whole or not at all.
 */
export async function prepareSandboxHome(sessionId: string, bring: readonly string[], fork?: { source: string; records: readonly string[] }): Promise<string> {
  const config = sandboxConfigRoot(sessionId);
  const next = join(dirname(config), 'next');
  await rm(next, { recursive: true, force: true });
  await mkdir(config, { recursive: true, mode: 0o700 });
  await mkdir(join(next, 'old'), { recursive: true });
  const place = async (name: string, from: string, make: (from: string, to: string) => Promise<void>) => {
    const made = await lstat(from).catch(missing);
    if (made) await make(from, join(next, name));
    await rename(join(config, name), join(next, 'old', name)).catch(missing);
    if (made) await rename(join(next, name), join(config, name));
  };
  for (const from of bring) await place(from.slice(dirname(from).length + 1), from, linkTo);
  for (const name of fork?.records ?? []) await place(name, join(sandboxConfigRoot(fork!.source), name), copyRecords);
  await rm(next, { recursive: true, force: true });
  return config;
}

/** Moved out of the agent's reach first: something it left running cannot turn a folder into a link while it is deleted. */
export async function dropSandboxHome(sessionId: string): Promise<void> {
  const folder = sandboxFolder(sessionId), gone = `${folder}.deleted`;
  await rename(folder, gone).catch(missing);
  await rm(gone, { recursive: true, force: true });
}
