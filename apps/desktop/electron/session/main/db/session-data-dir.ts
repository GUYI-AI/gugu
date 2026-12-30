import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { agentOwnerUserId, agentsFile, readDeviceRuntimeOwner, type LocalAgentRecord } from '@gugu/core';
import { SESSIONPAGE_SESSION_CACHE_KEY } from '@main/core/sessionpage/sessionpage-session-agent';
import { log } from '@main/lib/logger';
import { normalizeSessionRosterCache } from '../migrations/session-naming';
import { CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME } from './default-path';
import { copyAccountDatabase, mergeAccountSessions, messageAccounts } from './copy-account-database';
import { app } from 'electron';
import { accountProcessModeOn } from '../../../../shared/account-process-mode';
import { deviceKind } from '../../../../shared/device-kind';
import { isAccountSessionDir, refuseAccountDirAsUserData, SESSION_ARCHIVE_DIR, SESSION_JOURNAL_DIR, sessionDataDirFor } from '../../../../shared/session-layout';
import { dataPath } from '@gugu/core/local/state/localData';
import { atomicWriteText } from '@gugu/core/local/state/paths';

// @@@session-data-dir - Opens this process's session directory, where shared/session-layout.ts says it is, and runs
// every move into it; nothing else opens one or moves one. Everything else under userData belongs to the machine.
// - The window serves the account that signed in last (device-runtime-owner.json); signing in as another one relaunches
//   into that account's directory (device-runtime-start.ts). Whatever the desktop kept shared goes through the per-account
//   upgrade (@@@session-upgrade) before an account's directory is first made: by the window here, and by the window
//   before it starts an account's process (`makeAccountDirectory`).
// - The window makes an account's directory (`makeAccountDirectory`, under its root's lock) before anything serves it.
//   The desktop's account process opens the directory the window made and handed it (its userData) as is; no process
//   serving an account makes its own directory (electron-shim.ts, server-entry.ts `runDesktopAccount`). Nothing relies
//   on being its only maker: other processes may make folders in it (a home, a host's userData).
// - A window whose accounts run in their own processes (shared/account-process-mode.ts) opens no account's session data.
// - Every process opens its directory under the directory's account lock, held for as long as the process runs: a
//   window, a web host, an account process (which finds the lock it took at its start). One database is never open in
//   two processes, and no process picks between two candidate directories.
// - Session data moves only under the locks of both its ends: the root it leaves (userData) and the account directory
//   it goes to. The upgrade makes and takes each account's directory before it moves anything, and moves files into
//   the directory it holds; whatever another process made there meanwhile (a log folder, a home) is left beside them.
//   A directory that already holds session data stops the upgrade before anything moves.
// - No root is an account's directory (session-layout.ts refuseAccountDirAsUserData): taking one as a root would move
//   that account's own sessions into a directory nested in it.
// - A deployed server's account process merges back what one build kept at its data directory's root (@@@root-sessions).

let opened: { accountId: string | null; dir: string } | undefined;
let takeAccountDirectory: ((dir: string) => boolean) | undefined;
let releaseAccountDirectory: ((dir: string) => void) | undefined;

/** How this process takes a directory's account lock for as long as it runs, or finds it held here already
 * (`holdDirectory`, server-account-instance-lock.ts), so only one process ever opens it; and how it lets go of one it
 * took only to move sessions into (`releaseDirectory`), so the process that opens it can take it. */
export function setAccountDirectoryLock(take: (dir: string) => boolean, release: (dir: string) => void): void {
  takeAccountDirectory = take;
  releaseAccountDirectory = release;
}

type ReportOlderSessions = (root: string, acknowledge: () => Promise<void>) => void;

/** Where the window makes an account's session directory: under its root's lock, after whatever the root kept shared
 * was split per account (or that split resumed). Returns the directory. */
export function makeAccountDirectory(root: string, accountId: string | null, reportOlderSessions?: ReportOlderSessions): string {
  holdRoot(root);
  if (accountId) upgradeSharedSessions(root, accountId, reportOlderSessions);
  mkdirSync(sessionDataDirFor(root, accountId), { recursive: true, mode: 0o700 });
  return accountDirectory(root, accountId);
}

/** The account whose session data this process opened; null when no account has signed in on this machine yet. */
export function sessionDataAccountId(): string | null {
  return open().accountId;
}

/** Whether the session data this process opened is another account's than `accountId`; false while it has opened none. */
export function sessionDataOfAnotherAccount(accountId: string): boolean {
  return opened !== undefined && opened.accountId !== accountId;
}

export function sessionDataDir(): string {
  return open().dir;
}

