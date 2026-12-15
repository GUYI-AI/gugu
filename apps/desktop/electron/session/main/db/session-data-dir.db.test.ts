import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyMigrations, bundledMigrations, initializeDatabase } from './initialize';
import { rosterCases } from './tests/migrations/0033_roster_fixtures';

const state = vi.hoisted(() => ({ root: '', owner: null as string | null, fail: '' }));
vi.mock('electron', () => ({ app: { getPath: () => state.root } }));
vi.mock('@gugu/core', async () => ({
  readDeviceRuntimeOwner: () => state.owner, agentsFile: () => join(state.root, 'agents.json'),
  agentOwnerUserId: (await import('@gugu/core/local/state/agentOwner')).agentOwnerUserId,
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, renameSync(from: string, to: string) {
    if (to === state.fail) throw new Error('interrupted');
    return fs.renameSync(from, to);
  } };
});
vi.mock('../core/session-timeline/locate', () => ({ sessionRecordHarnessForProvider: () => null }));
vi.mock('../core/sessions/session-tombstones', () => ({ sessionWasPermanentlyDeleted: () => false }));

async function open(owner: string | null) {
  vi.resetModules();
  state.owner = owner;
  const host = await import('./session-data-dir');
  const dir = host.sessionDataDir();
  expect(host.sessionDataAccountId()).toBe(owner);
  return dir;
}

function legacy(ids: string[], bindings: string[][]) {
  const agents = bindings.map(([session, owner, parked]) => ({ cache: {
    [parked ? 'sessionpage_parked_session_id' : 'emdash_session_id']: session, sessionpage_owner_user_id: owner,
  } }));
  writeFileSync(join(state.root, 'agents.json'), JSON.stringify({ agents }));
  const db = new Database(join(state.root, 'gugu4.db'));
  applyMigrations(db, bundledMigrations().filter(entry => entry.tag < '0055'));
  db.exec("INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo')");
  const index = new Database(join(state.root, 'gugu4.db.session-search.sqlite'));
  index.exec('CREATE TABLE session_index_state(session_id TEXT PRIMARY KEY)');
  for (const id of ids) {
    db.prepare("INSERT INTO sessions (id, project_id, provider) VALUES (?, 'p', 'gemini')").run(id);
    db.prepare('INSERT INTO session_turns (id, session_id, seq, turn_id, data) VALUES (?, ?, 0, ?, ?)').run(id, id, id,
      JSON.stringify({ id, seq: 0, startedAt: 10, items: [{ id, kind: 'message', role: 'user', text: 'history-' + id }] }));
    db.prepare("INSERT INTO kv (key, value) VALUES (?, '[]')").run('session-outputs:' + id);
    index.prepare('INSERT INTO session_index_state VALUES (?)').run(id);
    const archive = join(state.root, 'session-timeline-archive', id);
    mkdirSync(archive, { recursive: true });
    writeFileSync(join(archive, 'checkpoint.json'), '{}');
  }
  db.close();
  index.close();
  mkdirSync(join(state.root, 'session-journal', 'running'), { recursive: true });
  for (const id of ids) {
    writeFileSync(join(state.root, 'session-journal', id + '.jsonl'), '');
    writeFileSync(join(state.root, 'session-journal', 'running', id + '.json'), '{}');
  }
}

async function boot(dir: string) {
  const db = new Database(join(dir, 'gugu4.db'));
  try {
    const { exportStoredTurnsToJournals } = await import('../core/sessions/session-journal-export');
    await exportStoredTurnsToJournals(db);
    await initializeDatabase(db);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'session_turns'").get()).toBeUndefined();
    return db.prepare('SELECT id FROM sessions ORDER BY id').pluck().all();
  } finally { db.close(); }
}

beforeEach(() => { state.root = mkdtempSync(join(tmpdir(), 'session-data-')); vi.stubEnv('GUGU_SERVER_ACCOUNT', ''); });
afterEach(() => { vi.unstubAllEnvs(); state.fail = ''; rmSync(state.root, { recursive: true, force: true }); });

