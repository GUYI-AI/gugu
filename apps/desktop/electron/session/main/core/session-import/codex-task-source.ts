import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { copyFile, lstat, mkdtemp, open, realpath, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createZstdDecompress } from 'node:zlib';
import Database from 'better-sqlite3';
import { verifyNativeHistoryPrefix } from '@gugu/session-plugins/agents/codex-history';
import type { CodexTaskHistoryFile, CodexTaskScan, CodexTaskSourceRow } from '@shared/core/session-import/codex-tasks';

export type CodexFileSelection = { id: string; filePath: string; cwd: string; title: string };
export type CodexTaskSelection = { ids: string[] } | CodexFileSelection | { files: CodexFileSelection[] };

export type ManagedHistoryCheck = { originalRoot: string; scope: 'existing-ancestors' | 'complete' };

type IndexedTask = { id: string; title: string; cwd: string; rollout_path: string; updated_at: number };
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A database path is not authority to read outside the source's live sessions tree. */
async function transcript(root: string, path: string, allowArchived = false, logicalRoot = root) {
  const allowed = (part: string) => !isAbsolute(part) && ['sessions', ...(allowArchived ? ['archived_sessions'] : [])].includes(part.split(sep)[0]) && !part.split(sep).includes('..');
  const rel = [relative(root, resolve(root, path)), relative(resolve(logicalRoot), resolve(logicalRoot, path))].find(allowed);
  if (!rel) throw new Error('Invalid rollout path');
  if (!rel.endsWith('.jsonl') && !rel.endsWith('.jsonl.zst')) throw new Error('Unsupported rollout format');
  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error('Linked rollout path');
  }
  const before = await lstat(current);
  if (!before.isFile()) throw new Error('Invalid rollout file');
  return { path: current, relativePath: rel.split(sep).join('/'), before };
}

/** Read only the first LF-framed record; never materialize a large conversation in the UI process. */
async function sessionMeta(file: Awaited<ReturnType<typeof transcript>>) {
  const input = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const opened = await input.stat();
  if (opened.ino !== file.before.ino || opened.dev !== file.before.dev) { await input.close(); throw new Error('Rollout changed'); }
  const source = input.createReadStream({ autoClose: false, highWaterMark: 64 * 1024 });
  const decoder = file.path.endsWith('.zst') ? createZstdDecompress() : undefined;
  const stream: AsyncIterable<Buffer> = decoder ? source.pipe(decoder) : source;
  if (decoder) source.on('error', error => decoder.destroy(error));
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const end = bytes.indexOf(10);
      const part = end < 0 ? bytes : bytes.subarray(0, end);
      length += part.length;
      if (length > 2 * 1024 * 1024) throw new Error('Rollout header is too large');
      chunks.push(part);
      if (end >= 0) break;
    }
    const entry = JSON.parse(Buffer.concat(chunks, length).toString('utf8')) as {
      type?: unknown; payload?: { id?: unknown; cwd?: unknown; source?: unknown; parent_thread_id?: unknown; history_mode?: unknown; history_base?: unknown };
    };
    if (entry.type !== 'session_meta' || typeof entry.payload?.id !== 'string' || !uuid.test(entry.payload.id) || typeof entry.payload.cwd !== 'string'
      || !entry.payload.cwd.trim() || entry.payload.parent_thread_id) throw new Error('Invalid session metadata');
    const base = entry.payload.history_base as CodexTaskHistoryFile['historyBase'];
    if (base && (!uuid.test(base.thread_id) || !Number.isSafeInteger(base.end_ordinal_exclusive) || base.end_ordinal_exclusive < 0
      || !Number.isSafeInteger(base.end_byte_offset) || base.end_byte_offset < 0 || entry.payload.history_mode !== 'paginated')) throw new Error('Invalid history lineage');
    return { id: entry.payload.id, cwd: entry.payload.cwd, historyBase: base ?? null, historyMode: entry.payload.history_mode };
  } finally {
    source.destroy(); decoder?.destroy();
    await input.close();
  }
}

/** Native history_base addresses immutable rollout IDs, which can differ from stable session IDs. */
async function indexCodexRollouts(root: string): Promise<Map<string, string[]>> {
  const index = new Map<string, string[]>();
  const visit = async (path: string): Promise<void> => {
    let stat: Stats;
    try { stat = await lstat(join(root, path)); } catch (error) { if (missing(error)) return; throw error; }
    if (stat.isSymbolicLink()) return;
    if (!stat.isDirectory()) return;
    for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
      const child = `${path}/${entry.name}`;
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile()) {
        const id = entry.name.match(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i)?.[1]?.toLowerCase();
        if (id) index.set(id, [...(index.get(id) ?? []), child]);
      }
    }
  };
  await visit('sessions'); await visit('archived_sessions');
  return index;
}

