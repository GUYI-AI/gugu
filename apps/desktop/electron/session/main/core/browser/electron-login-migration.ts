import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isNamedBrowserProfilePartition } from '@shared/browser';
import { fromElectronCookie, toCdpCookie, type CdpCookieParam, type ElectronStoredCookie } from './browser-cookie-mapping';
import type { PrepareProfile } from './standalone-browser-pool';
import { writeProfileCookies } from './standalone-cookie-write';

/** Written into the standalone profile once its Electron logins are in it; the migration never runs for it again. */
export const ELECTRON_LOGINS_MIGRATED = 'Gugu Electron logins migrated';

type Deps = {
  /** Electron's `userData/Partitions`, where the built-in browser kept each partition. */
  partitionsDir: string;
  readCookies(partition: string): Promise<ElectronStoredCookie[]>;
  log: { info(message: string, data: object): void; warn(message: string, data: object): void };
};

/**
 * @@@electron-login-migration - the built-in Electron browser kept a named profile's logins in its partition; the
 * standalone Chrome profile for the same partition starts empty. The first time a tab opens that profile, its cookies are
 * copied in once, over Chrome's own connection (Electron encrypts its cookie store with its own key, so the files cannot
 * be copied). Running at first open instead of at startup starts Chrome only for profiles someone uses.
 * - Only named profiles: isolated and old per-tab partitions belonged to one task or tab and are not reopened.
 * - A cookie the Chrome profile already has stays as Chrome has it.
 * - The old partition directory is kept; only the person's explicit "clear browsing data" removes it.
 * - localStorage and IndexedDB are not carried over.
 * A failed migration is logged and leaves no marker, so it runs again the next time the profile opens; the tab still opens.
 */
export function electronLoginMigration(deps: Deps): PrepareProfile {
  return async ({ partition, directory, withHost }) => {
    if (!isNamedBrowserProfilePartition(partition)) return;
    const marker = path.join(directory, ELECTRON_LOGINS_MIGRATED);
    if (existsSync(marker)) return;
    if (!existsSync(path.join(deps.partitionsDir, partition.slice('persist:'.length)))) return;
    try {
      const read = await deps.readCookies(partition);
      const cookies = read.map(cookie => toCdpCookie(fromElectronCookie(cookie))).filter((cookie): cookie is CdpCookieParam => cookie !== null);
      const result = await writeProfileCookies(withHost, cookies, { keepExisting: true });
      const summary = { read: read.length, unmapped: read.length - cookies.length, ...result };
      await mkdir(directory, { recursive: true });
      await writeFile(marker, `${JSON.stringify({ migratedAt: new Date().toISOString(), ...summary })}\n`);
      deps.log.info('Electron logins migrated to the standalone profile', { partition, ...summary });
    } catch (error) {
      deps.log.warn('Electron login migration failed; it runs again when this profile next opens', { partition, error: String(error) });
    }
  };
}