it('exports each legacy history before 0055 even after a signed-out boot and an old root marker', async () => {
  legacy(['a', 'b', 'missing', 'conflict'], [['a', 'A'], ['b', 'A', 'parked'], ['b', 'B'], ['conflict', 'A'], ['conflict', 'B']]);
  const signedOut = await open(null);
  expect(await boot(signedOut)).toEqual([]);
  expect(existsSync(join(signedOut, 'session-journal-export.done'))).toBe(true);
  expect(existsSync(join(state.root, 'session-journal-export.done'))).toBe(false);
  writeFileSync(join(state.root, 'session-journal-export.done'), 'old');
  for (const owner of ['B', 'A', 'B']) {
    const dir = await open(owner), id = owner.toLowerCase();
    expect(await boot(dir)).toEqual([id]);
    expect(readdirSync(join(dir, 'session-timeline-archive'))).toEqual([id]);
    expect(readdirSync(join(dir, 'session-journal', 'running'))).toEqual([id + '.json']);
    expect(readdirSync(join(dir, 'session-journal')).sort()).toEqual([id + '.jsonl', 'running']);
    const line = JSON.parse(readFileSync(join(dir, 'session-journal', id + '.jsonl'), 'utf8'));
    expect(line.turn.items[0].text).toBe('history-' + id);
    const index = new Database(join(dir, 'gugu4.db.session-search.sqlite'));
    expect(index.prepare('SELECT session_id FROM session_index_state').pluck().all()).toEqual([id]);
    index.close();
    const db = new Database(join(dir, 'gugu4.db'));
    expect(db.prepare("SELECT key FROM kv WHERE key LIKE 'session-outputs:%'").pluck().all()).toEqual(['session-outputs:' + id]);
    db.close();
  }
  const backup = join(state.root, 'legacy-session-data');
  expect(JSON.parse(readFileSync(join(backup, 'summary.json'), 'utf8')).unassigned).toBe(2);
  const old = new Database(join(backup, 'gugu4.db'), { readonly: true });
  expect(old.prepare('SELECT count(*) FROM session_turns').pluck().get()).toBe(4);
  old.close();
});

it('keeps unbound sessions on a single-account machine', async () => {
  legacy(['bound', 'unbound'], [['bound', 'A']]);
  expect(await boot(await open(null))).toEqual([]);
  expect(await boot(await open('A'))).toEqual(['bound', 'unbound']);
  expect(await boot(await open('B'))).toEqual([]);
  expect(await boot(await open('A'))).toEqual(['bound', 'unbound']);
});

// An account process (server or desktop) serves the account it was started for, before any sign-in is recorded, and
// keeps its session data at its own userData's root: that directory is the account's (desktop: `accounts/<id>`).
it('keeps session data at the userData root in a process started for one account', async () => {
  legacy(['bound', 'unbound'], [['bound', 'A']]);
  vi.stubEnv('GUGU_SERVER_ACCOUNT', 'A');
  vi.resetModules();
  state.owner = 'B';
  const host = await import('./session-data-dir');
  expect(host.sessionDataAccountId()).toBe('A');
  expect(host.sessionDataDir()).toBe(state.root);
  expect(await boot(host.sessionDataDir())).toEqual(['bound', 'unbound']);
  expect(existsSync(join(state.root, 'accounts'))).toBe(false);
});

// One database is never open in two processes: a window whose accounts run in their own processes opens none, while
// the account process it starts (GUGU_SERVER_ACCOUNT) keeps its own.
it('opens no session data in a window whose accounts run in their own processes', async () => {
  vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1');
  vi.resetModules();
  state.owner = 'A';
  const host = await import('./session-data-dir');
  expect(() => host.sessionDataDir()).toThrow('opens no session data of its own');
  expect(existsSync(join(state.root, 'accounts'))).toBe(false);
  vi.stubEnv('GUGU_SERVER_ACCOUNT', 'A');
  vi.resetModules();
  expect((await import('./session-data-dir')).sessionDataDir()).toBe(state.root);
});

it('resumes the prepared split after publishing one account even when the runtime owner changes', async () => {
  legacy(['a', 'b'], [['a', 'A'], ['b', 'B']]);
  state.fail = join(state.root, 'accounts', 'B');
  await expect(open('A')).rejects.toThrow('interrupted');
  state.fail = '';
  expect(await boot(await open('B'))).toEqual(['b']);
  expect(await boot(await open('A'))).toEqual(['a']);
});

