import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { BrowsingDataKind } from '@shared/browser';
import type { StandaloneHostCommand } from './standalone-browser-pool';
import { CHROME155_LAYOUT, readChrome155ProfileKeys } from './standalone-chrome155-profile-data';

const SITE_TYPES = 'file_systems,indexeddb,local_storage,service_workers,cache_storage';
type WithHost = (work: (command: StandaloneHostCommand) => Promise<void>) => Promise<void>;
type Pool = {
  directoryFor(partition: string): string;
  resetProfile(partition: string, clean: (withHost: WithHost) => Promise<void>): Promise<void>;
};

/** The pool confirms exit before reading metadata, then reopens its previous tabs after the operation. */
export async function clearStandaloneChrome155Data(
  pool: Pool, partition: string, kind: BrowsingDataKind, installedVersion: string,
): Promise<void> {
  if (installedVersion !== CHROME155_LAYOUT) throw new Error('The installed Chrome storage layout is not verified');
  const profile = pool.directoryFor(partition);
  await pool.resetProfile(partition, async withHost => {
    const inventory = await readStoppedProfile(profile, installedVersion);
    const keys = kind === 'siteData' || kind === 'all' ? inventory : [];
    await withHost(async command => {
      const clock = new AbortController();
      const timeout = setTimeout(() => clock.abort(new Error('The browser did not confirm the clear; data may have been partially cleared')), 15_000);
      timeout.unref();
      try { await sendClearCommands(command, keys, kind, clock.signal); }
      finally { clearTimeout(timeout); }
    });
  });
}

async function readStoppedProfile(profile: string, version: string): Promise<string[]> {
  const scratch = await mkdtemp(path.join(tmpdir(), 'gugu-chrome155-'));
  try { return await readChrome155ProfileKeys(profile, version, scratch); }
  finally { await rm(scratch, { recursive: true, force: true }); }
}


async function sendClearCommands(
  command: StandaloneHostCommand, keys: string[], kind: BrowsingDataKind, signal: AbortSignal,
): Promise<void> {
  async function send(method: string, params?: Record<string, unknown>) {
    signal.throwIfAborted();
    await command(method, params, signal);
    signal.throwIfAborted();
  }
  for (const storageKey of keys) await send('Storage.clearDataForStorageKey', { storageKey, storageTypes: SITE_TYPES });
  if (kind === 'all' || kind === 'cookies') await send('Network.clearBrowserCookies');
  if (kind === 'all' || kind === 'cache') await send('Network.clearBrowserCache');
}
