import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyMigrations, bundledMigrations, initializeDatabase } from './initialize';
import { rosterCases } from './tests/migrations/0033_roster_fixtures';

const state = vi.hoisted(() => ({ root: '', owner: null as string | null, fail: '', userData: '', before: null as null | { into: string; run: () => void } }));
vi.mock('electron', () => ({ app: { getPath: () => state.userData || state.root } }));
vi.mock('@gugu/core', async () => ({
  readDeviceRuntimeOwner: () => state.owner, agentsFile: () => join(state.root, 'agents.json'),
  agentOwnerUserId: (await import('@gugu/core/local/state/agentOwner')).agentOwnerUserId,
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, renameSync(from: string, to: string) {
    if (to === state.fail) throw new Error('interrupted');
    // Another process acting just as the upgrade first moves something into a directory.
    const before = state.before;
    if (before && (to === before.into || to.startsWith(before.into + '/'))) { state.before = null; before.run(); }
    return fs.renameSync(from, to);
  } };
});
vi.mock('../core/session-timeline/locate', () => ({ sessionRecordHarnessForProvider: () => null }));
vi.mock('../core/sessions/session-tombstones', () => ({ sessionWasPermanentlyDeleted: () => false }));

// The window's lock table (@@@process-locks), as main.ts holds it; let go as that window quits before the next one opens.
let windowLock: { release(): void } | undefined;

