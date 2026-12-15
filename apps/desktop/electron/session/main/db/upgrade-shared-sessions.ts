import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { agentOwnerUserId, agentsFile, type LocalAgentRecord } from '@gugu/core';
import { SESSIONPAGE_SESSION_CACHE_KEY } from '@main/core/sessionpage/sessionpage-session-agent';
import { AGENT_HOMES_DIRNAME } from '@gugu/session-core/agents/plugins';
import { log } from '@main/lib/logger';
import { normalizeSessionRosterCache } from '../migrations/session-naming';
import { CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME } from './default-path';
import { copyAccountDatabase, messageAccounts } from './copy-account-database';

const databases = [CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME];
const data = databases.flatMap(name => ['', '.session-search.sqlite'].flatMap(ext =>
  ['', '-wal', '-shm'].map(suffix => name + ext + suffix),
)).concat('session-journal', 'session-timeline-archive');

type Directory = (root: string, account: string) => string;
type Desktop = { home: string; backup: string };
type Home = { account: string; name: 'home' | 'harness-connections' };
type Plan = { accounts: string[]; single: boolean; unassigned: number; files: string[]; homes?: Home[] };

function roster(home?: string) {
  const path = agentsFile(home ? { GUGU_HOME: home } : undefined);
  if (!existsSync(path)) return [];
  const { agents } = JSON.parse(readFileSync(path, 'utf8')) as { agents: LocalAgentRecord[] };
  if (!Array.isArray(agents)) throw new Error('Invalid agent roster during session upgrade');
  return agents;
}

function ownership(root: string, current: string, db: Database.Database | undefined, agents: LocalAgentRecord[]) {
  const accounts = new Set([current, ...(db ? messageAccounts(db) : [])]);
  const active = new Map<string, string | null>(), parked = new Map<string, string | null>();
  function record(map: typeof active, id: unknown, owner: string) {
    if (typeof id === 'string' && id) map.set(id, map.has(id) && map.get(id) !== owner ? null : owner);
  }
  for (const agent of agents) {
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

// Native logins and installed binaries stay on the machine. Copy across volumes without following links
// or carrying over a dead process's sockets. The originals remain untouched, including unattributed rows.
function copyManaged(from: string, to: string) {
  if (!lstatSync(from).isDirectory()) throw new Error(`Invalid managed directory: ${from}`);
  cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter: path => !lstatSync(path).isSocket() });
}

function prepare(root: string, staging: string, current: string, directory: Directory, desktop?: Desktop): Omit<Plan, 'files'> {
  const names = databases.filter(name => existsSync(join(root, name)));
  if (names.length > 1) throw new Error('Both legacy session databases exist. Keep both until the conflict is resolved.');
  const source = names.length ? new Database(join(root, names[0]), { readonly: true }) : undefined;
  try {
    const agents = roster(desktop?.home);
    const { accounts, single, ownerOf } = ownership(root, current, source, agents);
    const splitting = data.some(name => existsSync(join(root, name)));
    const homes: Home[] = [];
    for (const account of accounts) {
      const target = directory(root, account);
      if (splitting && existsSync(target)) throw new Error(`Session upgrade target already contains data: ${target}`);
      const stage = directory(staging, account);
      mkdirSync(stage, { recursive: true, mode: 0o700 });
      if (!desktop) continue;

      // A prior session-only split can have populated the account directory. Publish only the new children there.
      const reserve = (name: Home['name']) => {
        if (existsSync(join(target, name))) throw new Error(`Account upgrade would overwrite ${join(target, name)}`);
        homes.push({ account, name });
        return join(stage, name);
      };
      const rows = agents.filter(agent => single || agentOwnerUserId(agent) === account);
      const managed = join(desktop.home, AGENT_HOMES_DIRNAME);
      const carry = account === current && existsSync(managed);
      if (rows.length || carry) {
        const home = reserve('home');
        mkdirSync(home, { mode: 0o700 });
        if (rows.length) writeFileSync(join(home, 'agents.json'), JSON.stringify({ agents: rows }), { mode: 0o600 });
        if (carry) copyManaged(managed, join(home, AGENT_HOMES_DIRNAME));
      }
      const connections = join(root, 'harness-connections');
      if (account === current && existsSync(connections)) copyManaged(connections, reserve('harness-connections'));
    }
    const plan = { accounts, single, unassigned: 0, homes: desktop ? homes : undefined };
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
          copyAccountDatabase(source, target, keep, account, !!desktop && account === current);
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
export function upgradeSharedSessions(root: string, current: string, directory: Directory, desktop?: Desktop): void {
  const pending = join(root, '.session-upgrade');
  const backup = desktop?.backup ?? join(root, 'legacy-session-data');
  if (!existsSync(pending)) {
    if (!desktop && !data.some(name => existsSync(join(root, name)))) return;
    if (existsSync(backup)) throw new Error('Shared session data reappeared after account upgrade');
    const staging = mkdtempSync(join(root, '.preparing-sessions-'));
    try {
      const plan = prepare(root, staging, current, directory, desktop);
      // Opening a WAL database to read it can create or retire its sidecars.
      const files = data.filter(name => existsSync(join(root, name)));
      writeFileSync(join(staging, 'summary.json'), JSON.stringify({ ...plan, files }));
      renameSync(staging, pending);
    } finally { if (existsSync(staging)) rmSync(staging, { recursive: true }); }
  }
  const plan = JSON.parse(readFileSync(join(pending, 'summary.json'), 'utf8')) as Plan;
  if (plan.homes && !desktop) throw new Error('Finish the pending upgrade in the desktop account process');
  const { single } = plan;
  const destination = single ? directory(pending, plan.accounts[0]) : pending;
  for (const name of plan.files) {
    if (!data.includes(name)) throw new Error('Invalid session upgrade plan');
    if (single && !existsSync(destination)) break; // Already published before an interruption.
    moveOnce(join(root, name), join(destination, name));
  }
  mkdirSync(join(root, 'accounts'), { recursive: true });
  if (plan.files.length) {
    for (const account of plan.accounts) moveOnce(directory(pending, account), directory(root, account));
  } else {
    for (const { account, name } of plan.homes ?? []) {
      if (name !== 'home' && name !== 'harness-connections') throw new Error('Invalid home upgrade plan');
      const to = directory(root, account);
      mkdirSync(to, { recursive: true, mode: 0o700 });
      moveOnce(join(directory(pending, account), name), join(to, name));
    }
  }
  const archived = plan.homes ? backup : join(root, 'legacy-session-data');
  renameSync(pending, archived);
  log.info('Session upgrade completed', { accounts: plan.accounts.length, unassigned: plan.unassigned, backup: archived });
  // An interrupted session-only plan must finish before the same process can partition the homes.
  if (desktop && !plan.homes) upgradeSharedSessions(root, current, directory, desktop);
}
