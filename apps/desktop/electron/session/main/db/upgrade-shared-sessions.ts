import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { agentOwnerUserId, agentsFile, type LocalAgentRecord } from '@gugu/core';
import { SESSIONPAGE_SESSION_CACHE_KEY } from '@main/core/sessionpage/sessionpage-session-agent';
import { log } from '@main/lib/logger';
import { normalizeSessionRosterCache } from '../migrations/session-naming';
import { CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME } from './default-path';
import { copyAccountDatabase, mergeAccountSessions, messageAccounts } from './copy-account-database';

const databases = [CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME];
const data = databases.flatMap(name => ['', '.session-search.sqlite'].flatMap(ext =>
  ['', '-wal', '-shm'].map(suffix => name + ext + suffix),
)).concat('session-journal', 'session-timeline-archive');

type Directory = (root: string, account: string) => string;
type Plan = { accounts: string[]; single: boolean; unassigned: number; files: string[] };

function roster() {
  const path = agentsFile();
  if (!existsSync(path)) return [];
  const { agents } = JSON.parse(readFileSync(path, 'utf8')) as { agents: LocalAgentRecord[] };
  if (!Array.isArray(agents)) throw new Error('Invalid agent roster during session upgrade');
  return agents;
}

function ownership(root: string, current: string, db: Database.Database | undefined) {
  const accounts = new Set([current, ...(db ? messageAccounts(db) : [])]);
  const active = new Map<string, string | null>(), parked = new Map<string, string | null>();
  function record(map: typeof active, id: unknown, owner: string) {
    if (typeof id === 'string' && id) map.set(id, map.has(id) && map.get(id) !== owner ? null : owner);
  }
  for (const agent of roster()) {
    // This private parse must see the same keys as the later on-disk naming migration.
    if (agent.cache) normalizeSessionRosterCache(agent.cache);
    const owner = agentOwnerUserId(agent);
    if (!owner) continue;
    accounts.add(owner);
    record(active, agent.cache?.[SESSIONPAGE_SESSION_CACHE_KEY], owner);
    record(parked, agent.cache?.sessionpage_parked_session_id, owner);
  }
  // A second user can have logs even after removing their last agent and clearing the message cache.
  const logs = join(root, 'logs', 'users');
  const single = accounts.size === 1 && (!existsSync(logs) ||
    readdirSync(logs, { withFileTypes: true }).every(entry => !entry.isDirectory() || entry.name === current));
  // The active binding supersedes a parked one. Conflicting bindings of equal rank stay in the backup.
  return { accounts: [...accounts], single, ownerOf: (id: string) => active.has(id) ? active.get(id) : parked.get(id) };
}

function prepare(root: string, staging: string, current: string, directory: Directory): Omit<Plan, 'files'> {
  const names = databases.filter(name => existsSync(join(root, name)));
  if (names.length > 1) throw new Error('Both legacy session databases exist. Keep both until the conflict is resolved.');
  const source = names.length ? new Database(join(root, names[0]), { readonly: true }) : undefined;
  try {
    const { accounts, single, ownerOf } = ownership(root, current, source);
    for (const account of accounts) {
      const target = directory(root, account);
      if (existsSync(target)) throw new Error(`Session upgrade target already contains data: ${target}`);
      mkdirSync(directory(staging, account), { recursive: true });
    }
    const plan = { accounts, single, unassigned: 0 };
    // A single recorded account keeps the whole store, including sessions that predate roster bindings.
    if (single) return plan;
    if (source) {
      const ids = source.prepare('SELECT id FROM sessions').pluck().all() as string[];
      plan.unassigned = ids.filter(id => !ownerOf(id)).length;
      const indexPath = join(root, names[0] + '.session-search.sqlite');
      const index = existsSync(indexPath) ? new Database(indexPath, { readonly: true }) : undefined;
      try {
        for (const account of accounts) {
          const target = join(directory(staging, account), CURRENT_DB_FILENAME);
          const keep = ids.filter(id => ownerOf(id) === account);
          copyAccountDatabase(source, target, keep, account);
          if (index) copyAccountDatabase(index, target + '.session-search.sqlite', keep);
        }
      } finally { index?.close(); }
    }
    for (const folder of ['session-journal', 'session-journal/running', 'session-timeline-archive']) {
      const path = join(root, folder);
      if (!existsSync(path)) continue;
      for (const file of readdirSync(path)) {
        if (folder === 'session-journal' && file === 'running') continue;
        const owner = ownerOf(file.split('.')[0]);
        if (!owner) continue;
        const dest = join(directory(staging, owner), folder);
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

// @@@session-upgrade - Publish only fully filtered directories. Before the rename the originals are intact.
// Afterwards the on-disk plan owns every move, even if the next boot is for a different account.
export function upgradeSharedSessions(root: string, current: string, directory: Directory) {
  const pending = join(root, '.session-upgrade');
  const backup = join(root, 'legacy-session-data');
  if (!existsSync(pending)) {
    if (!data.some(name => existsSync(join(root, name)))) return;
    if (existsSync(backup)) throw new Error('Shared session data reappeared after account upgrade');
    const staging = mkdtempSync(join(root, '.preparing-sessions-'));
    try {
      const plan = prepare(root, staging, current, directory);
      // Opening a WAL database to read it can create or retire its sidecars.
      const files = data.filter(name => existsSync(join(root, name)));
      writeFileSync(join(staging, 'summary.json'), JSON.stringify({ ...plan, files }));
      renameSync(staging, pending);
    } finally { if (existsSync(staging)) rmSync(staging, { recursive: true }); }
  }
  const plan = JSON.parse(readFileSync(join(pending, 'summary.json'), 'utf8')) as Plan;
  const { single } = plan;
  const destination = single ? directory(pending, plan.accounts[0]) : pending;
  for (const name of plan.files) {
    if (!data.includes(name)) throw new Error('Invalid session upgrade plan');
    if (single && !existsSync(destination)) break; // Already published before an interruption.
    moveOnce(join(root, name), join(destination, name));
  }
  mkdirSync(join(root, 'accounts'), { recursive: true });
  for (const account of plan.accounts) moveOnce(directory(pending, account), directory(root, account));
  renameSync(pending, backup);
  log.info('Session upgrade completed', { accounts: plan.accounts.length, unassigned: plan.unassigned, backup });
}

// @@@root-sessions - One build (#5730) opened a served account's sessions at its userData root, beside the account
// directory that holds them. Its sessions are merged into the account's database and its journals move along; then the
// root's files go to a backup that nothing reads, so the next boot finds nothing to merge. Each step can rerun after an
// interruption: the merge adds only sessions the account lacks, and the database file moves last.
export function returnRootSessions(root: string, account: string, directory: Directory) {
  const target = directory(root, account);
  // An upgrade under way (its files already in the plan) or never made: the upgrade resumes or makes it.
  if (existsSync(join(root, '.session-upgrade')) || !existsSync(target)) return upgradeSharedSessions(root, account, directory);
  const present = data.filter(name => existsSync(join(root, name)));
  if (!present.length) return;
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
  for (const folder of ['session-journal', 'session-journal/running', 'session-timeline-archive']) {
    const path = join(root, folder);
    if (!existsSync(path)) continue;
    for (const file of readdirSync(path)) {
      if ((folder === 'session-journal' && file === 'running') || !own.has(file.split('.')[0])) continue;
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
}