async function open(owner: string | null) {
  windowLock?.release();
  vi.resetModules();
  state.owner = owner;
  const host = await import('./session-data-dir');
  const { holdDirectory, releaseDirectory, releaseHeldDirectories } = await import('../../../server/server-account-instance-lock');
  windowLock = { release: releaseHeldDirectories };
  host.setAccountDirectoryLock(holdDirectory, releaseDirectory);
  expect(host.sessionDataOfAnotherAccount('someone else'), 'none is open yet').toBe(false);
  const dir = host.sessionDataDir();
  expect(host.sessionDataAccountId()).toBe(owner);
  expect(['someone else', ...(owner ? [owner] : [])].map(host.sessionDataOfAnotherAccount)).toEqual([true, ...(owner ? [false] : [])]);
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

/** The words of the turn the export wrote to a session's journal (its v2 file: a head, then the turn's line). */
function exported(dir: string, id: string): string {
  const [, line] = readFileSync(join(dir, 'session-journal', id + '.v2.jsonl'), 'utf8').trim().split('\n').map((one) => JSON.parse(one));
  return line.turn.items[0].o.text;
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
afterEach(() => { windowLock?.release(); vi.unstubAllEnvs(); state.fail = ''; state.userData = ''; state.before = null; rmSync(state.root, { recursive: true, force: true }); });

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
    expect(readdirSync(join(dir, 'session-journal')).sort()).toEqual([id + '.jsonl', id + '.v2.jsonl', 'running']);
    expect(exported(dir, id)).toBe('history-' + id);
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

it('gives each split account its own workspace rows and a copy of the older view state, a session\'s layout only to its own account', async () => {
  legacy(['a', 'b'], [['a', 'A'], ['b', 'B']]);
  const db = new Database(join(state.root, 'gugu4.db'));
  const insert = db.prepare("INSERT INTO kv (key, value) VALUES (?, '{}')");
  for (const key of ['sidebar', 'navigation', 'chat:c1:tabs', 'view:A//screen', 'session:a:tabs', 'session:b:tabs',
    'workspace:A/shell', 'workspace:A/chats/c1', 'workspace:A/sessions/a', 'workspace:A/sessions/b', 'workspace:B/shell']) insert.run('view-state:' + key);
  db.close();
  await open('A');
  const layout = (account: string) => {
    const copy = new Database(join(state.root, 'accounts', account, 'gugu4.db'), { readonly: true });
    try { return copy.prepare("SELECT key FROM kv WHERE key LIKE 'view-state:%' ORDER BY key").pluck().all(); } finally { copy.close(); }
  };
  // Stored before the workspace: each account takes a copy, moved into its own workspace by the renderer.
  const older = ['chat:c1:tabs', 'navigation', 'sidebar', 'view:A//screen'];
  expect(layout('A')).toEqual([...older, 'session:a:tabs', 'workspace:A/shell', 'workspace:A/chats/c1', 'workspace:A/sessions/a']
    .map(key => 'view-state:' + key).sort());
  // B never reads A's keys: none of them come along, not even the node of B's own session written under A.
  expect(layout('B')).toEqual([...older, 'session:b:tabs', 'workspace:B/shell'].map(key => 'view-state:' + key).sort());
});

it('gives the connections and keys, which name no account, to the one that ran last, and says whom the data names', async () => {
  legacy(['a', 'b'], [['a', 'A'], ['b', 'B']]);
  const db = new Database(join(state.root, 'gugu4.db'));
  db.exec("INSERT INTO provider_accounts (id, provider_id, account_id, credential_ref, created_at, updated_at) VALUES ('x', 'harness:claude', 'work', '', 1, 1); INSERT INTO app_secrets (key, secret) VALUES ('model', 'sealed')");
  db.close();
  await open('B');
  const kept = (account: string) => {
    const copy = new Database(join(state.root, 'accounts', account, 'gugu4.db'), { readonly: true });
    try { return ['SELECT account_id FROM provider_accounts', 'SELECT key FROM app_secrets'].flatMap(sql => copy.prepare(sql).pluck().all()); } finally { copy.close(); }
  };
  expect([kept('A'), kept('B')]).toEqual([[], ['work', 'model']]);
  expect(JSON.parse(readFileSync(join(state.root, 'legacy-session-data', 'summary.json'), 'utf8'))).toMatchObject({ found: ['A', 'B'] });
});

// A data folder copied to another computer without the home that says who ran last: someone else signs in there first.
it.each([['one account', [['a', 'A']]], ['two', [['a', 'A'], ['b', 'B']]]])('leaves the connections and keys of %s in the backup when nobody is known to have run last', async (_which, bindings) => {
  legacy(bindings.map(([id]) => id!), bindings);
  const db = new Database(join(state.root, 'gugu4.db'));
  db.exec("INSERT INTO provider_accounts (id, provider_id, account_id, credential_ref, created_at, updated_at) VALUES ('x', 'harness:claude', 'work', '', 1, 1); INSERT INTO app_secrets (key, secret) VALUES ('model', 'sealed')");
  db.close();
  windowLock?.release();
  vi.resetModules();
  state.owner = null;
  const host = await import('./session-data-dir');
  const { holdDirectory, releaseDirectory, releaseHeldDirectories } = await import('../../../server/server-account-instance-lock');
  windowLock = { release: releaseHeldDirectories };
  host.setAccountDirectoryLock(holdDirectory, releaseDirectory);
  host.makeAccountDirectory(state.root, 'C');
  const kept = (dir: string) => {
    const copy = new Database(join(state.root, dir, 'gugu4.db'), { readonly: true });
    try { return ['SELECT account_id FROM provider_accounts', 'SELECT key FROM app_secrets', 'SELECT id FROM sessions'].flatMap(sql => copy.prepare(sql).pluck().all()); } finally { copy.close(); }
  };
  expect(kept(join('accounts', 'C'))).toEqual([]);
  expect(kept(join('accounts', 'A'))).toEqual(['a']);
  expect(kept('legacy-session-data')).toEqual(['work', 'model', ...bindings.map(([id]) => id)]);
});

it('keeps unbound sessions on a single-account machine', async () => {
  legacy(['bound', 'unbound'], [['bound', 'A']]);
  expect(await boot(await open(null))).toEqual([]);
  expect(await boot(await open('A'))).toEqual(['bound', 'unbound']);
  expect(await boot(await open('B'))).toEqual([]);
  expect(await boot(await open('A'))).toEqual(['bound', 'unbound']);
});

async function served(account: string, kind = 'server') {
  windowLock?.release();
  vi.stubEnv('GUGU_SERVER_ACCOUNT', account);
  vi.stubEnv('GUGU_DEVICE_KIND', kind);
  vi.resetModules();
  state.owner = 'B';
  const host = await import('./session-data-dir');
  const { holdDirectory, releaseDirectory, releaseHeldDirectories } = await import('../../../server/server-account-instance-lock');
  windowLock = { release: releaseHeldDirectories };
  host.setAccountDirectoryLock(holdDirectory, releaseDirectory);
  expect(host.sessionDataAccountId()).toBe(account);
  return host.sessionDataDir();
}

// #5687 split A's sessions into accounts/A; then one build (#5730) opened a server account's sessions at the userData
// root, where a new database collected the sessions made since. The account directory holds them again.
async function rootAfterSplit() {
  legacy(['a'], [['a', 'A']]);
  const dir = await served('A');
  expect(dir).toBe(join(state.root, 'accounts', 'A'));
  expect(await boot(dir)).toEqual(['a']);
  const own = new Database(join(dir, 'gugu4.db'));
  own.exec(`INSERT INTO messages (id, session_id, content, sender) VALUES ('ma', 'a', 'old', 'user');
    INSERT INTO session_pending (session_id, message_id, kind, state) VALUES ('a', 'ma', 'ordinary', 'accepted');
    INSERT INTO session_pending_source (seq, session_id, source_message_id) VALUES (1, 'a', 'chat-a')`);
  own.close();
  const root = new Database(join(state.root, 'gugu4.db'));
  await initializeDatabase(root);
  root.pragma('journal_mode = WAL');
  root.exec(`INSERT INTO projects (id, name, path) VALUES ('p2', 'P', '/repo');
    INSERT INTO sessions (id, project_id, provider) VALUES ('n', 'p2', 'gemini');
    INSERT INTO messages (id, session_id, content, sender) VALUES ('mn', 'n', 'new', 'user');
    INSERT INTO session_pending (session_id, message_id, kind, state) VALUES ('n', 'mn', 'ordinary', 'queued');
    INSERT INTO session_pending_source (seq, session_id, source_message_id) VALUES (1, 'n', 'chat-n');
    INSERT INTO kv (key, value) VALUES ('session-outputs:n', '[]');
    CREATE TABLE leftover_task_map (task_id TEXT, session_id TEXT)`);
  mkdirSync(join(state.root, 'session-journal', 'running'), { recursive: true });
  writeFileSync(join(state.root, 'session-journal', 'n.jsonl'), 'journal-n');
  writeFileSync(join(state.root, 'session-journal', 'running', 'n.json'), '{}');
  return root;
}

async function desktopWindow() {
  windowLock?.release();
  vi.stubEnv('GUGU_SERVER_ACCOUNT', '');
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop');
  vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1');
  vi.resetModules();
  const host = await import('./session-data-dir');
  const { holdDirectory, releaseDirectory, releaseHeldDirectories } = await import('../../../server/server-account-instance-lock');
  windowLock = { release: releaseHeldDirectories };
  host.setAccountDirectoryLock(holdDirectory, releaseDirectory);
  return host.makeAccountDirectory;
}

it('reopens the split desktop account when an older version merely started and recreated an empty database', async () => {
  legacy(['a'], [['a', 'A']]);
  const dir = await open('A');
  expect(await boot(dir)).toEqual(['a']);
  const root = new Database(join(state.root, 'gugu4.db'));
  await initializeDatabase(root);
  root.close();
  const make = await desktopWindow(), notice = vi.fn();
  expect(make(state.root, 'A', notice)).toBe(dir);
  expect(notice).toHaveBeenCalledWith(state.root, expect.any(Function));
  expect(existsSync(join(state.root, 'gugu4.db'))).toBe(true);
  expect(await boot(dir)).toEqual(['a']);
});

it('keeps the rollback history separate and reports it even when its only turn is still in the WAL', async () => {
  const root = await rootAfterSplit();
  try {
    const make = await desktopWindow(), notice = vi.fn();
    const dir = join(state.root, 'accounts', 'A');
    const files = ['gugu4.db', 'gugu4.db-wal', 'gugu4.db-shm', 'session-journal/n.jsonl', 'legacy-session-data/summary.json', 'accounts/A/gugu4.db'];
    const contents = () => files.map(name => readFileSync(join(state.root, name)));
    const before = contents();
    expect(make(state.root, 'A', notice)).toBe(dir);
    expect(notice).toHaveBeenCalledWith(state.root, expect.any(Function));
    expect(contents()).toEqual(before);
    expect(root.prepare('SELECT id FROM sessions').pluck().all()).toEqual(['n']);
    expect(await boot(dir)).toEqual(['a']);
    expect(existsSync(join(dir, 'session-journal', 'n.jsonl'))).toBe(false);
  } finally { root.close(); }
});

it('recognizes the published plan from before it recorded found', async () => {
  (await rootAfterSplit()).close();
  const path = join(state.root, 'legacy-session-data', 'summary.json');
  const { accounts, single, unassigned, files } = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ accounts, single, unassigned, files }));
  const make = await desktopWindow();
  expect(make(state.root, 'A', vi.fn())).toBe(join(state.root, 'accounts', 'A'));
});