/** Resolve history_base by rollout ID across both trees. An ambiguous choice is never a missing file to copy. */
function ancestorSelector(root: string) {
  let index: Promise<Map<string, string[]>> | undefined;
  return async (rolloutId: string) => {
    const candidates = (await (index ??= indexCodexRollouts(root))).get(rolloutId.toLowerCase()) ?? [];
    const plain = candidates.filter(path => path.endsWith('.jsonl'));
    const available = plain.length ? plain : candidates;
    if (available.length > 1) throw Object.assign(new Error('Ambiguous ancestor rollout'), { code: 'HISTORY_DEPENDENCY' });
    return available[0];
  };
}

/** A closed WAL database may need sidecars even for a read-only connection.
 * Read that case in a disposable directory, never create sidecars in the source.
 * A live WAL remains SQLite's authority; never ignore it with immutable=1. */
async function readSessionIndex(path: string, managedIds?: string[]): Promise<IndexedTask[]> {
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink()) throw new Error('Invalid source index');
  const hasWal = async () => {
    try { await lstat(`${path}-wal`); return true; }
    catch (error) { if (missing(error)) return false; throw error; }
  };
  const input = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const header = Buffer.alloc(20);
  try { await input.read(header, 0, header.length, 0); } finally { await input.close(); }
  let temporary: string | undefined;
  let database: Database.Database | undefined;
  try {
    let readable = path;
    if (header[18] === 2 && header[19] === 2 && !await hasWal()) {
      temporary = await mkdtemp(join(tmpdir(), 'codex-task-index-'));
      readable = join(temporary, 'state_5.sqlite');
      await copyFile(path, readable);
      const after = await lstat(path);
      if (!after.isFile() || after.isSymbolicLink() || before.ino !== after.ino || before.dev !== after.dev
        || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || await hasWal()) {
        throw new Error('Source index changed during snapshot');
      }
    }
    database = new Database(readable, { readonly: true, fileMustExist: true });
    database.pragma('query_only = ON');
    // A provider fork can be a live thread with a null thread_source. The user-task filter only applies to discovery.
    if (managedIds) {
      const query = database.prepare('SELECT id, title, cwd, rollout_path, updated_at FROM threads WHERE id = ?');
      return managedIds.flatMap(id => query.all(id) as IndexedTask[]);
    }
    return database.prepare("SELECT id, title, cwd, rollout_path, updated_at FROM threads WHERE thread_source = 'user' AND archived = 0 ORDER BY updated_at DESC, id").all() as IndexedTask[];
  } finally {
    database?.close();
    if (temporary) await rm(temporary, { recursive: true, force: true });
  }
}