function open(): { accountId: string | null; dir: string } {
  if (opened) return opened;
  const { accountId, dir } = locate(app.getPath('userData'));
  hold(dir);
  opened = { accountId, dir };
  return opened;
}

// Every directory a process opens, moves out of or merges into (a window, a web host, an account process) is under its
// lock, taken or found held in this process (@@@process-locks); nothing inherited from outside the process counts.
function hold(dir: string): void {
  if (!takeAccountDirectory) throw new Error('Session data was opened before this process could take the directory\'s lock');
  if (!takeAccountDirectory(dir)) throw new Error('These sessions are open in another process (an account process or another window); they open in one process at a time');
}

/** A root of session data, held. No root is an account's own directory: taking one as a root would split that
 * account's sessions into a directory nested in it (session-layout.ts refuseAccountDirAsUserData). Every path that takes
 * a root comes here: the window opening its sessions, the window making an account's directory for its process, a server. */
function holdRoot(root: string): void {
  refuseAccountDirAsUserData(root);
  hold(root);
}

/** An account's directory under root as it is on disk: a directory of its own, not a link, where the layout puts it.
 * Sessions are never moved through a link into another account's directory. */
function accountDirectory(root: string, accountId: string | null): string {
  const dir = sessionDataDirFor(root, accountId);
  if (!lstatSync(dir).isDirectory()) throw new Error(`An account's session directory is a directory of its own, not a link: ${dir}`);
  if (realpathSync(dir) !== join(realpathSync(root), 'accounts', basename(dir))) throw new Error(`An account's session directory lies under its root, not elsewhere: ${dir}`);
  return dir;
}

function locate(userData: string): { accountId: string | null; dir: string } {
  const served = process.env.GUGU_SERVER_ACCOUNT;
  if (served) {
    if (deviceKind() === 'desktop') {
      if (!isAccountSessionDir(userData, served)) throw new Error(`A desktop account process runs in its account's directory, not ${userData}`);
      if (!existsSync(userData)) throw new Error(`The account's directory ${userData} was not made by the window; a process serving it never makes it`);
      // An upgrade left unfinished still moves files into it: the window resumes it before it starts this account.
      if (existsSync(join(dirname(dirname(userData)), '.session-upgrade'))) throw new Error(`The sessions of ${userData} are still being split; the window finishes that first`);
      return { accountId: served, dir: userData };
    }
    return { accountId: served, dir: returnRootSessions(userData, served) };
  }
  if (accountProcessModeOn()) throw new Error('This window runs its accounts in their own processes and opens no session data of its own');
  const accountId = readDeviceRuntimeOwner();
  return { accountId, dir: makeAccountDirectory(userData, accountId) };
}

const databases = [CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME];
const data = databases.flatMap(name => ['', '.session-search.sqlite'].flatMap(ext =>
  ['', '-wal', '-shm'].map(suffix => name + ext + suffix),
)).concat(SESSION_JOURNAL_DIR, SESSION_ARCHIVE_DIR);
// A journal's copies of turns (`running`, `held`: session-journal.ts) are named by their session like the journals.
const journalFolders = [SESSION_JOURNAL_DIR, `${SESSION_JOURNAL_DIR}/running`, `${SESSION_JOURNAL_DIR}/held`, SESSION_ARCHIVE_DIR];
const copyFolders = new Set(['running', 'held']);

/** `found`: the accounts the shared data names, whoever is signed in now (window-data-carry.ts). */
type Plan = { accounts: string[]; found: string[]; single: boolean; unassigned: number; files: string[] };

function roster() {
  const path = agentsFile();
  if (!existsSync(path)) return [];
  const { agents } = JSON.parse(readFileSync(path, 'utf8')) as { agents: LocalAgentRecord[] };
  if (!Array.isArray(agents)) throw new Error('Invalid agent roster during session upgrade');
  return agents;
}

function ownership(root: string, current: string, db: Database.Database | undefined) {
  const found = new Set(db ? messageAccounts(db) : []);
  const active = new Map<string, string | null>(), parked = new Map<string, string | null>();
  function record(map: typeof active, id: unknown, owner: string) {
    if (typeof id === 'string' && id) map.set(id, map.has(id) && map.get(id) !== owner ? null : owner);
  }
  for (const agent of roster()) {
    // This private parse must see the same keys as the later on-disk naming migration.
    if (agent.cache) normalizeSessionRosterCache(agent.cache);
    const owner = agentOwnerUserId(agent);
    if (!owner) continue;
    found.add(owner);
    record(active, agent.cache?.[SESSIONPAGE_SESSION_CACHE_KEY], owner);
    record(parked, agent.cache?.sessionpage_parked_session_id, owner);
  }
  const accounts = new Set([current, ...found]);
  // A second user can have logs even after removing their last agent and clearing the message cache.
  const logs = dataPath(root, 'logs', 'users');
  const single = accounts.size === 1 && (!existsSync(logs) ||
    readdirSync(logs, { withFileTypes: true }).every(entry => !entry.isDirectory() || entry.name === current));
  // The active binding supersedes a parked one. Conflicting bindings of equal rank stay in the backup.
  return { accounts: [...accounts], found: [...found], single, ownerOf: (id: string) => active.has(id) ? active.get(id) : parked.get(id) };
}