it('reopens an account added after the split in its own directory, without giving it the older desktop’s tasks', async () => {
  legacy(['a'], [['a', 'A']]);
  const make = await desktopWindow();
  make(state.root, 'A');
  const dir = make(state.root, 'B');
  const later = new Database(join(dir, 'gugu4.db'));
  await initializeDatabase(later);
  later.exec("INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo'); INSERT INTO sessions (id, project_id, provider) VALUES ('b', 'p', 'gemini')");
  later.exec("INSERT INTO im_message_tombstones VALUES ('B','chat','mb')");
  later.close();
  const summary = join(state.root, 'legacy-session-data', 'summary.json');
  expect(JSON.parse(readFileSync(summary, 'utf8')).accounts).toEqual(['A']);
  legacy(['rollback'], []);
  const reopen = await desktopWindow();
  expect(reopen(state.root, 'B', vi.fn())).toBe(dir);
  expect(await boot(dir)).toEqual(['b']);
});

it.each(['absent', 'empty'])('starts a new account with an %s directory after the downgrade, leaving shared tasks in place', async stateOfDir => {
  const older = await rootAfterSplit();
  try {
    const target = join(state.root, 'accounts', 'B');
    if (stateOfDir === 'empty') mkdirSync(target);
    const make = await desktopWindow(), notice = vi.fn();
    expect(make(state.root, 'B', notice)).toBe(target);
    expect(notice).toHaveBeenCalledWith(state.root, expect.any(Function));
    expect(existsSync(join(target, 'gugu4.db'))).toBe(false);
    expect(existsSync(join(target, 'session-journal'))).toBe(false);
    expect(await boot(target)).toEqual([]);
    expect(older.prepare('SELECT id FROM sessions').pluck().all()).toEqual(['n']);
  } finally { older.close(); }
});

it('remembers the dismissed notice across restarts until the older desktop writes again', async () => {
  const older = await rootAfterSplit();
  try {
    const notice = vi.fn<(root: string, acknowledge: () => Promise<void>) => void>();
    (await desktopWindow())(state.root, 'A', notice);
    await notice.mock.calls[0][1]();
    (await desktopWindow())(state.root, 'A', notice);
    expect(notice).toHaveBeenCalledTimes(1);
    older.exec("INSERT INTO sessions (id, project_id, provider) VALUES ('again', 'p2', 'gemini')");
    (await desktopWindow())(state.root, 'A', notice);
    expect(notice).toHaveBeenCalledTimes(2);
  } finally { older.close(); }
});

