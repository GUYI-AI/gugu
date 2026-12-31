import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import { join, dirname } from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile, appendFile, realpath, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { zstdCompressSync } from 'node:zlib';
import type { CreateSessionParams } from '@shared/core/sessions/create-session';
import { readBoundedLocalSessionPreview } from '../../../../sessionpage/local-session-preview';
import { scanCodexTasks, verifyCodexTaskFiles } from './codex-task-source';
import { listSessionHistory } from '../session-history/list-session-history';
import { importLocalSession } from './import-local-session';
import { importCodexTasks, scanCodexTaskImport } from './codex-tasks';
import { KV } from '@main/db/kv';
import { codexImportIdentities } from './codex-import-identity';

const host = vi.hoisted(() => ({
  emit: vi.fn(), checks: vi.fn(),
  onStage: undefined as (() => Promise<void>) | undefined,
  onPublication: undefined as (() => Promise<void>) | undefined,
  fixture: undefined as Awaited<ReturnType<typeof openFixture>> | undefined,
  source: '', managed: '', cwd: '', indexFailure: '', failPrepare: false, interrupt: false,
  running: [] as { sessionId: string; parentId: string | null }[], engine: 'gone' as 'owned' | 'detached' | 'gone',
}));
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => ({ running: () => host.running }) }));
vi.mock('@main/core/sessions/session-process', () => ({ sessionEngine: async () => host.engine }));
vi.mock('./claude-history', () => ({ managedClaudeRecord: vi.fn() }));
vi.mock('@main/db/client', () => ({ get db() { return host.fixture!.db; } }));
vi.mock('@main/app/app-scope', () => ({ appScope: { add: vi.fn() } }));
vi.mock('@main/utils/userEnv', () => ({ loginShellEnv: () => ({ CODEX_HOME: host.source }) }));
vi.mock('@main/lib/events', () => ({ events: { emit: host.emit } }));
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
vi.mock('../session-history/local-session-group', () => ({ localGroupsOf: async () => () => ({ key: host.cwd, label: 'Test' }) }));
vi.mock('./host-source', () => ({ hasLocalSessionSource: () => true, getLocalSessionSource: () => ({
  list: async () => ({
    rows: (await scanCodexTasks(host.source)).rows.map(row => ({
      engine: 'codex', providerSessionId: row.id, title: row.title, cwd: row.cwd,
      filePath: join(host.source, row.relativePath), updatedAt: row.updatedAt, sizeBytes: row.sizeBytes,
    })),
  }),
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
    if (args[3]?.scope === 'complete' && host.onPublication) {
      const write = host.onPublication;
      host.onPublication = undefined;
      await write();
    }
    if (args[3]?.scope === 'complete') host.checks();
    const verified = await verifyCodexTaskFiles(...args);
    if (!args[3]) await host.onStage?.();
    if (host.interrupt && args[0] !== host.managed) throw new Error('Interrupted while validating staged history');
    return verified;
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
const c = '00000000-0000-4000-8000-000000000003';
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
  host.onStage = host.onPublication = undefined;
  host.emit.mockClear();
  host.interrupt = host.failPrepare = false;
  host.running = [];
  host.engine = 'gone';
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
  expect((await listSessionHistory({ status: 'not-imported', source: 'codex' })).rows).toEqual([]);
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

const message = (text: string) => JSON.stringify({
  type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
}) + '\n';

it.each(['manual', 'automatic', 'mixed batch'])('opens the moved session for a task continued since, copies untouched (%s)', async mode => {
  const session = await fork();
  const original = join(host.source, relative(a));
  const snapshots = await Promise.all([readFile(file(a)), readFile(file(b))]);
  await appendFile(original, message('Only in the external continuation'));
  const [row] = (await scanCodexTaskImport()).rows;
  expect(row.id).toBe(a);
  if (mode === 'manual') {
    expect(await pick()).toMatchObject({ sessionId: session, alreadyImported: true });
  } else {
    if (mode === 'mixed batch') {
      await record(host.source, c);
      await appendFile(file(a), message('Only in the managed continuation!'));
      snapshots[0] = await readFile(file(a));
    }
    const result = await importCodexTasks(mode === 'mixed batch' ? (await scanCodexTaskImport()).rows : [{ ...row, automatic: true }]);
    expect(result.items).toContainEqual(expect.objectContaining({ id: a, status: 'imported', sessionId: session }));
  }
  expect(await readFile(original, 'utf8')).toContain('Only in the external continuation');
  expect(await Promise.all([readFile(file(a)), readFile(file(b))])).toEqual(snapshots);
  expect(bindings()).toContainEqual({ id: session, thread: b, state: null, title: 'Kept' });
  expect((await scanCodexTaskImport()).rows).toEqual([]);
});

const nativeTurn = () => appendFile(join(host.source, relative(a)), message('Only in the external continuation'));
const copies = () => Promise.all([readFile(file(a), 'utf8'), readFile(join(host.source, relative(a)), 'utf8')]);

it('opens the session again after the task was continued in Codex', async () => {
  const first = await pick();
  await nativeTurn();
  expect(await pick()).toMatchObject({ sessionId: first.sessionId, alreadyImported: true });
  const [managed, original] = await copies();
  expect(managed).toBe(original);
  expect(bindings()).toHaveLength(1);
});

it.each(['one task', 'a batch'])('finishes an import that stopped after copying, with the task continued since (%s)', async mode => {
  await record(host.managed, a);
  await nativeTurn();
  if (mode === 'one task') await pick();
  else expect((await importCodexTasks((await scanCodexTaskImport()).rows)).items).toMatchObject([{ id: a, status: 'imported' }]);
  const [managed, original] = await copies();
  expect(managed).toBe(original);
  expect(bindings()).toHaveLength(1);
});

it.each(['chat', 'terminal', 'detached terminal'])('leaves the copy of a running agent alone (%s)', async leg => {
  const first = await pick();
  await nativeTurn();
  if (leg === 'chat') host.running = [{ sessionId: first.sessionId, parentId: null }];
  else host.engine = leg === 'terminal' ? 'owned' : 'detached';
  const [before] = await copies();
  const claimed = await ledger.get(a);
  expect(await pick()).toMatchObject({ sessionId: first.sessionId, alreadyImported: true });
  expect((await copies())[0]).toBe(before);
  // Held back, not taken: the task is still offered, and a batch does not count it as already imported.
  expect(await ledger.get(a)).toEqual(claimed);
  expect((await scanCodexTaskImport()).rows.map(row => row.id)).toEqual([a]);
  // Once its engine is gone, the next open brings the copy up to date.
  host.running = [];
  host.engine = 'gone';
  await pick();
  const [managed, original] = await copies();
  expect(managed).toBe(original);
});

it.each(['archived_sessions', 'sessions/moved'])('refuses a copy that Gugu holds elsewhere instead of leaving it behind (%s)', async dir => {
  await pick();
  const moved = join(host.managed, dir, relative(a).split('/').at(-1)!);
  await mkdir(dirname(moved), { recursive: true });
  await rename(file(a), moved);
  index(host.managed, a, moved);
  await nativeTurn();
  const claimed = await ledger.get(a);
  const before = await readFile(moved, 'utf8');
  await expect(pick()).rejects.toThrow('codex-import-history-conflict:');
  expect(await readFile(moved, 'utf8')).toBe(before);
  await expect(readFile(file(a))).rejects.toThrow();
  expect(await ledger.get(a)).toEqual(claimed);
});

it('opens a task continued both in Gugu and in Codex with the Gugu copy kept', async () => {
  const first = await pick();
  await appendFile(file(a), message('Only in the managed continuation'));
  await nativeTurn();
  const [before] = await copies();
  expect(await pick()).toMatchObject({ sessionId: first.sessionId, alreadyImported: true });
  expect((await copies())[0]).toBe(before);
});

it('does not extend a task built on an ancestor that differs', async () => {
  const parent = await record(host.source, b, 'first', null);
  const source = join(host.source, relative(a));
  const [meta, ...body] = (await readFile(source, 'utf8')).split('\n');
  const header = JSON.parse(meta);
  header.payload.history_base = { thread_id: b, end_ordinal_exclusive: 2, end_byte_offset: (await readFile(parent)).length };
  await writeFile(source, [JSON.stringify(header), ...body].join('\n'));
  await pick();
  await writeFile(file(b), (await readFile(file(b), 'utf8')).replace('Imported history', 'Another  history'));
  await appendFile(source, message('Only in the external continuation'));
  const [before] = await copies();
  await expect(pick()).rejects.toThrow('codex-import-history-conflict:');
  expect((await copies())[0]).toBe(before);
});

it('rejects matching headers with different ancestor bytes before claiming the primary', async () => {
  const parent = await record(host.source, b, 'first', null);
  const managed = await record(host.managed, b, 'first', null);
  const prior = (await readFile(managed, 'utf8')).replace('Imported history', 'Another  history');
  await writeFile(managed, prior);
  const source = join(host.source, relative(a));
  const [meta, ...body] = (await readFile(source, 'utf8')).split('\n');
  const header = JSON.parse(meta);
  header.payload.history_base = { thread_id: b, end_ordinal_exclusive: 2, end_byte_offset: (await readFile(parent)).length };
  await writeFile(source, [JSON.stringify(header), ...body].join('\n'));
  await expect.soft(pick()).rejects.toThrow('codex-import-history-conflict:');
  expect(await readFile(managed, 'utf8')).toBe(prior);
  expect(bindings()).toEqual([]);
  expect((await ledger.get(a))?.sessionId).toBeUndefined();
  expect((await scanCodexTaskImport()).rows.map(row => row.id)).toEqual([a]);
});

// Bound originals can need repair, but neither history view should offer a second import.
async function expectNoExternalCodexRows() {
  for (const status of [undefined, 'not-imported'] as const) {
    const page = await listSessionHistory({ source: 'codex', status });
    expect(page.rows).toEqual([]);
    expect(page.countsBySource.codex).toBe(0);
  }
}

it.each(['single', 'batch', 'compressed source', 'after staging', 'after publication'])('keeps a fork repair visible after an equal-length ancestor conflict (%s)', async mode => {
  const p = '00000000-0000-4000-8000-000000000004';
  const parent = await record(host.source, p, 'first', null);
  const original = join(host.source, relative(a));
  const [meta, ...body] = (await readFile(original, 'utf8')).split('\n');
  const header = JSON.parse(meta);
  header.payload.history_base = { thread_id: p, end_ordinal_exclusive: 2, end_byte_offset: (await readFile(parent)).length };
  await writeFile(original, [JSON.stringify(header), ...body].join('\n'));

  const text = await readFile(parent, 'utf8');
  const preserved = text.replace('Imported history', 'Another  history');
  expect(Buffer.byteLength(preserved)).toBe(Buffer.byteLength(text));
  if (mode === 'compressed source') {
    await writeFile(parent + '.zst', zstdCompressSync(text));
    await rm(parent);
  }
  const session = await fork();
  const before = await ledger.get(a);
  const stamp = () => sql().prepare('SELECT updated_at FROM kv WHERE key=?').get('codex-task-import:' + a);
  const committedAt = stamp();
  const current = await readFile(file(b));
  await rm(file(a));
  if (mode === 'compressed source') await rm(file(p) + '.zst');
  const replace = () => writeFile(file(p), preserved);
  if (mode === 'after staging') host.onStage = replace;
  else if (mode === 'after publication') host.onPublication = async () => {
    expect(await readFile(file(a))).toEqual(await readFile(original));
    await replace();
  };
  else await replace();
  await record(host.source, c);
  const scan = await scanCodexTaskImport();
  const repair = scan.rows.find(row => row.id === a)!;
  expect(repair.revision).toBe(before?.revision);
  if (mode === 'single') await expect(pick()).rejects.toThrow('codex-import-history-conflict:');
  const result = await importCodexTasks(scan.rows.filter(row => mode !== 'single' || row.id === c));
  if (mode !== 'single') {
    expect.soft(result.items).toContainEqual({ id: a, status: 'failed', message: expect.stringContaining('codex-import-history-conflict:') });
  }
  expect(result.items).toContainEqual(expect.objectContaining({ id: c, status: 'imported' }));
  expect(await readFile(file(c))).toEqual(await readFile(join(host.source, relative(c))));
  expect(await ledger.get(a)).toEqual(before);
  expect.soft(stamp()).toEqual(committedAt);
  expect(bindings()).toContainEqual({ id: session, thread: b, state: null, title: 'Kept' });
  expect(await readFile(file(b))).toEqual(current);
  expect(await readFile(file(p), 'utf8')).toBe(preserved);
  expect.soft((await scanCodexTaskImport()).rows).toEqual([repair]);
  await expectNoExternalCodexRows();
  if (mode === 'after publication') expect(await readFile(file(a))).toEqual(await readFile(original));
  else await expect(readFile(file(a))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['unchanged', 'diverged'])('checks a committed claim without file identities after the first page (%s)', async mode => {
  await fork();
  const entry = (await ledger.get(a))!;
  const old = { state: entry.state, path: entry.path, revision: entry.revision, sessionId: entry.sessionId };
  await ledger.setOrThrow(a, old);
  await ledger.delOrThrow('files:' + a);
  if (mode === 'diverged') {
    const body = await readFile(file(a), 'utf8');
    await writeFile(file(a), body.replace('Imported history', 'Another  history'));
  }
  host.emit.mockClear();
  expect(await scanCodexTaskImport()).toMatchObject({ rows: [], pending: 1 });
  await vi.waitFor(() => expect(host.emit).toHaveBeenCalledWith(expect.objectContaining({ name: 'session-import:codex-claims-changed' }), undefined));
  expect(await scanCodexTaskImport()).toMatchObject({ pending: 0 });
  await vi.waitFor(async () => expect(await ledger.get('files:' + a)).toHaveProperty('files'));
  expect((await scanCodexTaskImport()).rows).toEqual([]);
});

it('releases failed background checks for an explicit retry without another automatic wait', async () => {
  const selected = (await scanCodexTaskImport()).rows[0];
  const { sessionId } = await pick();
  await ledger.delOrThrow('files:' + a);
  host.emit.mockClear();
  host.onPublication = async () => { throw new Error('Worker closed before replying'); };
  expect(await scanCodexTaskImport()).toMatchObject({ rows: [], pending: 1 });
  await vi.waitFor(() => expect(host.emit).toHaveBeenCalled());
  expect(await scanCodexTaskImport()).toMatchObject({ rows: [{ id: a }], pending: 0 });
  await expectNoExternalCodexRows();
  expect((await importCodexTasks([selected])).items).toMatchObject([{ id: a, status: 'existing', sessionId }]);
  expect(await scanCodexTaskImport()).toMatchObject({ rows: [], pending: 0 });
});

it('exposes only the failed batch and keeps verifying the remaining cold claims', async () => {
  for (let n = 2; n <= 17; n++) {
    await record(host.source, '00000000-0000-4000-8000-' + String(n).padStart(12, '0'));
  }
  const originals = (await scanCodexTaskImport()).rows;
  expect(originals).toHaveLength(17);
  const imported = await importCodexTasks(originals);
  expect(imported.items.every(item => item.status === 'imported')).toBe(true);
  for (const row of originals) await ledger.delOrThrow('files:' + row.id);
  host.emit.mockClear();
  host.onPublication = async () => { throw new Error('First worker exited before replying'); };
  expect(await scanCodexTaskImport()).toMatchObject({ rows: [], pending: 17 });
  await vi.waitFor(() => expect(host.emit).toHaveBeenCalled(), { timeout: 5000 });
  const after = await scanCodexTaskImport();
  expect(after.pending).toBe(0);
  expect(after.rows.map(row => row.id)).toEqual(originals.slice(0, 16).map(row => row.id));
  expect(after.rows.every(row => row.manualOnly)).toBe(true);
  expect(await ledger.get('files:' + originals[16].id)).toHaveProperty('files');
});

it('keeps the verified file identities until the selected file changes', async () => {
  await pick();
  host.checks.mockClear();
  expect((await scanCodexTaskImport()).rows).toEqual([]);
  expect((await listSessionHistory({ source: 'codex' })).rows).toEqual([]);
  expect(host.checks).not.toHaveBeenCalled();
  await appendFile(file(a), message('Valid managed continuation'));
  expect((await scanCodexTaskImport()).rows).toEqual([]);
  expect(host.checks).toHaveBeenCalledOnce();
  expect((await listSessionHistory({ source: 'codex' })).rows).toEqual([]);
  expect(host.checks).toHaveBeenCalledOnce();
});

it('requires a committed claim to hide a bound copy', async () => {
  const session = await pick();
  sql().prepare('DELETE FROM kv WHERE key=?').run('codex-task-import:' + a);
  expect((await scanCodexTaskImport()).rows.map(row => row.id)).toEqual([a]);
  expect((await pick()).sessionId).toBe(session.sessionId);
  expect((await scanCodexTaskImport()).rows).toEqual([]);
});

it('accepts the whole source as a prefix without dropping a managed continuation', async () => {
  await fork();
  const original = join(host.source, relative(a));
  await appendFile(original, message('Shared turn'));
  const body = (await readFile(original, 'utf8')) + message('Managed continuation');
  await writeFile(file(a), body);
  const [row] = (await scanCodexTaskImport()).rows;
  await pick();
  expect((await ledger.get(a))?.revision).toBe(row.revision);
  expect(await readFile(file(a), 'utf8')).toBe(body);
  expect((await scanCodexTaskImport()).rows).toEqual([]);
});

it('does not reattach or clear missing for a fork whose file survives a missing index row', async () => {
  const session = await fork();
  mark();
  const before = await ledger.get(a);
  const db = new Database(join(host.managed, 'state_5.sqlite'));
  try { db.prepare('DELETE FROM threads WHERE id=?').run(b); }
  finally { db.close(); }
  expect(await readFile(file(b), 'utf8')).toContain(b);
  await expect.soft(pick()).rejects.toThrow('codex-import-index-unreadable:');
  expect(bindings()).toEqual([{ id: session, thread: b, state: 'missing', title: 'Kept' }]);
  expect(await ledger.get(a)).toEqual(before);
});

it.each(['Settings', 'History', 'batch'])('isolates a missing managed ancestor from a healthy task in %s', async entry => {
  await fork();
  const before = await ledger.get(a);
  await record(host.source, c);
  const [meta, ...body] = (await readFile(file(a), 'utf8')).split('\n');
  const header = JSON.parse(meta);
  header.payload.history_base = { thread_id: '00000000-0000-4000-8000-000000000004', end_ordinal_exclusive: 1, end_byte_offset: 1 };
  await writeFile(file(a), [JSON.stringify(header), ...body].join('\n'));
  expect((await scanCodexTasks(host.managed, { ids: [a] })).blocked).toMatchObject([{ id: a, reason: 'missing-history' }]);
  if (entry === 'History') {
    const page = await listSessionHistory({ source: 'codex' });
    expect(page.rows.map(row => row.providerSessionId)).toContain(c);
    expect(page.local?.codexUnavailable).toBeFalsy();
  } else if (entry === 'Settings') {
    const scan = await scanCodexTaskImport();
    expect(scan.rows.map(row => row.id)).toEqual([c]);
    expect(scan.blocked).toMatchObject([{ id: a, reason: 'missing-history' }]);
  } else {
    const result = await importCodexTasks((await scanCodexTasks(host.source)).rows);
    expect(result.items).toContainEqual(expect.objectContaining({ id: a, status: 'failed' }));
    expect(result.items).toContainEqual(expect.objectContaining({ id: c, status: 'imported' }));
    expect(await readFile(file(c))).toEqual(await readFile(join(host.source, relative(c))));
  }
  expect(await ledger.get(a)).toEqual(before);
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
  expect(claims.get(other)?.verification).toBe('available');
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
