import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { readDeviceRuntimeOwner } from '@gugu/core';
import { upgradeSharedSessions } from './upgrade-shared-sessions';
import { accountProcessModeOn } from '../../../../shared/account-process-mode';

// @@@session-data-dir - An account's session data (database, its search index, journals, timeline archive) lives in
// `<userData>/accounts/<account id>/`; everything else under userData belongs to the machine. This process serves the
// account that signed in last (device-runtime-owner.json); signing in as another one relaunches into that account's
// directory (device-runtime-start.ts). A process started for one account (a server's or the desktop's account process,
// GUGU_SERVER_ACCOUNT) keeps its session data at its own userData's root: that directory is the account's already (the
// desktop's account process runs in `<desktop userData>/accounts/<id>`, this same place), and it never serves another.
// A window whose accounts run in their own processes (shared/account-process-mode.ts) opens no account's session data at all:
// that directory is its account process's, and one database is never open in two processes.

let opened: { accountId: string | null; dir: string } | undefined;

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
    opened = { accountId: served, dir: userData };
    return opened;
  }
  if (accountProcessModeOn()) throw new Error('This window runs its accounts in their own processes and opens no session data of its own');
  const accountId = readDeviceRuntimeOwner();
  const dir = sessionDataDirFor(userData, accountId);
  if (accountId) upgradeSharedSessions(userData, accountId, sessionDataDirFor);
  mkdirSync(dir, { recursive: true });
  opened = { accountId, dir };
  return opened;
}