it('does not take a directory or a different account as proof that the split completed', async () => {
  (await rootAfterSplit()).close();
  const make = await desktopWindow(), notice = vi.fn();
  const backup = join(state.root, 'legacy-session-data'), plan = join(backup, 'summary.json');
  const target = join(state.root, 'accounts', 'A', 'gugu4.db');
  const original = readFileSync(plan);
  mkdirSync(join(state.root, 'accounts', 'B'));
  const misplaced = new Database(join(state.root, 'accounts', 'B', 'gugu4.db'));
  await initializeDatabase(misplaced);
  misplaced.exec("INSERT INTO im_message_tombstones VALUES ('A','chat','ma')");
  misplaced.close();
  expect(() => make(state.root, 'B', notice)).toThrow(/different account/);
  rmSync(plan);
  expect(() => make(state.root, 'A', notice)).toThrow();
  writeFileSync(plan, JSON.stringify({ accounts: ['A'] }));
  expect(() => make(state.root, 'A', notice)).toThrow();
  writeFileSync(plan, original);
  writeFileSync(join(state.root, 'accounts', 'A', 'emdash4.db'), 'second');
  expect(() => make(state.root, 'A', notice)).toThrow(/Both session databases/);
  rmSync(join(state.root, 'accounts', 'A', 'emdash4.db'));
  renameSync(target, target + '.kept');
  writeFileSync(target, 'not a database');
  expect(() => make(state.root, 'A', notice)).toThrow();
  rmSync(target);
  symlinkSync(target + '.kept', target);
  expect(() => make(state.root, 'A', notice)).toThrow(/Unexpected session data file/);
  expect(notice).not.toHaveBeenCalled();
  expect(existsSync(join(state.root, 'gugu4.db'))).toBe(true);
});

it('never treats a pending plan or a linked rollback database as a completed downgrade', async () => {
  (await rootAfterSplit()).close();
  const make = await desktopWindow(), notice = vi.fn();
  const pending = join(state.root, '.session-upgrade'), db = join(state.root, 'gugu4.db');
  mkdirSync(pending);
  expect(() => make(state.root, 'A', notice)).toThrow(/Conflicting/);
  renameSync(pending, pending + '.kept');
  renameSync(db, db + '.kept');
  symlinkSync(db + '.kept', db);
  expect(() => make(state.root, 'A', notice)).toThrow(/Unexpected session data file/);
  expect(notice).not.toHaveBeenCalled();
});

