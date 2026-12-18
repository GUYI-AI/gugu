import { mkdir, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * @@@session-registry — which sessions run from a managed version directory, kept by the sessions themselves.
 * A POSIX launcher writes `<version directory>/.gugu-sessions/<its pid>` and then execs the agent: exec keeps the pid,
 * so the file names the agent's own process. A process title the agent rewrites later (pi, command-code) cannot hide it.
 * A reused pid only keeps a version longer; it never removes one in use. Windows has none: a `.cmd` launcher has no pid
 * of its own to write, and there the command line is enough.
 */
export const SESSION_REGISTRY = '.gugu-sessions';

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // EPERM: the pid lives, under another user — counts as alive.
    if (code === 'EPERM') return true;
    if (code === 'ESRCH') return false;
    throw error;
  }
}

/** Registered pids still alive; null when the directory has no registry (published by a launcher before it). Read errors throw. */
export async function liveRegisteredSessions(directory: string): Promise<number[] | null> {
  let names: string[];
  try { names = await readdir(path.join(directory, SESSION_REGISTRY)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  return names.filter(name => /^\d+$/.test(name)).map(Number).filter(alive);
}

/** At publication: the current version gets its registry, and registrations of ended sessions are removed. */
export async function prepareSessionRegistry(directory: string): Promise<void> {
  const registry = path.join(directory, SESSION_REGISTRY);
  await mkdir(registry, { recursive: true });
  for (const name of await readdir(registry)) {
    if (/^\d+$/.test(name) && alive(Number(name))) continue;
    try { await unlink(path.join(registry, name)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
