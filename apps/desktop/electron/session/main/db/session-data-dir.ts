import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { readDeviceRuntimeOwner } from '@gugu/core';
import { log } from '@main/lib/logger';
import { CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME } from './default-path';

// @@@session-data-dir - An account's session data (database, its search index, journals, timeline archive) lives in
// `<userData>/accounts/<account id>/`; everything else under userData belongs to the machine. This process serves the
// account that signed in last (device-runtime-owner.json); signing in as another one relaunches into that account's
// directory (device-runtime-start.ts). Callers ask `sessionDataDir()`, so a host serving a given account can be handed
// its directory instead of reading the last one.

/** What one account's session data is made of, by name. Before accounts were split it sat in userData itself. */
const SESSION_DATA = [CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME].flatMap((db) =>
  ['', '-wal', '-shm', '.session-search.sqlite', '.session-search.sqlite-wal', '.session-search.sqlite-shm'].map((suffix) => db + suffix),
).concat(['session-journal', 'session-timeline-archive']);

let opened: { accountId: string | null; dir: string } | undefined;

export function sessionDataDirFor(userData: string, accountId: string | null): string {
  if (accountId !== null && !/^[A-Za-z0-9-]{1,64}$/.test(accountId)) throw new Error(`not an account id: ${accountId}`);
  return join(userData, 'accounts', accountId ?? 'signed-out');
}

/** The account whose session data this process opened; null when no account has signed in on this machine yet. */
export function sessionDataAccountId(): string | null {
  return open().accountId;
}

export function sessionDataDir(): string {
  return open().dir;
}

function open(): { accountId: string | null; dir: string } {
  if (opened) return opened;
  const userData = app.getPath('userData');
  const accountId = readDeviceRuntimeOwner();
  const dir = sessionDataDirFor(userData, accountId);
  mkdirSync(dir, { recursive: true });
  if (accountId) moveSharedSessionData(userData, dir);
  opened = { accountId, dir };
  return opened;
}

/**
 * The session data from before accounts were split goes to the account that signed in last, renamed (same disk) and
 * only once: afterwards nothing is left to move. It runs before anything opens the database. A failure stops the
 * start: the data must not be split between two places.
 */
function moveSharedSessionData(userData: string, dir: string): void {
  const shared = SESSION_DATA.filter((name) => existsSync(join(userData, name)));
  if (shared.length === 0) return;
  const taken = shared.filter((name) => existsSync(join(dir, name)));
  if (taken.length > 0) throw new Error(`Shared session data cannot move into ${dir}: it already has ${taken.join(', ')}`);
  for (const name of shared) renameSync(join(userData, name), join(dir, name));
  log.info('session data: the shared data now belongs to the account that signed in last', { dir, moved: shared });
}