it('merges the sessions a build kept at the userData root back into the account directory, once', async () => {
  const root = await rootAfterSplit();
  root.close();
  const dir = await served('A');
  expect(dir).toBe(join(state.root, 'accounts', 'A'));
  expect(await boot(dir)).toEqual(['a', 'n']);
  const db = new Database(join(dir, 'gugu4.db'));
  try {
    expect(db.prepare("SELECT project_id FROM sessions WHERE id = 'n'").pluck().get()).toBe('p');
    expect(db.prepare('SELECT count(*) FROM projects').pluck().get()).toBe(1);
    expect(db.prepare('SELECT p.seq, s.source_message_id FROM session_pending p JOIN session_pending_source s USING (seq) ORDER BY p.seq').all())
      .toEqual([{ seq: 1, source_message_id: 'chat-a' }, { seq: 2, source_message_id: 'chat-n' }]);
    expect(db.prepare("SELECT key FROM kv WHERE key LIKE 'session-outputs:%' ORDER BY key").pluck().all())
      .toEqual(['session-outputs:a', 'session-outputs:n']);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally { db.close(); }
  expect(readFileSync(join(dir, 'session-journal', 'n.jsonl'), 'utf8')).toBe('journal-n');
  expect(existsSync(join(dir, 'session-journal', 'running', 'n.json'))).toBe(true);
  for (const name of ['gugu4.db', 'gugu4.db-wal', 'session-journal']) expect(existsSync(join(state.root, name))).toBe(false);
  const backup = new Database(join(state.root, 'root-session-data', 'gugu4.db'), { readonly: true });
  expect(backup.prepare('SELECT id FROM sessions').pluck().all()).toEqual(['n']);
  backup.close();
  // The next start finds nothing at the root to merge.
  expect(await boot(await served('A'))).toEqual(['a', 'n']);
  expect(readdirSync(state.root).filter(name => name.startsWith('gugu4.db'))).toEqual([]);
});

// The state an older build refuses (`already contains data`): sessions at the root and an account directory beside them,
// here one that holds no session at all.
it('merges root sessions into an account directory that holds none', async () => {
  legacy([], []);
  const dir = await served('A');
  expect(await boot(dir)).toEqual([]);
  const root = new Database(join(state.root, 'gugu4.db'));
  await initializeDatabase(root);
  root.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo');
    INSERT INTO sessions (id, project_id, provider) VALUES ('harbor', 'p', 'claude')`);
  root.close();
  expect(await served('A')).toBe(dir);
  expect(await boot(dir)).toEqual(['harbor']);
  expect(existsSync(join(state.root, 'gugu4.db'))).toBe(false);
  expect(await boot(await served('A'))).toEqual(['harbor']);
});

it('refuses to drop rows of a merged session kept in a table the account does not have', async () => {
  const root = await rootAfterSplit();
  root.exec("INSERT INTO leftover_task_map VALUES ('t', 'n')");
  root.close();
  await expect(served('A')).rejects.toThrow(/leftover_task_map differs/);
  expect(existsSync(join(state.root, 'gugu4.db'))).toBe(true);
});

it('stops loudly and leaves both databases as they were when the merge fails midway', async () => {
  const root = await rootAfterSplit();
  root.exec("INSERT INTO session_prompt_receipts VALUES ('n', 'prompt', 'k', 'v'), ('n', 'prompt', 'k2', 'v')");
  root.close();
  const own = new Database(join(state.root, 'accounts', 'A', 'gugu4.db'));
  // A row the merge cannot place: the account already holds a receipt with the merged row's key.
  own.exec("CREATE UNIQUE INDEX clash ON session_prompt_receipts (key)");
  own.exec("INSERT INTO session_prompt_receipts VALUES ('a', 'prompt', 'k2', 'old')");
  own.close();
  await expect(served('A')).rejects.toThrow(/UNIQUE constraint failed/);
  const after = new Database(join(state.root, 'accounts', 'A', 'gugu4.db'), { readonly: true });
  expect(after.prepare('SELECT id FROM sessions').pluck().all()).toEqual(['a']);
  expect(after.prepare("SELECT count(*) FROM sqlite_schema WHERE type = 'trigger'").pluck().get()).toBeGreaterThan(0);
  after.close();
  expect(existsSync(join(state.root, 'gugu4.db'))).toBe(true);
  expect(existsSync(join(state.root, 'session-journal', 'n.jsonl'))).toBe(true);
  expect(existsSync(join(state.root, 'root-session-data'))).toBe(false);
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
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop');
  state.userData = join(state.root, 'accounts', 'A');
  vi.resetModules();
  const own = await import('./session-data-dir');
  const { holdDirectory, releaseDirectory, releaseHeldDirectories } = await import('../../../server/server-account-instance-lock');
  mkdirSync(state.userData, { recursive: true });
  expect(holdDirectory(state.userData)).toBe(true);
  try {
    const take = vi.fn(holdDirectory);
    own.setAccountDirectoryLock(take, releaseDirectory);
    expect(own.sessionDataDir()).toBe(state.userData);
    expect(take).toHaveBeenCalledWith(state.userData);
  } finally { releaseHeldDirectories(); }
});

it('resumes the prepared split after publishing one account even when the runtime owner changes', async () => {
  legacy(['a', 'b'], [['a', 'A'], ['b', 'B']]);
  state.fail = join(state.root, 'accounts', 'B', 'gugu4.db');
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
    expect(exported(dir, id)).toBe('history-' + id);
  }
});

// Review (round 10): one session directory per account, whichever process opens it. The desktop's account process
// (userData `<desktop userData>/accounts/<id>`) and the window without account processes open the same directory, so
// turning the mode on and off again and again never makes a second database.
it('opens one directory for an account in its own process and in the window, however often the mode turns', async () => {
  const account = join(state.root, 'accounts', 'A');
  const sessions = async () => { const dir = await open('A'); return dir; };
  expect(await sessions()).toBe(account);
  const first = new Database(join(account, 'gugu4.db'));
  await initializeDatabase(first);
  first.exec("INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo'); INSERT INTO sessions (id, project_id, provider) VALUES ('x', 'p', 'claude')");
  first.close();
  for (const round of [1, 2, 3]) {
    state.userData = account;
    const own = await served('A', 'desktop');
    expect(own).toBe(account);
    expect(await boot(own)).toEqual(round === 1 ? ['x'] : ['x', 'y']);
    if (round === 1) { const db = new Database(join(own, 'gugu4.db')); db.exec("INSERT INTO sessions (id, project_id, provider) VALUES ('y', 'p', 'claude')"); db.close(); }
    state.userData = '';
    vi.stubEnv('GUGU_SERVER_ACCOUNT', '');
    expect(await sessions()).toBe(account);
    expect(await boot(account)).toEqual(['x', 'y']);
  }
  expect(readdirSync(account).filter(name => name === 'accounts' || name === 'root-session-data' || name === 'legacy-session-data')).toEqual([]);
});

// Review (round 10): a first move interrupted after its files went to the plan and before it published resumes the plan
// at the next start; it never opens an empty directory instead.
it('resumes an interrupted move of a server account\'s sessions instead of opening an empty directory', async () => {
  legacy(['a'], [['a', 'A']]);
  state.fail = join(state.root, 'accounts', 'A', 'gugu4.db');
  await expect(served('A')).rejects.toThrow('interrupted');
  state.fail = '';
  expect(await boot(await served('A'))).toEqual(['a']);
});

// Review (round 11): the upgrade interrupted after it published an account's directory and before it archived its plan
// resumes that plan at the next start, before the published directory is taken as finished; else the plan stays and the
// accounts not yet published wait in it forever.
it('finishes an interrupted upgrade after publishing an account and before archiving its plan', async () => {
  legacy(['a', 'b'], [['a', 'A'], ['b', 'B']]);
  state.fail = join(state.root, 'legacy-session-data');
  await expect(served('A')).rejects.toThrow('interrupted');
  state.fail = '';
  expect(existsSync(join(state.root, '.session-upgrade'))).toBe(true);
  expect(await boot(await served('A'))).toEqual(['a']);
  expect(existsSync(join(state.root, '.session-upgrade'))).toBe(false);
  expect(existsSync(join(state.root, 'legacy-session-data'))).toBe(true);
  expect(await boot(await served('B'))).toEqual(['b']);
});

// Review (round 11): the window without account processes and an account's own process never open one directory
// together: both take the account's lock on it and keep it while open, so whichever comes second is refused.
it('refuses to open an account\'s sessions in the window while its own process holds them', async () => {
  const dir = join(state.root, 'accounts', 'A');
  mkdirSync(dir, { recursive: true });
  const { AccountInstanceLock } = await import('../../../server/server-account-instance-lock');
  const lock = new AccountInstanceLock();
  expect(lock.acquire(dir)).toBe(true);
  try {
    await expect(open('A')).rejects.toThrow(/open in another process/);
  } finally { lock.release(); }
  expect(await open('A')).toBe(dir);
  const later = new AccountInstanceLock();
  expect(later.acquire(dir)).toBe(false);
  windowLock?.release();
  expect(later.acquire(dir)).toBe(true);
  later.release();
});

// What reads the session database at boot (a machine record's adoption among them) reads an account's directory in every
// shape a process starts in; one build (#5730) opened a server's at its root (@@@machine-record-account-dir).
it('opens an account\'s directory on a new desktop, an upgraded one, a server and a desktop account process', async () => {
  expect(await open(null)).toBe(join(state.root, 'accounts', 'signed-out'));
  rmSync(state.root, { recursive: true }); mkdirSync(state.root);
  legacy(['a'], [['a', 'A']]);
  expect(await open('A')).toBe(join(state.root, 'accounts', 'A'));
  expect(await served('A')).toBe(join(state.root, 'accounts', 'A'));
  state.userData = join(state.root, 'accounts', 'A');
  expect(await served('A', 'desktop')).toBe(join(state.root, 'accounts', 'A'));
});

// Review (round 12): the signed-out directory opens under the same lock as an account's: a second process opening it
// while the first has it open is refused.
it('takes the lock on the signed-out directory too', async () => {
  const dir = await open(null);
  expect(dir).toBe(join(state.root, 'accounts', 'signed-out'));
  const { AccountInstanceLock } = await import('../../../server/server-account-instance-lock');
  const other = new AccountInstanceLock();
  expect(other.acquire(dir)).toBe(false);
  windowLock?.release();
  expect(other.acquire(dir)).toBe(true);
  try {
    await expect(open(null)).rejects.toThrow(/open in another process/);
  } finally { other.release(); }
});

it('refuses a directly launched web host with an inherited account while its directory is locked', async () => {
  const dir = join(state.root, 'accounts', 'A');
  mkdirSync(dir, { recursive: true });
  vi.stubEnv('GUGU_TASK_HOST_USER_DATA', dir);
  vi.stubEnv('GUGU_SERVER_ACCOUNT', 'A');
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop');
  vi.resetModules();
  const { app } = await import('../../headless/electron-shim');
  state.userData = app.getPath('userData');
  expect(state.userData).toBe(dir);
  const { AccountInstanceLock } = await import('../../../server/server-account-instance-lock');
  const account = new AccountInstanceLock();
  expect(account.acquire(dir)).toBe(true);
  try {
    await expect(served('A', 'desktop')).rejects.toThrow(/open in another process/);
  } finally { account.release(); }
  expect(await served('A', 'desktop')).toBe(dir);
  expect(account.acquire(dir)).toBe(false);
});

// Review (round 14, P2-6): a host serving the desktop account never makes its directory, and never opens it while the
// window's split of the shared sessions still moves files into it: it would open an empty database there.
it('opens no account directory the window has not made or is still moving sessions into', async () => {
  const dir = join(state.root, 'accounts', 'A');
  vi.stubEnv('GUGU_SERVER_ACCOUNT', 'A');
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop');
  vi.stubEnv('GUGU_TASK_HOST_USER_DATA', dir);
  vi.resetModules();
  const shim = await import('../../headless/electron-shim');
  expect(() => shim.resolvedUserData()).toThrow('was not made by the window');
  expect(existsSync(dir)).toBe(false);
  vi.stubEnv('GUGU_SERVER_ACCOUNT', '');
  legacy(['a'], [['a', 'A']]);
  state.fail = join(dir, 'gugu4.db');
  await expect(open('A')).rejects.toThrow('interrupted');
  state.fail = '';
  state.userData = dir;
  await expect(served('A', 'desktop')).rejects.toThrow('still being split');
  expect(existsSync(join(dir, 'gugu4.db'))).toBe(false);
  state.userData = '';
  vi.stubEnv('GUGU_SERVER_ACCOUNT', '');
  expect(await boot(await open('A'))).toEqual(['a']);
  expect(existsSync(join(state.root, '.session-upgrade'))).toBe(false);
  state.userData = dir;
  expect(await served('A', 'desktop')).toBe(dir);
});

// Review (round 14, P2-6 rounds 2-3): while the window splits the shared sessions, other processes make or write in an
// account's directory without the root's lock. The split made and holds the directory before it moves anything and moves
// files into it, so what they make lands beside the sessions. A host whose userData is inside the directory (its
// recursive make makes the directory too):
it('splits the shared sessions into an account directory a host inside it makes meanwhile', async () => {
  const dir = join(state.root, 'accounts', 'A');
  vi.stubEnv('GUGU_TASK_HOST_USER_DATA', join(dir, 'sub'));
  vi.resetModules();
  const sub = await import('../../headless/electron-shim');
  legacy(['a'], [['a', 'A']]);
  state.before = { into: dir, run: () => { sub.resolvedUserData(); } };
  expect(await boot(await open('A'))).toEqual(['a']);
  expect(existsSync(join(dir, 'sub'))).toBe(true);
  expect(existsSync(join(state.root, '.session-upgrade'))).toBe(false);
});

// A GUGU_HOME inside the directory, made as core paths.ts makes it (recursively), and a host started on the directory
// itself with no account, which takes it as no root:
it('splits the shared sessions into an account directory a GUGU_HOME inside it makes meanwhile', async () => {
  const dir = join(state.root, 'accounts', 'A');
  legacy(['a'], [['a', 'A']]);
  state.before = { into: dir, run: () => { mkdirSync(join(dir, 'home', '.gugu'), { recursive: true }); } };
  expect(await boot(await open('A'))).toEqual(['a']);
  expect(existsSync(join(dir, 'home', '.gugu'))).toBe(true);
  expect(existsSync(join(state.root, '.session-upgrade'))).toBe(false);
  state.userData = dir;
  await expect(open('A')).rejects.toThrow('is an account\'s session directory');
  expect(existsSync(join(dir, 'accounts'))).toBe(false);
});

// Review (round 14, P2-6 round 4): the window splits the shared sessions in its own process before it starts an
// account's process, which then takes the account's directory. The split holds a target only while it moves into it.
it('lets go of the account directories it split into, so the account\'s own process can take them', async () => {
  legacy(['a', 'b'], [['a', 'A'], ['b', 'B']]);
  vi.resetModules();
  const host = await import('./session-data-dir');
  const { holdDirectory, releaseDirectory, releaseHeldDirectories, AccountInstanceLock } = await import('../../../server/server-account-instance-lock');
  windowLock = { release: releaseHeldDirectories };
  host.setAccountDirectoryLock(holdDirectory, releaseDirectory);
  expect(host.makeAccountDirectory(state.root, 'A')).toBe(join(state.root, 'accounts', 'A'));
  for (const account of ['A', 'B']) {
    const own = new AccountInstanceLock();
    expect(own.acquire(join(state.root, 'accounts', account))).toBe(true);
    own.release();
  }
  expect(new AccountInstanceLock().acquire(state.root)).toBe(false);
  expect(await boot(join(state.root, 'accounts', 'A'))).toEqual(['a']);
});

// Review (round 14, P2-6 round 4): a split interrupted after it made the account directories and before it wrote its
// plan leaves directories with nothing but their locks. A server account's next start splits again; it never takes
// such a directory for one that has its sessions and merges into a database that is not there.
it('splits again after an interruption left account directories without sessions', async () => {
  legacy(['a'], [['a', 'A']]);
  state.fail = join(state.root, '.session-upgrade');
  await expect(served('A')).rejects.toThrow('interrupted');
  state.fail = '';
  expect(existsSync(join(state.root, 'accounts', 'A'))).toBe(true);
  expect(existsSync(join(state.root, 'accounts', 'A', 'gugu4.db'))).toBe(false);
  expect(await boot(await served('A'))).toEqual(['a']);
  expect(existsSync(join(state.root, 'legacy-session-data'))).toBe(true);
});

// Review (round 14, P2-6 round 4): a single account's split moves its files one by one into the directory it holds.
// Killed after the first or the second file, the next start goes on file by file from the plan: a file still at the
// root moves, a file already in the account is passed. It never reads progress off whether a directory exists.
for (const [moved, next] of [[1, 'gugu4.db.session-search.sqlite'], [2, 'session-journal']] as const) {
  it(`finishes a single account's split interrupted after ${moved} of its files moved`, async () => {
    legacy(['a'], [['a', 'A']]);
    const dir = join(state.root, 'accounts', 'A');
    state.fail = join(dir, next);
    await expect(open('A')).rejects.toThrow('interrupted');
    state.fail = '';
    expect(existsSync(join(state.root, '.session-upgrade'))).toBe(true);
    expect(await boot(await open('A'))).toEqual(['a']);
    expect(existsSync(join(state.root, '.session-upgrade'))).toBe(false);
    expect(readdirSync(join(dir, 'session-journal')).sort()).toEqual(['a.jsonl', 'a.v2.jsonl', 'running']);
  });
}

