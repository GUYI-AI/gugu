import { access, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { lockLocalFile } from '../../lib/proper-lockfile';
import { buildAgentEnv } from '@main/core/pty/pty-env';
import type { ManagedAgentVersions, ManagedAgentVersionCleanup } from '@shared/core/agents/managed-versions';
import { managedAgentPrefix, managedMiseBinDir } from './managed-agent-home';
import { bundledMisePath, miseEnvironment, miseToolName } from './mise-installer';
import { MISE_COMMAND_TIMEOUT_MS, runMiseProcess } from '../../../../foundation/mise-process';
import type { MiseTarget } from './mise-distribution';
import { withManagedLauncherPublication } from './managed-launcher-publication';
import { listLiveProcesses, type LiveProcess } from '../../../../foundation/enginePidReap';
import { log } from '@main/lib/logger';

type Entry = { version: string; install_path: string; installed: boolean };
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

/** Recognize the exact launcher format we publish, with a directory boundary, never a version guess. */
function currentManagedEntry(entries: Entry[], script: string, launcherDirectory: string, platform = process.platform): Entry {
  const paths = platform === 'win32' ? path.win32 : path;
  const lines = script.split(/\r?\n/);
  const matches = entries.filter(entry => {
    if (!entry.installed) return false;
    const directory = paths.resolve(entry.install_path) + paths.sep;
    const prefix = platform === 'win32'
      ? '"%~dp0' + paths.relative(launcherDirectory, directory) + paths.sep
      : 'exec ' + quote(directory).slice(0, -1);
    return lines.some(line => platform === 'win32' ? line.toLowerCase().startsWith(prefix.toLowerCase()) : line.startsWith(prefix));
  });
  if (matches.length !== 1) throw new Error('The current managed installation could not be identified');
  return matches[0]!;
}

/**
 * Old versions a live process still runs from: its command line or its environment names a path inside the version's
 * directory. One rule, a substring over the whole environment, not one variable:
 * - Gugu's launchers exec the version's executable (or its node entry) by that path, so the command line shows it,
 *   unless the program rewrites its process title (pi, command-code: only `pi` is left, measured on Linux).
 * - The launcher exports `GUGU_MANAGED_INSTALL=<version directory>` (`@@@in-use-marker`), which the session inherits.
 * - Sessions started by launchers published before that marker are covered by the same rule: the package manager's
 *   `.bin` shim already puts the version directory into `NODE_PATH`. No package-name fallback, no reliance on that name.
 * A stray match (a PATH naming a version directory) only keeps a version longer; it never removes one in use.
 */
export async function versionsInUse(entries: Entry[], processes: LiveProcess[], platform = process.platform): Promise<string[]> {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const fold = (value: string) => platform === 'win32' ? value.toLowerCase() : value;
  const commands = processes.map(item => fold(item.command + '\n' + (item.environment ?? '')));
  const used = new Set<string>();
  for (const entry of entries) {
    const directories = new Set([paths.resolve(entry.install_path)]);
    try { directories.add(await realpath(entry.install_path)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const prefixes = [...directories].map(directory => fold(directory + paths.sep));
    if (commands.some(command => prefixes.some(prefix => command.includes(prefix)))) used.add(entry.version);
  }
  return [...used];
}

async function context(target: MiseTarget) {
  const root = path.join(managedAgentPrefix(), 'mise');
  const work = path.join(root, 'operations', target.binary);
  await access(work);
  const mise = bundledMisePath();
  await access(mise);
  const env = miseEnvironment(root, path.join(work, 'global.toml'), buildAgentEnv());
  const tool = miseToolName(target);
  const run = (args: string[]) => runMiseProcess(mise, args, { cwd: work, env, signal: AbortSignal.timeout(MISE_COMMAND_TIMEOUT_MS) });
  const inventory = async (): Promise<Entry[]> => {
    const value: unknown = JSON.parse(await run(['ls', '--json', tool]));
    if (!Array.isArray(value) || value.some((entry: { version?: unknown; install_path?: unknown; installed?: unknown } | null) => !entry || typeof entry.version !== 'string'
      || !/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/.test(entry.version) || typeof entry.install_path !== 'string' || typeof entry.installed !== 'boolean')) {
      throw new Error('Invalid managed installation inventory');
    }
    return value;
  };
  const snapshot = async (): Promise<ManagedAgentVersions> => {
    const entries = await inventory();
    const launcher = path.join(managedMiseBinDir(), target.binary + (process.platform === 'win32' ? '.cmd' : ''));
    const current = currentManagedEntry(entries, await readFile(launcher, 'utf8'), managedMiseBinDir());
    const installed = entries.filter(entry => entry.installed);
    // An unreadable process table throws here: no version is called unused on a guess.
    const inUse = await versionsInUse(installed.filter(entry => entry.version !== current.version), await listLiveProcesses(process.platform, { environment: true }));
    return { currentVersion: current.version, versions: [...new Set(installed.map(entry => entry.version))], inUse };
  };
  return { work, tool, run, snapshot };
}

export async function readManagedAgentVersions(target: MiseTarget): Promise<ManagedAgentVersions> {
  return (await context(target)).snapshot();
}

/**
 * Remove every installed version except the current one and those a live process still runs from, under the same
 * per-tool and publication locks as installation. Deferred versions are retried at the next launch or upgrade.
 */
export async function cleanupManagedAgentVersions(target: MiseTarget): Promise<ManagedAgentVersionCleanup> {
  const ctx = await context(target);
  let compromised: Error | undefined;
  const release = await lockLocalFile(ctx.work, 'immediate', error => { compromised = error; });
  const owned = () => { if (compromised) throw compromised; };
  try {
    // @@@per-version-publication — the publication lock is shared by every agent's install: hold it for one removal
    // at a time, and decide each removal inside it, so another agent's install waits for one uninstall, not all.
    const step = <T>(work: () => Promise<T>) => withManagedLauncherPublication(async assertOwned => {
      owned(); assertOwned();
      const value = await work();
      owned(); assertOwned();
      return value;
    });
    const attempted = new Set<string>();
    const failed: ManagedAgentVersionCleanup['failed'] = [];
    for (;;) {
      const done = await step(async () => {
        const reading = await ctx.snapshot();
        const version = reading.versions.find(item => item !== reading.currentVersion && !reading.inUse.includes(item) && !attempted.has(item));
        if (version === undefined) return true;
        attempted.add(version);
        try { await ctx.run(['uninstall', ctx.tool + '@' + version]); }
        catch (error) { failed.push({ version, error: error instanceof Error ? error.message : String(error) }); }
        return false;
      });
      if (done) break;
    }
    const snapshot = await step(() => ctx.snapshot());
    for (const version of attempted) if (snapshot.versions.includes(version) && !failed.some(item => item.version === version)) {
      failed.push({ version, error: 'The version is still installed after cleanup' });
    }
    return { snapshot, removed: [...attempted].filter(version => !snapshot.versions.includes(version)), failed };
  } finally { await release(); }
}

async function exists(file: string): Promise<boolean> {
  try { await access(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

/**
 * The automatic cleanup after a successful installation or update and once at launch. Never throws: a failure is
 * logged and the next launch or upgrade tries again.
 */
export async function cleanupOldManagedAgentVersions(target: MiseTarget, trigger: 'install' | 'launch'): Promise<void> {
  try {
    // Nothing managed for this agent (never installed here, or uninstalled): nothing to clean.
    if (!await exists(path.join(managedAgentPrefix(), 'mise', 'operations', target.binary))
      || !await exists(path.join(managedMiseBinDir(), target.binary + (process.platform === 'win32' ? '.cmd' : '')))) return;
    const { removed, failed, snapshot } = await cleanupManagedAgentVersions(target);
    if (removed.length || snapshot.inUse.length) {
      log.info('[managed-versions] old versions cleaned up', { binary: target.binary, trigger, current: snapshot.currentVersion, removed, inUse: snapshot.inUse });
    }
    if (failed.length) log.warn('[managed-versions] old version cleanup failed; retried at the next launch or upgrade', { binary: target.binary, trigger, failed });
  } catch (error) {
    log.warn('[managed-versions] old version cleanup failed; retried at the next launch or upgrade', { binary: target.binary, trigger, error: String(error) });
  }
}
