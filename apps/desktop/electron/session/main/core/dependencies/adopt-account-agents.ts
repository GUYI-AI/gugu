import { chmod, copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { homePath } from '@gugu/core/local/state/localData';
import { managedAgentPrefix } from './managed-agent-home';
import { withManagedLauncherPublication } from './managed-launcher-publication';

const exists = (file: string) => stat(file).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

const installs = (agents: string, ...rest: string[]) => path.join(agents, 'mise', 'data', 'installs', ...rest);

/** A path as a POSIX launcher spells it, inside single quotes (mise-installer.ts `managedLauncher`). */
const quoted = (value: string) => value.replaceAll("'", "'\\''");

/** In each quoted path into an install, the agents folder as the launcher spells it. That need not be how the account's
 * home is named now (a link on the way), and the files move either way. */
const NAMED_FOLDER = /'(?:[^']|'\\'')*?(?=\/mise\/data\/installs\/)/g;

async function adopt(from: string, to: string, name: string): Promise<boolean> {
  const launcher = path.join(to, 'mise-bin', name);
  if (await exists(launcher)) return false;
  const script = await readFile(path.join(from, 'mise-bin', name), 'utf8');
  const used = [...script.matchAll(/mise[\\/]data[\\/]installs[\\/]([^\\/'"]+)[\\/]([^\\/'"]+)/g)];
  const tool = used.find(([, slug]) => slug !== 'node')?.[1];
  // The computer already has this agent, or this launcher runs nothing Gugu installed.
  if (!tool || await exists(installs(to, tool))) return false;
  // Node is copied, not moved: the connector commands saved in an account name the one in its old place.
  for (const [, slug, version] of used) {
    if (slug === 'node' && !await exists(installs(to, slug, version!))) {
      await cp(installs(from, slug, version!), installs(to, slug, version!), { recursive: true, verbatimSymlinks: true });
    }
  }
  const binary = name.replace(/\.cmd$/i, '');
  await mkdir(path.join(to, 'mise', 'operations', binary), { recursive: true });
  await copyFile(path.join(from, 'mise', 'operations', binary, 'global.toml'), path.join(to, 'mise', 'operations', binary, 'global.toml'));
  await mkdir(installs(to), { recursive: true });
  // The tool's whole folder: mise removes nothing from a lone version folder it did not put there itself.
  await rename(installs(from, tool), installs(to, tool));
  // Windows launchers are relative to themselves; the others name the folder.
  await writeFile(launcher + '.tmp', script.replace(NAMED_FOLDER, () => "'" + quoted(to)));
  await chmod(launcher + '.tmp', 0o755);
  await rename(launcher + '.tmp', launcher);
  await rm(path.join(from, 'mise-bin', name));
  return true;
}

/**
 * @@@adopt-account-agents - Each account's process used to install agents under its own home. Before it starts, what
 * it has that the computer's folder lacks moves there (managed-agent-home.ts @@@computer-agents), so nobody downloads
 * again. One that cannot be moved (a program still running from it) is installed anew when it is next needed.
 */
export async function adoptAccountAgents(accountHome: string, warn: (message: string, detail: object) => void): Promise<string[]> {
  const from = homePath(accountHome, 'agents'), to = managedAgentPrefix();
  if (from === to) return [];
  const names = await readdir(path.join(from, 'mise-bin')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const launchers = names.filter(name => !name.startsWith('.') && !name.endsWith('.tmp'));
  if (!launchers.length) return [];
  return withManagedLauncherPublication(async assertOwned => {
    const adopted: string[] = [];
    for (const name of launchers) {
      assertOwned();
      try { if (await adopt(from, to, name)) adopted.push(name); }
      catch (error) { warn('could not move an installed agent; it will be installed again', { agent: name, error: String(error) }); }
    }
    return adopted;
  });
}