// Review (round 14, P2-6 round 4): the window whose accounts run in their own processes makes an account's directory
// without opening session data of its own. Started on an account's directory as its userData, it splits nothing into
// that directory: the root check is the one every path that takes a root goes through.
it('makes no account directory for an account process inside another account\'s directory', async () => {
  const dir = join(state.root, 'accounts', 'A');
  mkdirSync(dir, { recursive: true });
  const live = new Database(join(dir, 'gugu4.db'));
  await initializeDatabase(live);
  live.exec("INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo'); INSERT INTO sessions (id, project_id, provider) VALUES ('x', 'p', 'claude')");
  live.close();
  vi.resetModules();
  const host = await import('./session-data-dir');
  const { holdDirectory, releaseDirectory, releaseHeldDirectories } = await import('../../../server/server-account-instance-lock');
  windowLock = { release: releaseHeldDirectories };
  host.setAccountDirectoryLock(holdDirectory, releaseDirectory);
  expect(() => host.makeAccountDirectory(dir, 'A')).toThrow('is an account\'s session directory');
  expect(readdirSync(dir).filter(name => name === 'accounts' || name.startsWith('.session-upgrade') || name.startsWith('.preparing-sessions-'))).toEqual([]);
  expect(await boot(dir)).toEqual(['x']);
});

