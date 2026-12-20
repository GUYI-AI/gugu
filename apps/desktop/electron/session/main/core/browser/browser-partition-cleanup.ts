import { existsSync, readdirSync, renameSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { app, session, type ClearDataOptions } from 'electron';
import { log } from '@main/lib/logger';
import { BROWSER_PARTITION_PREFIX, LEGACY_BROWSER_PARTITION_PREFIX, type BrowsingDataKind } from '@shared/browser';

const PERSIST_PREFIX = 'persist:';
const CURRENT_DIR_PREFIX = BROWSER_PARTITION_PREFIX.slice(PERSIST_PREFIX.length);
const LEGACY_DIR_PREFIX = LEGACY_BROWSER_PARTITION_PREFIX.slice(PERSIST_PREFIX.length);

export function defaultPartitionsDir(): string {
  return join(app.getPath('userData'), 'Partitions');
}

function isKeptPartition(name: string, dirPrefix: string): boolean {
  return name.startsWith(`${dirPrefix}-profile`) || name.startsWith(`${dirPrefix}-isolated-`);
}

/**
 * 内置浏览器的分区改过名(`persist:emdash-browser…` → `persist:gugu-browser…`)。一个分区的 cookie、登录态、
 * 本地存储都在 `userData/Partitions/<分区名去掉 persist:>` 这个目录里 —— 只改名字不搬目录,用户在内置浏览器
 * 里登过的站点就会全部掉线,而且界面上不会有任何提示。
 *
 * 所以要在打开任何浏览器会话**之前**(开机时、注册 RPC 之前)同步把目录挪过去:
 * - 只挪具名配置(`-profile…`)和按任务隔离(`-isolated-…`)的目录;旧标签页分区保留,只由用户明确清除浏览数据
 * - 新名字的目录已经存在就两边都不动 —— 两份都有数据时不替用户挑
 */
export function migrateLegacyBrowserPartitionDirs(partitionsDir: string = defaultPartitionsDir()): void {
  let names: string[];
  try {
    names = readdirSync(partitionsDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!isKeptPartition(name, LEGACY_DIR_PREFIX)) continue;
    const target = `${CURRENT_DIR_PREFIX}${name.slice(LEGACY_DIR_PREFIX.length)}`;
    if (existsSync(join(partitionsDir, target))) {
      log.warn('Browser partition: legacy and current directories both exist; leaving both', {
        legacy: name,
        current: target,
      });
      continue;
    }
    try {
      renameSync(join(partitionsDir, name), join(partitionsDir, target));
      log.info('Browser partition: moved legacy directory to its new name', { from: name, to: target });
    } catch (error) {
      log.warn('Browser partition: failed to move legacy directory', {
        from: name,
        to: target,
        error: String(error),
      });
    }
  }
}

/**
 * Existing browser partitions, including retired per-tab ones. Enumerating is
 * read-only: old partitions can contain unsaved site data. The explicit browsing
 * data controls may clear them; startup never removes them by their old name.
 */
export async function listPersistedBrowserPartitions(
  partitionsDir: string = defaultPartitionsDir()
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(partitionsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return entries.filter((entry) => entry.isDirectory() &&
    [CURRENT_DIR_PREFIX, LEGACY_DIR_PREFIX].some((prefix) =>
      entry.name.startsWith(`${prefix}-`)
    )
  ).map((entry) => `${PERSIST_PREFIX}${entry.name}`);
}

// Only an explicit clear can touch a retired Electron profile. No page opens in it.
const SITE_DATA_CLEAR_DATA_TYPES = [
  'backgroundFetch',
  'cacheStorage',
  'fileSystems',
  'indexedDB',
  'localStorage',
  'serviceWorkers',
  'webSQL',
] as unknown as NonNullable<ClearDataOptions['dataTypes']>;

/**
 * The old Electron partition behind a standalone profile is cleared with it: its logins are what the first open of the
 * profile migrates (electron-login-migration.ts), so a cleared profile must not get them back. No directory, nothing to clear.
 */
export async function clearOldElectronPartition(
  partition: string,
  kind: BrowsingDataKind,
  partitionsDir: string = defaultPartitionsDir()
): Promise<void> {
  if (!partition.startsWith(PERSIST_PREFIX) || !existsSync(join(partitionsDir, partition.slice(PERSIST_PREFIX.length)))) return;
  await clearPartitionBrowsingData(partition, kind);
}

export async function clearPartitionBrowsingData(
  partition: string,
  kind: BrowsingDataKind
): Promise<void> {
  const partitionSession = session.fromPartition(partition);
  switch (kind) {
    case 'all':
      // No options clears every data type, more thoroughly than clearStorageData.
      await partitionSession.clearData();
      return;
    case 'cookies':
      await partitionSession.clearData({ dataTypes: ['cookies'] });
      return;
    case 'siteData':
      await partitionSession.clearData({
        dataTypes: SITE_DATA_CLEAR_DATA_TYPES,
      });
      return;
    case 'cache':
      await partitionSession.clearData({ dataTypes: ['cache'] });
      return;
  }
}