/** Child-only, read-only SQLite metadata scan. No source backfill or private-table mutation. */
export async function scanCodexTasks(sourceRoot: string, selection?: CodexTaskSelection): Promise<CodexTaskScan> {
  const result: CodexTaskScan = { status: 'ready', indexed: 0, missing: 0, invalid: 0, blocked: [], rows: [] };
  let root: string;
  try { root = await realpath(sourceRoot); }
  catch (error) { if (missing(error)) return { ...result, status: 'unavailable', reason: 'missing-index' }; throw error; }
  // Every entry point reads the same native metadata, including title and updated_at.
  // A preview selects an exact indexed file; it never supplies revision inputs.
  const picks = selection && !('ids' in selection) ? ('files' in selection ? selection.files : [selection]) : undefined;
  let rows: IndexedTask[];
  try {
    rows = await readSessionIndex(join(root, 'state_5.sqlite'), selection && 'ids' in selection ? selection.ids : undefined);
  } catch (error) {
    return { ...result, status: 'unavailable', reason: missing(error) ? 'missing-index' : 'unsupported-index' };
  }
  const wanted = picks && new Map(picks.map(item => [resolve(item.filePath), item]));
  if (picks) {
    const ids = new Set(picks.map(item => item.id));
    rows = rows.filter(row => ids.has(row.id));
  }
  result.indexed = rows.length;
  const ancestor = ancestorSelector(root);
  const snapshots = new Map<string, Promise<{ file: Awaited<ReturnType<typeof transcript>>; meta: Awaited<ReturnType<typeof sessionMeta>> }>>();
  const snapshot = (path: string) => {
    let result = snapshots.get(path);
    if (!result) { result = (async () => { const file = await transcript(root, path, true); return { file, meta: await sessionMeta(file) }; })(); snapshots.set(path, result); }
    return result;
  };
  for (const row of rows) {
    const title = String(row.title ?? '').slice(0, 1000);
    if (!uuid.test(row.id) || typeof row.rollout_path !== 'string') { result.invalid++; result.blocked.push({ id: String(row.id), title, reason: 'invalid-history' }); continue; }
    try {
      let file: Awaited<ReturnType<typeof transcript>>;
      try { file = await transcript(root, row.rollout_path, false, sourceRoot); }
      catch (error) {
        if (!missing(error) || row.rollout_path.endsWith('.zst')) throw error;
        file = await transcript(root, `${row.rollout_path}.zst`, false, sourceRoot);
      }
      if (wanted) {
        const pick = wanted.get(file.path) ?? wanted.get(resolve(sourceRoot, file.relativePath));
        if (!pick || pick.id !== row.id || pick.cwd !== row.cwd) continue;
      }
      const meta = await sessionMeta(file);
      if (meta.id !== row.id || meta.cwd !== row.cwd) throw new Error('Index and rollout disagree');
      const files: CodexTaskHistoryFile[] = [];
      const revisions: unknown[] = [];
      const seen = new Set<string>();
      let current = { file, meta };
      for (;;) {
        if (seen.has(current.file.relativePath)) throw new Error('Cyclic history lineage');
        seen.add(current.file.relativePath);
        files.push({ relativePath: current.file.relativePath, nativeId: current.meta.id, cwd: current.meta.cwd,
          sizeBytes: current.file.before.size, historyBase: current.meta.historyBase });
        revisions.push([current.file.relativePath, current.file.before.size, current.file.before.mtimeMs, current.file.before.ino, current.meta]);
        const base = current.meta.historyBase;
        if (!base) break;
        const path = await ancestor(base.thread_id);
        if (!path) throw Object.assign(new Error('Missing ancestor rollout'), { code: 'HISTORY_DEPENDENCY' });
        try { current = await snapshot(path); }
        catch (error) {
          if (missing(error)) throw Object.assign(new Error('Missing ancestor rollout'), { code: 'HISTORY_DEPENDENCY' });
          throw error;
        }
        if (current.meta.historyMode !== 'paginated') throw new Error('Invalid ancestor history mode');
        if (current.file.path.endsWith('.jsonl') && current.file.before.size < base.end_byte_offset) throw new Error('Truncated ancestor history');
      }
      const metadata = { id: row.id, title, cwd: meta.cwd,
        relativePath: file.relativePath, updatedAt: Number(row.updated_at) * 1000, sizeBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0), files };
      const revision = createHash('sha256').update(JSON.stringify([metadata, revisions])).digest('hex');
      result.rows.push({ ...metadata, revision } satisfies CodexTaskSourceRow);
    } catch (error) {
      if (missing(error)) { result.missing++; result.blocked.push({ id: row.id, title, reason: 'missing-original' }); }
      else { result.invalid++; result.blocked.push({ id: row.id, title, reason: (error as NodeJS.ErrnoException).code === 'HISTORY_DEPENDENCY' ? 'missing-history' : 'invalid-history' }); }
    }
  }
  return result;
}

async function verifyHistoryFile(root: string, path: string, expected: CodexTaskHistoryFile, check?: ManagedHistoryCheck, signal?: AbortSignal) {
  const file = await transcript(root, path, true);
  const meta = await sessionMeta(file);
  signal?.throwIfAborted();
  if (meta.id !== expected.nativeId || meta.cwd !== expected.cwd || JSON.stringify(meta.historyBase) !== JSON.stringify(expected.historyBase)) throw new Error('Copied rollout metadata does not match');
  if (check) {
    const source = await transcript(check.originalRoot, expected.relativePath, true);
    if (source.before.size !== expected.sizeBytes) throw new Error('Original changed');
    await verifyNativeHistoryPrefix(source.path, file.path, signal);
  }
}

/**
 * A bad stage aborts publication. A preserved managed file may contain later turns, but it must
 * contain every original byte, including the ancestry. Return conflicts only to their own tasks.
 */
export async function verifyCodexTaskFiles(root: string, rows: CodexTaskSourceRow[], signal?: AbortSignal, check?: ManagedHistoryCheck) {
  signal?.throwIfAborted();
  const canonical = await realpath(root);
  const ancestor = ancestorSelector(canonical);
  const managed = check && { ...check, originalRoot: await realpath(check.originalRoot) };
  const conflicts: string[] = [];
  for (const row of rows) {
    signal?.throwIfAborted();
    const [primary, ...parents] = row.files;
    if (!primary || primary.relativePath !== row.relativePath || primary.nativeId !== row.id || primary.cwd !== row.cwd) throw new Error('Copied rollout metadata does not match');
    try {
      const preflight = check?.scope === 'existing-ancestors';
      if (!preflight) await verifyHistoryFile(canonical, row.relativePath, primary, managed, signal);
      let base = primary.historyBase;
      for (const expected of parents) {
        signal?.throwIfAborted();
        if (!base) throw new Error('Unexpected ancestor rollout');
        const path = await ancestor(base.thread_id);
        if (path) await verifyHistoryFile(canonical, path, expected, managed, signal);
        else if (!preflight) throw new Error('Missing ancestor rollout');
        base = expected.historyBase;
      }
      if (base) throw new Error('Incomplete rollout history');
    } catch (error) {
      signal?.throwIfAborted();
      if (!check) throw error;
      conflicts.push(row.id);
    }
  }
  return conflicts;
}