// Review (round 14, P2-6 round 4): an account's directory that is a link (to another account's directory, or to
// nothing) is refused before anything is held or moved; the shared sessions stay where they were.
it('moves no sessions through an account directory that is a link', async () => {
  legacy(['a'], [['a', 'A']]);
  const other = join(state.root, 'accounts', 'B');
  mkdirSync(other, { recursive: true });
  symlinkSync(other, join(state.root, 'accounts', 'A'));
  await expect(open('A')).rejects.toThrow('not a link');
  expect(readdirSync(other)).toEqual([]);
  expect(existsSync(join(state.root, 'gugu4.db'))).toBe(true);
  expect(existsSync(join(state.root, '.session-upgrade'))).toBe(false);
  rmSync(join(state.root, 'accounts', 'A'));
  symlinkSync(join(state.root, 'nowhere'), join(state.root, 'accounts', 'A'));
  await expect(open('A')).rejects.toThrow('not a link');
  expect(existsSync(join(state.root, 'nowhere'))).toBe(false);
  rmSync(join(state.root, 'accounts', 'A'));
  expect(await boot(await open('A'))).toEqual(['a']);
});

// Review (round 14, P2-6 round 3): a host serving one account never writes in another account's directory.
it('refuses a host serving one account in another account\'s directory before it writes anything there', async () => {
  const dir = join(state.root, 'accounts', 'A');
  mkdirSync(dir, { recursive: true });
  vi.stubEnv('GUGU_SERVER_ACCOUNT', 'B');
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop');
  vi.stubEnv('GUGU_TASK_HOST_USER_DATA', dir);
  vi.resetModules();
  const shim = await import('../../headless/electron-shim');
  expect(() => shim.resolvedUserData()).toThrow('runs in that account\'s directory');
  expect(() => shim.app.setAppLogsPath()).toThrow('runs in that account\'s directory');
  expect(readdirSync(dir)).toEqual([]);
});

