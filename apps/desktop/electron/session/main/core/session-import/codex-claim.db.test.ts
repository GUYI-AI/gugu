import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import { join, dirname } from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile, appendFile, realpath, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import type { CreateSessionParams } from '@shared/core/sessions/create-session';
import { readBoundedLocalSessionPreview } from '../../../../sessionpage/local-session-preview';
import { scanCodexTasks, verifyCodexTaskFiles } from './codex-task-source';
import { importLocalSession } from './import-local-session';
import { importCodexTasks, scanCodexTaskImport } from './codex-tasks';
import { KV } from '@main/db/kv';
import { codexImportIdentities } from './codex-import-identity';

const host = vi.hoisted(() => ({
  fixture: undefined as Awaited<ReturnType<typeof openFixture>> | undefined,
  source: '', managed: '', cwd: '', indexFailure: '', failPrepare: false, interrupt: false,
}));
vi.mock('@main/db/client', () => ({ get db() { return host.fixture!.db; } }));
vi.mock('@main/app/app-scope', () => ({ appScope: { add: vi.fn() } }));
vi.mock('@main/utils/userEnv', () => ({ loginShellEnv: () => ({ CODEX_HOME: host.source }) }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/core/agents/agent-home', () => ({ resolveAgentHomeRoot: async () => host.managed }));
vi.mock('@main/core/projects/operations/openProject', () => ({ openProject: async () => ({ success: true }) }));
vi.mock('@main/core/projects/operations/ensure-repository-workspace', () => ({ ensureRepositoryWorkspace: () => 'ws' }));
vi.mock('@main/core/projects/operations/create-local-project', () => ({ createLocalProject: vi.fn() }));
vi.mock('@main/core/sessions/session-service', () => ({ sessionService: {
  async createSession(input: CreateSessionParams) {
    const initial = input.sessionConfig.initialSession!;
    if (initial.origin?.kind !== 'import') throw new Error('Expected an import');
    const id = initial.origin.providerSessionId;
    host.fixture!.sqlite.prepare("INSERT INTO sessions (id,project_id,provider,runtime,provider_session_id,config) VALUES (?,'p','codex','acp',?,?)")
      .run(initial.id, id, JSON.stringify({ version: '1', type: 'acp', agentDisplayName: 'Kept' }));
    return { success: true, data: {} };
  },
} }));
vi.mock('./host-source', () => ({ getLocalSessionSource: () => ({
  preview: ({ filePath }: { filePath: string }) => readBoundedLocalSessionPreview({
    filePath, engine: 'codex', scanOptions: { nativeHomes: { codex: [host.source], 'claude-code': [] } },
  }),
}) }));
// Run the worker operations in-process against the actual SQLite index and both file trees.
vi.mock('./codex-task-process', () => ({
  readCodexTasks: async (root: string, _signal: AbortSignal, selection: Parameters<typeof scanCodexTasks>[1]) => {
    if (root === host.managed && host.indexFailure) throw Object.assign(new Error('Index temporarily unreadable'), { code: host.indexFailure });
    return scanCodexTasks(root, selection);
  },
  verifyCodexTaskFiles: async (...args: Parameters<typeof verifyCodexTaskFiles>) => {
    await verifyCodexTaskFiles(...args);
    if (host.interrupt && args[0] !== host.managed) throw new Error('Interrupted while validating staged history');
  },
}));
// Model the CLI's index publication from the installed file. A separate native suite performs thread/resume and a turn.
vi.mock('@main/core/agents/managed-codex-history', () => ({
  async prepareManagedCodexHistory(home: { configRoot: string }, _signal: AbortSignal, _progress: unknown, threads: { id: string; path: string }[]) {
    if (host.failPrepare) throw new Error('Interrupted during native preparation');
    expect(home.configRoot).toBe(host.managed);
    for (const { id, path } of threads) {
      const line = (await readFile(path, 'utf8')).split('\n')[0]!;
      expect(JSON.parse(line).payload.id).toBe(id);
      index(host.managed, id, path);
    }
  },
}));

const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const relative = (id: string, segment = 'first') => 'sessions/rollout-' + segment + '-' + id + '.jsonl';
const file = (id: string) => join(host.managed, relative(id));
const ledger = new KV<Record<string, { state: string; path: string; revision: string; sessionId?: string }>>('codex-task-import');
const pick = (path = join(host.source, relative(a))) => importLocalSession({
  engine: 'codex', providerSessionId: 'untrusted', filePath: path, title: 'untrusted', cwd: null, sessionView: 'general',
});
const sql = () => host.fixture!.sqlite;
const bindings = () => sql().prepare("SELECT id,provider_session_id AS thread,json_extract(config,'$.providerSessionState') AS state,json_extract(config,'$.agentDisplayName') AS title FROM sessions").all();
function index(root: string, id: string, path: string, source: string | null = 'user') {
  const db = new Database(join(root, 'state_5.sqlite'));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,rollout_path TEXT,updated_at INTEGER,thread_source TEXT,archived INTEGER)');
    db.prepare('INSERT OR REPLACE INTO threads VALUES(?,?,?,?,1,?,0)').run(id, 'Task', host.cwd, path, source);
  } finally { db.close(); }
}
async function record(root: string, id: string, segment = 'first', source: string | null = 'user') {
  const path = join(root, relative(id, segment));
  await mkdir(dirname(path), { recursive: true });
  const content = [
    { type: 'session_meta', payload: { id, cwd: host.cwd, source: 'cli', history_mode: 'paginated' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Imported history' }] } },
  ];
  await writeFile(path, content.map(item => JSON.stringify(item)).join('\n') + '\n');
  index(root, id, path, source);
  return path;
}
async function fork() {
  const first = await pick();
  await record(host.managed, b, 'first', null);
  sql().prepare('UPDATE sessions SET provider_session_id=? WHERE id=?').run(b, first.sessionId);
  return first.sessionId;
}
const mark = () => sql().exec("UPDATE sessions SET config=json_set(config, '$.providerSessionState','missing')");
let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'history-claim-')));
  host.fixture = await openFixture('empty');
  host.source = join(root, 'external');
  host.managed = join(root, 'managed', 'agent-homes', 'codex', '.codex');
  host.cwd = root;
  host.indexFailure = '';
  host.interrupt = host.failPrepare = false;
  vi.stubEnv('GUGU_HOME', join(root, 'managed'));
  vi.stubEnv('CODEX_HOME', host.source);
  sql().prepare("INSERT INTO projects(id,name,path) VALUES ('p','project',?)").run(root);
  await record(host.source, a);
});
afterEach(async () => {
  host.fixture?.close();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it('copies the file from the public single-import entry before it binds and clears missing on repair', async () => {
  const first = await pick();
  expect(await readFile(file(a))).toEqual(await readFile(join(host.source, relative(a))));
  await rm(file(a)); mark();
  expect((await pick()).sessionId).toBe(first.sessionId);
  expect(bindings()).toEqual([{ id: first.sessionId, thread: a, state: null, title: 'Kept' }]);
});

it('repairs the original after a fork without replacing the current thread or creating a second agent', async () => {
  const session = await fork();
  await rm(file(a));
  const row = (await scanCodexTaskImport()).rows[0]!;
  expect(row.id).toBe(a);
  const result = await importCodexTasks([row]);
  expect(result.items[0]).toMatchObject({ sessionId: session });
  expect(bindings()).toEqual([{ id: session, thread: b, state: null, title: 'Kept' }]);
  expect((await ledger.get(a))?.sessionId).toBe(session);
});

it.each(['missing', 'empty'])('offers a fork with a %s current thread and only reattaches on manual import', async state => {
  const session = await fork();
  if (state === 'missing') await rm(file(b));
  else sql().exec('UPDATE sessions SET provider_session_id=NULL');
  mark();
  const row = (await scanCodexTaskImport()).rows[0]!;
  expect(row?.id).toBe(a);
  const automatic = { ...row, automatic: true as const };
  await importCodexTasks([automatic]);
  expect(bindings()).toEqual([{ id: session, thread: state === 'empty' ? null : b, state: 'missing', title: 'Kept' }]);
  expect((await pick()).sessionId).toBe(session);
  expect(bindings()).toEqual([{ id: session, thread: a, state: null, title: 'Kept' }]);
});

it('retains the last committed claim when preparation is interrupted after publication', async () => {
  const session = await fork();
  const committed = await ledger.get(a);
  await rm(file(a));
  host.failPrepare = true;
  await expect(pick()).rejects.toThrow();
  expect(await ledger.get(a)).toEqual(committed);
  host.failPrepare = false;
  expect((await pick()).sessionId).toBe(session);
});

it('does not clobber the binding when the current index is unreadable', async () => {
  const session = await fork();
  mark();
  const path = join(host.managed, 'state_5.sqlite');
  await rename(path, path + '.saved');
  await writeFile(path, 'invalid SQLite');
  await expect(pick()).rejects.toThrow();
  expect(bindings()).toEqual([{ id: session, thread: b, state: 'missing', title: 'Kept' }]);
  expect((await ledger.get(a))?.sessionId).toBe(session);
});

it.each(['different segment', 'same path, changed revision'])('offers a new source for the same thread: %s', async kind => {
  await fork();
  const path = kind === 'different segment' ? await record(host.source, a, 'second') : join(host.source, relative(a));
  if (kind.startsWith('same')) await appendFile(path, JSON.stringify({ type: 'event_msg', payload: {} }) + '\n');
  expect((await scanCodexTaskImport()).rows.map(row => row.id)).toEqual([a]);
});

it('rejects a same-name managed file belonging to another thread without overwriting it', async () => {
  await fork();
  await rm(file(a));
  await writeFile(file(a), await readFile(file(b)));
  await expect(pick()).rejects.toThrow();
  expect(await readFile(file(a))).toEqual(await readFile(file(b)));
  expect(bindings()).toHaveLength(1);
});

it('aborts a staged copy without claiming a new session or losing the existing journal entry', async () => {
  const session = await fork();
  await rm(file(a));
  host.interrupt = true;
  await expect(pick()).rejects.toThrow();
  await expect(readFile(file(a))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await ledger.get(a))?.sessionId).toBe(session);
  expect(bindings()).toHaveLength(1);
});

it('a same-name file under a different directory cannot stand in for the managed segment', async () => {
  await fork();
  const other = join(host.managed, 'sessions', 'different', relative(a).split('/').at(-1)!);
  await mkdir(dirname(other), { recursive: true });
  await rename(file(a), other);
  index(host.managed, a, other);
  expect((await scanCodexTaskImport()).rows.map(row => row.id)).toEqual([a]);
});

it('does not lose the owner when an interrupted repair is attempted again', async () => {
  const session = await fork();
  await rm(file(a));
  host.interrupt = true;
  await expect(pick()).rejects.toThrow();
  host.interrupt = false;
  expect((await pick()).sessionId).toBe(session);
  expect(bindings()).toHaveLength(1);
});

it.each(['EIO', 'EACCES'])('a transient managed index error (%s) cannot move a live binding', async code => {
  const session = await fork();
  mark();
  const before = await ledger.get(a);
  host.indexFailure = code;
  await expect(pick()).rejects.toThrow();
  expect(bindings()).toEqual([{ id: session, thread: b, state: 'missing', title: 'Kept' }]);
  expect(await ledger.get(a)).toEqual(before);
  host.indexFailure = '';
  expect((await scanCodexTaskImport()).rows).toEqual([]);
});

it('uses the Settings revision for the real history entry and keeps the two paths distinct', async () => {
  const original = join(host.source, relative(a));
  const indexed = (await scanCodexTaskImport()).rows[0]!;
  await fork();
  expect((await ledger.get(a))?.revision).toBe(indexed.revision);
  expect((await scanCodexTaskImport()).rows).toEqual([]);
  const selected = { engine: 'codex' as const, providerSessionId: a, title: 'preview', cwd: host.cwd, filePath: original, updatedAt: 0, sizeBytes: 0 };
  const other = { ...selected, filePath: await record(host.source, a, 'second') };
  const claims = await codexImportIdentities([selected, other], new AbortController().signal);
  expect(claims.get(other)?.imported).toBe(false);
  await expect(pick(original)).rejects.toThrow('codex-import-not-indexed:');
  expect(await readFile(file(a))).toEqual(await readFile(original));
});

it('does not reattach to a missing original if native preparation fails', async () => {
  const session = await fork();
  mark();
  await rm(file(b));
  host.failPrepare = true;
  await expect(pick()).rejects.toThrow();
  expect(bindings()).toEqual([{ id: session, thread: b, state: 'missing', title: 'Kept' }]);
});
