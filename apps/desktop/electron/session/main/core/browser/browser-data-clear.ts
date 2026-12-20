import { existsSync } from 'node:fs';
import type { BrowsingDataKind } from '@shared/browser';
import { announcePartitionReconnected, browserPool } from './browser-page-views';
import { clearOldElectronPartition } from './browser-partition-cleanup';
import { standaloneKernelService } from './standalone-kernel-service';
import { clearStandaloneChrome155Data } from './standalone-chrome155-data-removal';
import { isBrowserPartition } from './webview-security';

/** Clears a partition's old Electron data and its standalone Chrome profile data; the desktop's browser settings ask. */
export async function clearBrowserData(partition: string, kind: BrowsingDataKind) {
  if (!isBrowserPartition(partition)) return;
  await clearOldElectronPartition(partition, kind);
  const profiles = browserPool();
  if (!existsSync(profiles.directoryFor(partition)) && !profiles.livePartitions.includes(partition)) return;
  const installation = await standaloneKernelService().installation();
  if (!installation) throw new Error('Install Chrome to clear browsing data');
  try { await clearStandaloneChrome155Data(profiles, partition, kind, installation.version); }
  finally { announcePartitionReconnected(partition); }
}