// Review (round 14): a move runs only under the locks of both its ends. A server that holds its root merges nothing into
// an account directory another process holds, and leaves the root's sessions where they were.
it('merges nothing into an account directory another process holds', async () => {
  const root = await rootAfterSplit();
  root.close();
  windowLock?.release();
  const dir = join(state.root, 'accounts', 'A');
  const { AccountInstanceLock } = await import('../../../server/server-account-instance-lock');
  const holder = new AccountInstanceLock();
  expect(holder.acquire(dir)).toBe(true);
  try {
    await expect(served('A')).rejects.toThrow(/open in another process/);
    const own = new Database(join(dir, 'gugu4.db'), { readonly: true });
    expect(own.prepare('SELECT id FROM sessions').pluck().all()).toEqual(['a']);
    own.close();
    expect(readFileSync(join(state.root, 'session-journal', 'n.jsonl'), 'utf8')).toBe('journal-n');
    expect(existsSync(join(state.root, 'gugu4.db'))).toBe(true);
    expect(existsSync(join(state.root, 'root-session-data'))).toBe(false);
  } finally { holder.release(); }
  expect(await boot(await served('A'))).toEqual(['a', 'n']);
});

// Review (round 14): a host started on an account directory another process holds takes that directory for a shared
// root to upgrade. It is refused before the upgrade moves the holder's open database anywhere: no process but the
// account's own takes an account's directory as its userData.
it('moves nothing out of a directory another process holds', async () => {
  const dir = join(state.root, 'accounts', 'A');
  mkdirSync(dir, { recursive: true });
  const live = new Database(join(dir, 'gugu4.db'));
  await initializeDatabase(live);
  live.exec("INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo'); INSERT INTO sessions (id, project_id, provider) VALUES ('x', 'p', 'claude')");
  const { AccountInstanceLock } = await import('../../../server/server-account-instance-lock');
  const holder = new AccountInstanceLock();
  expect(holder.acquire(dir)).toBe(true);
  try {
    state.userData = dir;
    await expect(open('A')).rejects.toThrow('is an account\'s session directory');
    expect(readdirSync(dir).filter(name => name === 'accounts' || name.startsWith('.session-upgrade') || name.startsWith('.preparing-sessions-'))).toEqual([]);
    expect(live.prepare('SELECT id FROM sessions').pluck().all()).toEqual(['x']);
    expect(existsSync(join(dir, 'gugu4.db'))).toBe(true);
  } finally { holder.release(); live.close(); }
});