it('leaves all originals intact when another account already has data', async () => {
  legacy(['a', 'b'], [['a', 'A'], ['b', 'B']]);
  const dir = join(state.root, 'accounts', 'B');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'gugu4.db'), 'own');
  await expect(open('A')).rejects.toThrow(/already contains data/);
  expect(readFileSync(join(dir, 'gugu4.db'), 'utf8')).toBe('own');
  expect(existsSync(join(state.root, 'gugu4.db'))).toBe(true);
  expect(existsSync(join(state.root, 'accounts', 'A'))).toBe(false);
});

it('does not infer a sole owner after the other account lost its last binding', async () => {
  legacy(['a', 'unbound'], [['a', 'A']]);
  mkdirSync(join(state.root, 'logs', 'users', 'B'), { recursive: true });
  expect(await boot(await open('A'))).toEqual(['a']);
  expect(await boot(await open('B'))).toEqual([]);
  expect(existsSync(join(state.root, 'legacy-session-data', 'session-journal', 'unbound.jsonl'))).toBe(true);
});

it('partitions a current WAL database and the real text index without copying cross-owner links', async () => {
  legacy(['a', 'b'], [['a', 'A', 'parked'], ['b', 'B']]);
  const file = join(state.root, 'gugu4.db');
  const source = new Database(file);
  await initializeDatabase(source);
  source.pragma('journal_mode = WAL');
  source.exec(`UPDATE sessions SET parent_session_id = 'b' WHERE id = 'a';
    INSERT INTO session_prompt_receipts VALUES ('a','prompt','k','A'), ('b','prompt','k','B');
    INSERT INTO im_message_tombstones VALUES ('A','chat','ma'), ('B','chat','mb');`);
  rmSync(file + '.session-search.sqlite');
  const { openSessionIndex } = await import('../core/session-index/store');
  const index = openSessionIndex(file);
  index.exec(`INSERT INTO turn_text_rows(session_id, turn_id, item_id, role, text)
    VALUES ('a','turn','item','user','Amber'), ('b','turn','item','user','Birch')`);
  try {
    const dir = await open('B');
    expect(await boot(dir)).toEqual(['b']);
    const other = await open('A');
    expect(await boot(other)).toEqual(['a']);
    const own = new Database(join(other, 'gugu4.db'));
    expect(own.prepare('SELECT parent_session_id FROM sessions').pluck().get()).toBeNull();
    expect(own.prepare('SELECT value FROM session_prompt_receipts').pluck().all()).toEqual(['A']);
    expect(own.prepare('SELECT message_id FROM im_message_tombstones').pluck().all()).toEqual(['ma']);
    expect(own.pragma('foreign_key_check')).toEqual([]);
    own.close();
    const search = openSessionIndex(join(other, 'gugu4.db'));
    const hits = search.prepare('SELECT count(*) FROM turn_text WHERE turn_text MATCH ?').pluck();
    expect(hits.get('Amber')).toBe(1);
    expect(hits.get('Birch')).toBe(0);
    search.close();
  } finally { index.close(); source.close(); }
});

it.each(rosterCases)('partitions the $spelling roster before the naming migration runs', async ({ cache }) => {
  legacy(['a', 'b', 'unassigned'], []);
  const roster = join(state.root, 'agents.json');
  const original = JSON.stringify({ agents: [
    { cache }, { cache: { emdash_session_id: 'b', sessionpage_owner_user_id: 'B' } },
  ] });
  writeFileSync(roster, original);
  expect(await boot(await open(null))).toEqual([]);
  await open('B');
  expect(readFileSync(roster, 'utf8')).toBe(original);
  expect(JSON.parse(readFileSync(join(state.root, 'legacy-session-data', 'summary.json'), 'utf8')).unassigned).toBe(1);
  for (const account of ['A', 'B']) {
    const db = new Database(join(state.root, 'accounts', account, 'gugu4.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT id FROM sessions').pluck().all()).toEqual([account.toLowerCase()]);
      expect(db.prepare('SELECT session_id FROM session_turns').pluck().all()).toEqual([account.toLowerCase()]);
    } finally { db.close(); }
  }
  for (const account of ['B', 'A', 'B']) {
    const dir = await open(account), id = account.toLowerCase();
    expect(await boot(dir)).toEqual([id]);
    const line = JSON.parse(readFileSync(join(dir, 'session-journal', id + '.jsonl'), 'utf8'));
    expect(line.turn.items[0].text).toBe('history-' + id);
  }
});
