import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { copyFile, lstat, mkdtemp, open, realpath, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createZstdDecompress } from 'node:zlib';
import Database from 'better-sqlite3';
import { plainCodexPath } from '@gugu/core/local/codex-rollout-path';
import { verifyNativeHistoryPrefix } from '@gugu/session-plugins/agents/codex-history';
import { sameRolloutSegment, type CodexTaskHistoryFile, type CodexTaskScan, type CodexTaskSourceRow } from '@shared/core/session-import/codex-tasks';

export type CodexFileSelection = { id: string; filePath: string; cwd: string; title: string };
export type CodexTaskSelection = { ids: string[] } | CodexFileSelection | { files: CodexFileSelection[] };

/** `extends`: the plan found an earlier part of the original here, to be replaced by the whole of it. */
export type SelectedRollout = { relativePath: string; stamp?: string; source?: string; extends?: true };
export type HistorySelection = Record<string, SelectedRollout[]>;
export type ManagedHistoryCheck = { originalRoot: string } & (
  | { scope: 'plan' }
  | { scope: 'complete'; selected: HistorySelection }
);
export type HistoryVerification = { conflicts: string[]; selected: HistorySelection };

function stamp(stat: Stats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':');
}

type IndexedTask = { name?: string; id: string; title: string; cwd: string; rollout_path: string; updated_at: number };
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
  const source = input.createReadStream({ autoClose: false, highWaterMark: 8 * 1024 });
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

/** One snapshot resolves the indexed primary and each immutable history_base ID. */
function rolloutSelector(root: string, logicalRoot = root) {
  let index: Promise<Map<string, string[]>> | undefined;
  const byId = new Map<string, Promise<Rollout | undefined>>();
  async function ancestor(rolloutId: string) {
    const candidates = (await (index ??= indexCodexRollouts(root))).get(rolloutId) ?? [];
    const plain = candidates.filter(path => path.endsWith('.jsonl'));
    const available = plain.length ? plain : candidates;
    if (available.length > 1) throw Object.assign(new Error('Ambiguous ancestor rollout'), { code: 'HISTORY_DEPENDENCY' });
    return available.length ? transcript(root, available[0], true) : undefined;
  }
  return async (key: { path: string } | { rolloutId: string }) => {
    if ('rolloutId' in key) {
      const id = key.rolloutId.toLowerCase();
      if (!byId.has(id)) byId.set(id, ancestor(id));
      return byId.get(id)!;
    }
    try { return await transcript(root, key.path, false, logicalRoot); }
    catch (error) {
      if (!missing(error)) throw error;
      if (key.path.endsWith('.zst')) return undefined;
    }
    try { return await transcript(root, key.path + '.zst', false, logicalRoot); }
    catch (error) { if (!missing(error)) throw error; }
  };
}
type Rollout = Awaited<ReturnType<typeof transcript>>;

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
  const plain = (rows: IndexedTask[]) => rows.map(row => ({ ...row, cwd: plainCodexPath(row.cwd), rollout_path: plainCodexPath(row.rollout_path) }));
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
    const columns = database.pragma('table_info(threads)') as { name: string }[];
    const title = columns.some(column => column.name === 'name') ? 'title, name' : 'title';
    const select = `SELECT id, ${title}, cwd, rollout_path, updated_at FROM threads`;
    if (managedIds) {
      const query = database.prepare(`${select} WHERE id = ?`);
      return plain(managedIds.flatMap(id => query.all(id) as IndexedTask[]));
    }
    return plain(database.prepare(`${select} WHERE thread_source = 'user' AND archived = 0 ORDER BY updated_at DESC, id`).all() as IndexedTask[]);
  } finally {
    database?.close();
    if (temporary) await rm(temporary, { recursive: true, force: true });
  }
}