const holdsSessions = (dir: string) => data.some(name => existsSync(join(dir, name)));

/** An account's directory the upgrade moves into: made here unless something else made it already, then held by this
 * process. One that holds session data of its own is never moved into. */
function takeTarget(root: string, account: string): void {
  const target = sessionDataDirFor(root, account);
  try { mkdirSync(target, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  holdTarget(accountDirectory(root, account));
  if (holdsSessions(target)) throw new Error(`Session upgrade target already contains data: ${target}`);
}

function prepare(root: string, staging: string, current: string): Omit<Plan, 'files'> {
  const names = databases.filter(name => existsSync(join(root, name)));
  if (names.length > 1) throw new Error('Both legacy session databases exist. Keep both until the conflict is resolved.');
  const source = names.length ? new Database(join(root, names[0]), { readonly: true }) : undefined;
  try {
    const { accounts, found, single, ownerOf } = ownership(root, current, source), last = readDeviceRuntimeOwner();
    const targets = accounts.map(account => sessionDataDirFor(root, account));
    // Every target is judged before any is made, then each is made and held before anything is copied or moved.
    for (const target of targets) if (holdsSessions(target)) throw new Error(`Session upgrade target already contains data: ${target}`);
    mkdirSync(dirname(targets[0]), { recursive: true, mode: 0o700 });
    for (const account of accounts) takeTarget(root, account);
    for (const account of accounts) mkdirSync(sessionDataDirFor(staging, account), { recursive: true });
    const plan = { accounts, found, single, unassigned: 0 };
    // A single recorded account keeps the whole store, including sessions that predate roster bindings.
    if (single) return plan;
    // Connections and keys name no account: with nobody known to have run last (a data folder copied without the home), they stay in the backup.
    if (last === null) log.warn('Session upgrade left the connections and keys in the backup: which account ran last is not known');
    if (source) {
      const ids = source.prepare('SELECT id FROM sessions').pluck().all() as string[];
      plan.unassigned = ids.filter(id => !ownerOf(id)).length;
      const indexPath = join(root, names[0] + '.session-search.sqlite');
      const index = existsSync(indexPath) ? new Database(indexPath, { readonly: true }) : undefined;
      try {
        for (const account of accounts) {
          const target = join(sessionDataDirFor(staging, account), CURRENT_DB_FILENAME);
          const keep = ids.filter(id => ownerOf(id) === account);
          copyAccountDatabase(source, target, keep, account, account === last);
          if (index) copyAccountDatabase(index, target + '.session-search.sqlite', keep);
        }
      } finally { index?.close(); }
    }
    for (const folder of journalFolders) {
      const path = join(root, folder);
      if (!existsSync(path)) continue;
      for (const file of readdirSync(path)) {
        if (folder === SESSION_JOURNAL_DIR && copyFolders.has(file)) continue;
        const owner = ownerOf(file.split('.')[0]);
        if (!owner) continue;
        const dest = join(sessionDataDirFor(staging, owner), folder);
        mkdirSync(dest, { recursive: true });
        cpSync(join(path, file), join(dest, file), { recursive: true });
      }
    }
    return plan;
  } finally { source?.close(); }
}

function moveOnce(from: string, to: string) {
  if (existsSync(from)) {
    if (existsSync(to)) throw new Error(`Session upgrade would overwrite ${to}`);
    renameSync(from, to);
  } else if (!existsSync(to)) throw new Error(`Missing session upgrade source: ${from}`);
}

// @@@session-upgrade - Each account's directory is made and held first; its files are filtered into the plan, and only
// then moved one by one into the directory this process holds. Until the plan is written the originals are intact;
// afterwards the on-disk plan owns every move, even if the next boot is for a different account. Whether a split is
// under way is the plan alone, never whether a directory exists. The targets are held only while the split moves into
// them: the process that opens one (this window, or an account's own process) takes it then.
function upgradeSharedSessions(root: string, current: string, reportOlderSessions?: ReportOlderSessions) {
  holdRoot(root);
  try { split(root, current, reportOlderSessions); } finally { for (const target of upgradeTargets.splice(0)) releaseAccountDirectory!(target); }
}

const upgradeTargets: string[] = [];
function holdTarget(target: string): void {
  hold(target);
  upgradeTargets.push(target);
}

// @@@desktop-rollback - An older desktop recreates the shared database even on a signed-out boot.
// A published plan proves the split finished, not who uses this computer now. It predates accounts
// added since then, and older plans did not record which owners the shared data named (found).
function completedSplit(backup: string): boolean {
  const file = join(backup, 'summary.json');
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.nlink !== 1) return false;
  const plan = z.object({
    accounts: z.array(z.string().min(1)).nonempty(), files: z.array(z.string()).nonempty(),
  }).parse(JSON.parse(readFileSync(file, 'utf8')));
  return plan.files.every(name => data.includes(name));
}

function checkedDatabaseFile(dir: string): string | undefined {
  for (const name of data) {
    const info = lstatSync(join(dir, name), { throwIfNoEntry: false });
    if (info && !(journalFolders.includes(name) ? info.isDirectory() : info.isFile() && info.nlink === 1)) {
      throw new Error('Unexpected session data file during desktop upgrade');
    }
  }
  const files = databases.filter(name => existsSync(join(dir, name)));
  if (files.length > 1) throw new Error('Both session databases exist after desktop upgrade');
  return files.length ? join(dir, files[0]) : undefined;
}

// Track the older database and WAL across launches. Reading SQLite can
// itself change the SHM file. Use metadata alone and remember the version the person dismissed.
function reportRollback(root: string, report: ReportOlderSessions) {
  const file = checkedDatabaseFile(root);
  if (!file) throw new Error('Missing shared session database after desktop upgrade');
  const stamp = JSON.stringify([file, file + '-wal'].map(path => {
    const info = lstatSync(path, { throwIfNoEntry: false });
    return info && [basename(path), info.ino, info.size, info.mtimeMs];
  }));
  const receipt = dataPath(root, 'older-session-notice.json');
  if (lstatSync(receipt, { throwIfNoEntry: false })?.isFile() && readFileSync(receipt, 'utf8') === stamp) return;
  report(root, () => atomicWriteText(receipt, stamp));
}

function reopenDesktopAccount(root: string, current: string, report?: ReportOlderSessions) {
  const backup = upgradeBackup(root);
  if (!report || !accountProcessModeOn() || deviceKind() !== 'desktop' ||
      !lstatSync(backup).isDirectory() || !completedSplit(backup)) {
    throw new Error('Shared session data reappeared after account upgrade');
  }
  checkExistingAccount(root, current);
  reportRollback(root, report);
}

// A first sign-in can come after the downgrade. makeAccountDirectory creates the directory as usual,
// and the account process starts its own empty database. Only an existing store has any ownership to verify.
function checkExistingAccount(root: string, current: string) {
  const dir = sessionDataDirFor(root, current);
  const parent = lstatSync(dirname(dir), { throwIfNoEntry: false });
  if (parent && !parent.isDirectory()) throw new Error('Expected an accounts directory, not a link');
  if (!lstatSync(dir, { throwIfNoEntry: false })) return;
  const target = accountDirectory(root, current);
  holdTarget(target);
  const file = checkedDatabaseFile(target);
  if (!file) return;
  const account = new Database(file, { readonly: true, fileMustExist: true });
  try {
    account.prepare('SELECT id FROM sessions LIMIT 0').all();
    if (messageAccounts(account).some(owner => owner !== current)) throw new Error('Session database names a different account');
  } finally { account.close(); }
}

const upgradeBackup = (root: string) => join(root, 'legacy-session-data');

/** Even a read-only SQLite connection can write to the WAL index. Once the split is published,
 * nothing in the window may open a shared database created by a downgrade, even for preferences. */
export function sharedDatabaseBeforeSplit(root: string): string | undefined {
  if (lstatSync(upgradeBackup(root), { throwIfNoEntry: false })) return undefined;
  return databases.map(name => join(root, name)).find(existsSync);
}

function split(root: string, current: string, reportOlderSessions?: ReportOlderSessions) {
  const pending = join(root, '.session-upgrade');
  const backup = upgradeBackup(root);
  const planDir = lstatSync(pending, { throwIfNoEntry: false });
  const archived = lstatSync(backup, { throwIfNoEntry: false });
  if (planDir && (!planDir.isDirectory() || archived)) throw new Error('Conflicting session upgrade plan');
  if (!planDir) {
    if (!holdsSessions(root)) return;
    if (archived) return reopenDesktopAccount(root, current, reportOlderSessions);
    const staging = mkdtempSync(join(root, '.preparing-sessions-'));
    try {
      const plan = prepare(root, staging, current);
      // Opening a WAL database to read it can create or retire its sidecars.
      const files = data.filter(name => existsSync(join(root, name)));
      writeFileSync(join(staging, 'summary.json'), JSON.stringify({ ...plan, files }));
      renameSync(staging, pending);
    } finally { if (existsSync(staging)) rmSync(staging, { recursive: true }); }
  }
  const plan = JSON.parse(readFileSync(join(pending, 'summary.json'), 'utf8')) as Plan;
  const { single } = plan;
  // Made and held before the plan was written, and held again by whichever process resumes it.
  for (const account of plan.accounts) {
    mkdirSync(sessionDataDirFor(root, account), { recursive: true, mode: 0o700 });
    holdTarget(accountDirectory(root, account));
  }
  // What the plan prepared for each account goes into it (a plan written by an earlier build may also hold a single
  // account's shared files there). Then each shared file goes where the plan says: a single account takes the files
  // themselves, otherwise they go to the backup. Every move is judged file by file: moved if its source is there,
  // passed if only its destination is.
  for (const account of plan.accounts) {
    const prepared = sessionDataDirFor(pending, account);
    if (!existsSync(prepared)) continue;
    for (const name of readdirSync(prepared)) moveOnce(join(prepared, name), join(sessionDataDirFor(root, account), name));
  }
  const destination = single ? sessionDataDirFor(root, plan.accounts[0]) : pending;
  for (const name of plan.files) {
    if (!data.includes(name)) throw new Error('Invalid session upgrade plan');
    moveOnce(join(root, name), join(destination, name));
  }
  renameSync(pending, backup);
  log.info('Session upgrade completed', { accounts: plan.accounts.length, unassigned: plan.unassigned, backup });
}

// @@@root-sessions - One build (#5730) opened a served account's sessions at its userData root, beside the account
// directory that holds them. Its sessions are merged into the account's database and its journals move along; then the
// root's files go to a backup that nothing reads, so the next boot finds nothing to merge. Each step can rerun after an
// interruption: the merge adds only sessions the account lacks, and the database file moves last.
function returnRootSessions(root: string, account: string): string {
  holdRoot(root);
  const target = sessionDataDirFor(root, account);
  // A split under way (its plan is there) resumes; an account directory without sessions of its own (none yet, or only
  // what an interrupted split made) still has the split to come. Only an account that has its sessions takes the
  // root's as what one build left there. Never judged by whether the directory exists.
  if (existsSync(join(root, '.session-upgrade')) || !holdsSessions(target)) return makeAccountDirectory(root, account);
  hold(accountDirectory(root, account));
  const present = data.filter(name => existsSync(join(root, name)));
  if (!present.length) return target;
  const names = databases.filter(name => existsSync(join(root, name)));
  if (names.length > 1) throw new Error('Both legacy session databases exist at the root. Keep both until the conflict is resolved.');
  let merged: string[] = [], sessions: string[] = [];
  if (names.length) {
    const source = new Database(join(root, names[0]));
    try {
      merged = mergeAccountSessions(source, join(target, CURRENT_DB_FILENAME), account);
      sessions = source.prepare('SELECT id FROM sessions').pluck().all() as string[];
      const [{ busy }] = source.pragma('wal_checkpoint(TRUNCATE)') as { busy: number }[];
      if (busy) throw new Error('The root session database is in use; its sessions were merged but not moved');
    } finally { source.close(); }
  }
  const own = new Set(sessions);
  let left = 0;
  for (const folder of journalFolders) {
    const path = join(root, folder);
    if (!existsSync(path)) continue;
    for (const file of readdirSync(path)) {
      if ((folder === SESSION_JOURNAL_DIR && copyFolders.has(file)) || !own.has(file.split('.')[0])) continue;
      const dest = join(target, folder, file);
      if (existsSync(dest)) { left++; continue; }
      mkdirSync(join(target, folder), { recursive: true });
      renameSync(join(path, file), dest);
    }
  }
  const backup = join(root, 'root-session-data');
  mkdirSync(backup, { recursive: true });
  // Sidecars and journals first: a root database still in place means the move is unfinished.
  for (const name of [...present].reverse()) moveOnce(join(root, name), join(backup, name));
  log.info('Root session data merged into the account', { merged: merged.length, journalsLeftInBackup: left, backup });
  return target;
}
