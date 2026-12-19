import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isNamedBrowserProfilePartition } from '@shared/browser';
import type { BrowserLoginMigrationOutcome } from '@shared/events/browserEvents';
import { fromElectronCookie, toCdpCookie, type CdpCookieParam, type ElectronStoredCookie } from './browser-cookie-mapping';
import type { PrepareProfile } from './standalone-browser-pool';
import { COOKIE_KEY_MIGRATION_LIMIT_MS } from './standalone-cookie-key';
import { writeProfileCookies } from './standalone-cookie-write';

/** Written into the standalone profile once its Electron logins are in it; the migration never runs for it again. */
export const ELECTRON_LOGINS_MIGRATED = 'Gugu Electron logins migrated';

type Deps = {
  /** Electron's `userData/Partitions`, where the built-in browser kept each partition. */
  partitionsDir: string;
  readCookies(partition: string): Promise<ElectronStoredCookie[]>;
  /** Tells the person, on the tab that opened the profile: the migration failed, or left some cookies out. */
  report(browserId: string, outcome: BrowserLoginMigrationOutcome): void;
  log: { info(message: string, data: object): void; warn(message: string, data: object): void };
};

/**
 * @@@electron-login-migration - the built-in Electron browser kept a named profile's logins in its partition; the
 * standalone Chrome profile for the same partition starts empty. The first time a tab opens that profile, its cookies are
 * copied in once, over that tab's Chrome connection (Electron encrypts its cookie store with its own key, so the files
 * cannot be copied). Running at first open instead of at startup starts Chrome only for profiles someone uses.
 * - Only named profiles: isolated and old per-tab partitions belonged to one task or tab and are not reopened.
 * - A cookie the Chrome profile already has stays as Chrome has it.
 * - Partitioned (CHIPS) cookies are skipped (see `toCdpCookie`) and counted.
 * - The old partition directory is kept; only the person's explicit "clear browsing data" removes it, and clearing it
 *   clears the old partition too, so a cleared login never comes back through here.
 * - localStorage and IndexedDB are not carried over.
 * Skipped cookies are recorded in the marker and reported on the tab. A failed migration is logged, reported, and leaves no
 * marker, so it runs again the next time the profile opens; the tab still opens.
 */
export function electronLoginMigration(deps: Deps): PrepareProfile {
  return async ({ partition, browserId, directory, withHost }) => {
    if (!isNamedBrowserProfilePartition(partition)) return;
    const marker = path.join(directory, ELECTRON_LOGINS_MIGRATED);
    if (existsSync(marker)) return;
    const oldDir = path.join(deps.partitionsDir, partition.slice('persist:'.length));
    if (!existsSync(oldDir)) return;
    try {
      const all = await deps.readCookies(partition);
      // Electron's cookie API does not say which cookies are partitioned: its store does.
      const partitioned = all.length ? partitionedCookieKeys(electronCookieStorePath(oldDir)) : new Set<string>();
      const read = all.map(cookie => partitioned.has(storeKey(cookie)) ? { ...cookie, partitioned: true } : cookie);
      const cookies = read.map(cookie => toCdpCookie(fromElectronCookie(cookie))).filter((cookie): cookie is CdpCookieParam => cookie !== null);
      const result = await writeProfileCookies(withHost, cookies, { keepExisting: true, keyLimitMs: COOKIE_KEY_MIGRATION_LIMIT_MS });
      const summary = { read: read.length, unmapped: read.length - cookies.length, ...result };
      await mkdir(directory, { recursive: true });
      await writeFile(marker, `${JSON.stringify({ migratedAt: new Date().toISOString(), ...summary })}\n`);
      deps.log.info('Electron logins migrated to the standalone profile', { partition, ...summary });
      const skipped = summary.unmapped + summary.skipped;
      if (skipped > 0) deps.report(browserId, { outcome: 'skipped', skipped, written: summary.written });
    } catch (error) {
      deps.log.warn('Electron login migration failed; it runs again when this profile next opens', { partition, error: String(error) });
      deps.report(browserId, { outcome: 'failed' });
    }
  };
}

/** The cookie store's row key: `host_key` keeps a leading dot for a domain cookie, none for a host-only one. */
function storeKey(cookie: Pick<ElectronStoredCookie, 'name' | 'domain' | 'hostOnly' | 'path'>): string {
  const domain = cookie.domain ?? '';
  const hostKey = cookie.hostOnly || domain.startsWith('.') ? domain : `.${domain}`;
  return `${hostKey}\n${cookie.name}\n${cookie.path ?? '/'}`;
}

/**
 * Where Electron 45 keeps a persistent partition's cookie store. Measured with Electron 45.3.4 on all three: Linux and
 * macOS `<partition>/Cookies` (no `Network/` level), Windows 11 x64 `<partition>/Network/Cookies`. Electron moves the
 * store into `Network/` only on Windows with the network service sandboxed (`ShouldTriggerNetworkDataMigration`,
 * network_context_service.cc).
 */
export function electronCookieStorePath(partitionDir: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? path.join(partitionDir, 'Network', 'Cookies') : path.join(partitionDir, 'Cookies');
}

/**
 * Keys of the rows with a `top_frame_site_key` in an Electron partition's cookie store (measured: Electron's
 * `cookies.get` returns a CHIPS cookie with the same fields as any other). A key with both a partitioned and an ordinary
 * row is skipped whole: the two cannot be told apart from Electron's side. Read from a copy, as the store may be open.
 * Called only when Electron read cookies: a store that is missing, or has no partition column, fails the migration
 * rather than letting partitioned cookies through unrecognized.
 */
export function partitionedCookieKeys(cookiesDb: string): Set<string> {
  const keys = new Set<string>();
  if (!existsSync(cookiesDb)) throw new Error('The built-in browser\'s cookie store is not where Electron keeps it');
  const copyDir = mkdtempSync(path.join(tmpdir(), 'gugu-cookies-'));
  try {
    const copy = path.join(copyDir, 'Cookies');
    copyFileSync(cookiesDb, copy);
    if (existsSync(`${cookiesDb}-journal`)) copyFileSync(`${cookiesDb}-journal`, `${copy}-journal`);
    const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const db: DatabaseSync = new Database(copy);
    try {
      const columns = new Set((db.prepare('PRAGMA table_info(cookies)').all() as Array<{ name: string }>).map(row => row.name));
      if (!columns.has('top_frame_site_key')) throw new Error('The built-in browser\'s cookie store has no partition column');
      const rows = db.prepare("SELECT host_key, name, path FROM cookies WHERE top_frame_site_key != ''").all() as Array<{ host_key: string; name: string; path: string }>;
      for (const row of rows) keys.add(`${row.host_key}\n${row.name}\n${row.path || '/'}`);
    } finally {
      db.close();
    }
  } finally {
    rmSync(copyDir, { recursive: true, force: true });
  }
  return keys;
}
