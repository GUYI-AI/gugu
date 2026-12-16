import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import { readDeviceRuntimeOwner } from '@gugu/core';
import { returnRootSessions, upgradeSharedSessions } from './upgrade-shared-sessions';
import { accountProcessModeOn } from '../../../../shared/account-process-mode';
import { deviceKind } from '../../../../shared/device-kind';

// @@@session-data-dir - An account's session data (database, its search index, journals, timeline archive) lives in
// `<session root>/accounts/<account id>/`, one directory per account whichever process opens it; everything else under
// userData belongs to the machine. The session root is the desktop's userData for the desktop window and for the
// desktop's account processes alike (an account process's userData is `<desktop userData>/accounts/<id>`, so its root
// is two levels up), and a deployed server's own data directory for each of its account processes.
// - The window serves the account that signed in last (device-runtime-owner.json); signing in as another one relaunches
//   into that account's directory (device-runtime-start.ts). Whatever the desktop kept shared goes through the per-account
//   upgrade (@@@session-upgrade) before an account's directory is first made: by the window here, and by the window
//   before it starts an account's process (`upgradeDesktopSessions`).
// - A window whose accounts run in their own processes (shared/account-process-mode.ts) opens no account's session data;
//   a window without them refuses a directory whose account process still holds it. One database is never open in two
//   processes, and no process picks between two candidate directories.
// - A deployed server's account process merges back what one build kept at its data directory's root (@@@root-sessions).

let opened: { accountId: string | null; dir: string } | undefined;
let lockHolder: ((dir: string) => number | null) | undefined;

/** How the window finds the process holding an account's directory (the account lock, server-account-lock.ts). */
export function setAccountDirectoryHolder(holder: (dir: string) => number | null): void {
  lockHolder = holder;
}

/** Before an account's directory is first made on the desktop: split whatever the desktop kept shared, or resume it. */
export function upgradeDesktopSessions(userData: string, accountId: string): void {
  upgradeSharedSessions(userData, accountId, sessionDataDirFor);
}

export function sessionDataDirFor(userData: string, accountId: string | null): string {
  if (accountId !== null && (accountId === 'signed-out' || !/^[A-Za-z0-9-]{1,64}$/.test(accountId))) throw new Error(`not an account id: ${accountId}`);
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
  const served = process.env.GUGU_SERVER_ACCOUNT;
  if (served) {
    const desktop = deviceKind() === 'desktop';
    const dir = sessionDataDirFor(desktop ? dirname(dirname(userData)) : userData, served);
    if (desktop && dir !== userData) throw new Error(`A desktop account process runs in its account's directory, not ${userData}`);
    if (!desktop) returnRootSessions(userData, served, sessionDataDirFor);
    mkdirSync(dir, { recursive: true });
    opened = { accountId: served, dir };
    return opened;
  }
  if (accountProcessModeOn()) throw new Error('This window runs its accounts in their own processes and opens no session data of its own');
  const accountId = readDeviceRuntimeOwner();
  const dir = sessionDataDirFor(userData, accountId);
  if (accountId) {
    upgradeDesktopSessions(userData, accountId);
    if (!lockHolder) throw new Error('The window opened session data before it could tell who holds an account\'s directory');
    const holder = lockHolder(dir);
    if (holder !== null) throw new Error(`This account's sessions are open in its own process (pid ${holder}); quit it before opening them here`);
  }
  mkdirSync(dir, { recursive: true });
  opened = { accountId, dir };
  return opened;
}