/** Child-only, read-only SQLite metadata scan. No source backfill or private-table mutation. */
export async function scanCodexTasks(sourceRoot: string, selection?: CodexTaskSelection): Promise<CodexTaskScan> {
  const result: CodexTaskScan = { status: 'ready', pending: 0, indexed: 0, missing: 0, invalid: 0, blocked: [], rows: [] };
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
  const select = rolloutSelector(root, sourceRoot);
  const snapshots = new Map<string, ReturnType<typeof sessionMeta>>();
  const readRow = async (row: IndexedTask): Promise<CodexTaskSourceRow | CodexTaskScan['blocked'][number] | undefined> => {
    const title = String(row.title ?? '').slice(0, 1000);
    if (!uuid.test(row.id) || typeof row.rollout_path !== 'string') return { id: String(row.id), title, reason: 'invalid-history' };
    try {
      const file = await select({ path: row.rollout_path });
      if (!file) throw Object.assign(new Error('Missing primary rollout'), { code: 'ENOENT' });
      if (wanted) {
        const pick = wanted.get(file.path) ?? wanted.get(resolve(sourceRoot, file.relativePath));
        if (!pick || pick.id !== row.id || plainCodexPath(pick.cwd) !== row.cwd) return;
      }
      const meta = await sessionMeta(file);
      if (meta.id !== row.id || plainCodexPath(meta.cwd) !== row.cwd) throw new Error('Index and rollout disagree');
      const files: CodexTaskHistoryFile[] = [];
      const revisions: unknown[] = [];
      const stamps: string[] = [];
      const seen = new Set<string>();
      let current = { file, meta };
      for (;;) {
        if (seen.has(current.file.relativePath)) throw new Error('Cyclic history lineage');
        seen.add(current.file.relativePath);
        files.push({ relativePath: current.file.relativePath, nativeId: current.meta.id, cwd: current.meta.cwd,
          sizeBytes: current.file.before.size, historyBase: current.meta.historyBase });
        stamps.push(stamp(current.file.before));
        revisions.push([current.file.relativePath, current.file.before.size, current.file.before.mtimeMs, current.file.before.ino, current.meta]);
        const base = current.meta.historyBase;
        if (!base) break;
        try {
          const parent = await select({ rolloutId: base.thread_id });
          if (!parent) throw Object.assign(new Error('Missing ancestor rollout'), { code: 'HISTORY_DEPENDENCY' });
          if (!snapshots.has(parent.path)) snapshots.set(parent.path, sessionMeta(parent));
          current = { file: parent, meta: await snapshots.get(parent.path)! };
        }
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
      // Keep the released revision byte-for-byte stable.
      files.forEach((file, i) => { file.stamp = stamps[i]; });
      const name = row.name?.trim();
      return { ...metadata, revision, ...(name && { title: name, named: true }) };
    } catch (error) {
      if (missing(error)) return { id: row.id, title, reason: 'missing-original' };
      const dependency = (error as NodeJS.ErrnoException).code === 'HISTORY_DEPENDENCY';
      return { id: row.id, title, reason: dependency ? 'missing-history' : 'invalid-history' };
    }
  };
  // Bound simultaneous header reads and keep SQLite order, independent of disk latency.
  const batch = 8;
  for (let offset = 0; offset < rows.length; offset += batch) {
    for (const row of await Promise.all(rows.slice(offset, offset + batch).map(readRow))) {
      if (!row) continue;
      if ('files' in row) result.rows.push(row);
      else {
        result.blocked.push(row);
        if (row.reason === 'missing-original') result.missing++;
        else result.invalid++;
      }
    }
  }
  return result;
}

async function planRollouts(root: string, rows: CodexTaskSourceRow[]) {
  const path = join(root, 'state_5.sqlite');
  const available = await lstat(path).catch(error => { if (!missing(error)) throw error; });
  const indexed = available ? await readSessionIndex(path, rows.map(row => row.id)) : [];
  const paths = new Map(indexed.map(row => [row.id, row.rollout_path]));
  const select = rolloutSelector(root);
  return async (row: CodexTaskSourceRow, i: number) => {
    const original = row.files[i];
    const current = i === 0
      ? await select({ path: paths.get(row.id) ?? row.relativePath })
      : await select({ rolloutId: row.files[i - 1].historyBase!.thread_id });
    if (current && !i && !sameRolloutSegment(original.relativePath, current.relativePath)) throw new Error('Different managed segment');
    return { relativePath: current?.relativePath ?? original.relativePath, current };
  };
}

/** `ancestor`: history the task is built on. Its copy must hold the original, or the two would be spliced. The task's own
 *  file may differ: Gugu then keeps what it has. */
async function verifyHistoryFile(file: Rollout, expected: CodexTaskHistoryFile, original: string | undefined, prior: SelectedRollout | undefined, ancestor: boolean, signal?: AbortSignal) {
  const identity = stamp(file.before);
  const result = { relativePath: file.relativePath, stamp: identity, source: expected.stamp };
  if (prior?.stamp === identity && prior.source === expected.stamp) return result;
  const meta = await sessionMeta(file);
  signal?.throwIfAborted();
  if (meta.id !== expected.nativeId || meta.cwd !== expected.cwd || JSON.stringify(meta.historyBase) !== JSON.stringify(expected.historyBase)) throw new Error('Copied rollout metadata does not match');
  if (original) {
    const source = await transcript(original, expected.relativePath, true);
    if (stamp(source.before) !== expected.stamp) throw new Error('Original changed');
    if (ancestor) await verifyNativeHistoryPrefix(source.path, file.path, signal);
    if (stamp(await lstat(file.path)) !== identity) throw new Error('Managed history changed');
  }
  return result;
}

/** Codex only appends to a plain rollout, so a shorter copy that starts the original can be brought up to it. */
async function isEarlierCopy(copy: Rollout, expected: CodexTaskHistoryFile, original: string, signal?: AbortSignal) {
  // Both plain: then the copy also sits under the original's path, which is where publication writes.
  if (!copy.relativePath.endsWith('.jsonl') || !expected.relativePath.endsWith('.jsonl')) return false;
  const source = await transcript(original, expected.relativePath, true);
  return copy.before.size < source.before.size
    && verifyNativeHistoryPrefix(copy.path, source.path, signal).then(() => true, () => false);
}

/** Stage checks exact staged files. The plan selects destinations once. All later checks consume those destinations. */
export async function verifyCodexTaskFiles(root: string, rows: CodexTaskSourceRow[], signal?: AbortSignal, check?: ManagedHistoryCheck): Promise<HistoryVerification> {
  signal?.throwIfAborted();
  const canonical = await realpath(root);
  const original = check && await realpath(check.originalRoot);
  const plan = check?.scope === 'plan' ? await planRollouts(canonical, rows) : undefined;
  const selected: HistorySelection = {};
  const conflicts: string[] = [];
  for (const row of rows) {
    signal?.throwIfAborted();
    const primary = row.files[0];
    if (!primary || primary.relativePath !== row.relativePath || primary.nativeId !== row.id || primary.cwd !== row.cwd) throw new Error('Copied rollout metadata does not match');
    try {
      const files: SelectedRollout[] = [];
      for (const [i, expected] of row.files.entries()) {
        signal?.throwIfAborted();
        const prior = check?.scope === 'complete' ? check.selected[row.id][i] : undefined;
        if (plan) {
          const { relativePath, current } = await plan(row, i);
          if (!current) files.push({ relativePath });
          else if (!i && await isEarlierCopy(current, expected, original!, signal)) files.push({ relativePath, extends: true });
          else files.push(await verifyHistoryFile(current, expected, original, undefined, i > 0, signal));
        } else {
          if (check && !prior) throw new Error('No selected managed file');
          const file = await transcript(canonical, prior ? prior.relativePath : expected.relativePath, true);
          files.push(await verifyHistoryFile(file, expected, original, prior, i > 0, signal));
        }
      }
      selected[row.id] = files;
    } catch (error) {
      signal?.throwIfAborted();
      if (!check) throw error;
      conflicts.push(row.id);
    }
  }
  return { conflicts, selected };
}
