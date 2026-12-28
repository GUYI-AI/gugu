import { existsSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { log } from '@main/lib/logger';
import { accountBrowserPrefix, renamedBrowserPartitionDir } from '@shared/browser';
import { renamedAppPartitionDir } from '@shared/extensions/partition';
import { dataPath } from '@gugu/core/local/state/localData';

const PERSIST_PREFIX = 'persist:';
/** The computer's, under this naming and the ones before; of them, a session's or a chat's page. */
const COMPUTERS = /^persist:(?:b-[pic](?:-|$)|(?:gugu|emdash)-browser-(?!account-))/;
const PAGES = /^persist:(?:b-[ic]-|(?:gugu|emdash)-browser-isolated-)/;

function defaultPartitionsDir(): string {
  return dataPath(app.getPath('userData'), 'Partitions');
}

/** The folder an earlier naming's partition, the built-in browser's or an App's, has now; null: not one of those. */
export const renamedPartitionDir = (name: string): string | null => renamedBrowserPartitionDir(name) ?? renamedAppPartitionDir(name);

/**
 * A partition's cookies, sign-ins and storage are the folder userData/Partitions/<name>, so a new naming
 * (@@@short-partitions in browser.ts) takes the folders along, before any page opens. Renamed, never copied or deleted;
 * where both names have a folder both stay. A rename that fails throws: going on would open an empty partition in its
 * place, and the person would be signed out of every site for good.
 */
export function renamePartitionDirs(partitionsDir: string = defaultPartitionsDir()): void {
  let names: string[];
  try {
    names = readdirSync(partitionsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  // gugu- before emdash-: where both would take one name, the later build's folder does.
  for (const name of names.sort().reverse()) {
    const target = renamedPartitionDir(name);
    if (target === null) continue;
    if (existsSync(join(partitionsDir, target))) {
      log.warn('Partition: the old and the new folder both exist; leaving both', { old: name, current: target });
      continue;
    }
    try {
      renameSync(join(partitionsDir, name), join(partitionsDir, target));
    } catch (error) {
      throw new Error(`Could not rename the folder of saved sign-ins ${join(partitionsDir, name)} to ${target}: ${String(error)}`, { cause: error });
    }
    log.info('Partition: renamed folder', { from: name, to: target });
  }
}

function signedInBefore(): unknown {
  const file = dataPath(app.getPath('userData'), 'accounts-before.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { signedIn?: unknown }).signedIn : undefined;
}

/**
 * Existing browser partitions, including retired per-tab ones. Enumerating is
 * read-only: old partitions can contain unsaved site data. The explicit browsing
 * data controls may clear them; startup never removes them by their old name.
 * Of an account, its own. Those from before accounts had theirs went to the one signed in then (window-data-carry.ts): it
 * clears them too, but for a session's, which can be another account's that has not opened since.
 */
export async function listPersistedBrowserPartitions(
  accountId: string | null,
  partitionsDir: string = defaultPartitionsDir()
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(partitionsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const older = accountId === null || signedInBefore() === accountId;
  return entries.filter((entry) => entry.isDirectory()).map((entry) => `${PERSIST_PREFIX}${entry.name}`).filter((partition) => {
    if (accountId === null) return COMPUTERS.test(partition);
    if (partition.startsWith(accountBrowserPrefix(accountId))) return true;
    // Left where both namings had a folder.
    if (partition.startsWith(`persist:gugu-browser-account-${accountId}-`)) return true;
    return older && COMPUTERS.test(partition) && !PAGES.test(partition);
  });
}
