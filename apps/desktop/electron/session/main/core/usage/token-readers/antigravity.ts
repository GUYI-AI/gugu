import { lstat, open, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { JsonlFramer } from '@gugu/core/local/jsonl.mjs';
import { isLocalDay } from '../local-day';
import { TOKEN_CACHE_VERSION } from '../token-cache-version';
import type { ParsedLogFile } from '../token-log-file';
import type { TokenSession } from '../token-scan';
import type { LocatedLog, SnapshotReader, TokenEntry } from './types';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function counter(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function step(id: string, index: number, row: Record<string, unknown>): TokenEntry | null {
  const { input_tokens: input, output_tokens: output, cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite = 0, created_at: time } = row;
  // The daily wire format cannot distinguish "not reported" from measured zero.
  if (!counter(input) || !counter(output) || !counter(cacheRead) || !counter(cacheWrite)) return null;
  if (typeof time !== 'string' || !isLocalDay(time.slice(0, 10)) || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(time)) return null;
  const ts = Date.parse(time);
  const total = input + output + cacheRead + cacheWrite;
  if (!Number.isFinite(ts) || !Number.isSafeInteger(total) || !total) return null;
  // Do not mine model identifiers from user messages or upload private deployment names.
  return { key: id + ':' + index, ts, model: 'unknown', input, output, cacheRead, cacheWrite };
}

// 配置根可能经过系统别名或目录联接。只信任根,不跟随其下的重定向,也不枚举其他会话。
async function locate(paths: readonly string[]): Promise<string | undefined> {
  let found: string | undefined;
  for (const path of paths) {
    try {
      const info = await lstat(path);
      if (found || !info.isFile() || info.nlink !== 1 || relative(path, await realpath(path))) return;
      found = path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return found;
}

// 限制单行的内存占用。多轮会话的完整导出可以远大于一行。
async function* transcriptLines(stream: AsyncIterable<Buffer>) {
  const frames = new JsonlFramer();
  let pending = 0;
  for await (const chunk of stream) {
    const first = chunk.indexOf(0x0a);
    if (pending + (first < 0 ? chunk.length : first) > 32 * 1024 ** 2) {
      throw new Error('Transcript line limit exceeded');
    }
    pending = first < 0 ? pending + chunk.length : chunk.length - chunk.lastIndexOf(0x0a) - 1;
    for (const line of frames.write(chunk)) yield { line, tail: false };
  }
  for (const line of frames.end()) yield { line, tail: true };
}

async function readSteps(stream: AsyncIterable<Buffer>, id: string) {
  const latest = new Map<number, TokenEntry | null>();
  let partial = false;
  for await (const { line, tail } of transcriptLines(stream)) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line); }
    catch {
      if (!tail) throw new Error('Invalid transcript record');
      // 首扫也能保留末尾半行之前的完整步骤。已有快照则优先保留原值。
      partial = true;
      break;
    }
    if (!row || !counter(row.step_index)) continue;
    const index = row.step_index;
    if (row.type !== 'PLANNER_RESPONSE') latest.delete(index);
    else latest.set(index, row.status === 'DONE' ? step(id, index, row) : null);
    if (latest.size > 100_000) throw new Error('Transcript snapshot limit exceeded');
  }
  if (!latest.size) throw new Error('No transcript usage steps');
  const entries: TokenEntry[] = [];
  const missing: number[] = [];
  for (const index of [...latest.keys()].sort((a, b) => a - b)) {
    const entry = latest.get(index);
    if (entry) entries.push(entry);
    else missing.push(index);
  }
  return { entries, missing, partial };
}

async function readSnapshot(file: string, id: string): Promise<ParsedLogFile> {
  const handle = await open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || !before.size || relative(file, await realpath(file))) {
      throw new Error('Unusable transcript snapshot');
    }
    const stream = handle.createReadStream({ autoClose: false, end: before.size - 1 });
    const { entries, missing, partial } = await readSteps(stream, id);
    const after = await handle.stat();
    const current = await lstat(file);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
      || current.dev !== after.dev || current.ino !== after.ino || current.nlink !== 1 || relative(file, await realpath(file))) {
      throw new Error('Transcript changed during scan');
    }
    return { v: TOKEN_CACHE_VERSION, offset: before.size, state: { missing, partial, ctimeMs: after.ctimeMs }, entries };
  } finally {
    await handle.close();
  }
}

export const antigravityTokenReader: SnapshotReader = {
  provider: 'antigravity',
  async locateSnapshots([root], ids, cached) {
    const files: LocatedLog[] = [];
    if (!root) return files;
    const canonical = await realpath(root).catch(() => null);
    for (const id of ids) {
      if (!uuid.test(id)) continue;
      const paths = ['antigravity-cli', 'antigravity-acp'].map(product =>
        join(canonical ?? resolve(root), product, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'));
      const path = canonical && await locate(paths).catch(() => undefined);
      if (path) {
        files.push({ path, providerSessionId: id });
      } else {
        // 文件暂缺或新旧目录冲突时只复用上一次的计数,不打开任何候选文件。
        const previous = paths.find(cached);
        if (previous) files.push({ path: previous, providerSessionId: id, cacheOnly: true });
      }
    }
    return files;
  },
  readSnapshot,
};

function stepIndex(entry: TokenEntry): number {
  return Number(entry.key.slice(entry.key.lastIndexOf(':') + 1));
}

/** 分叉复制旧步骤。只核对同一血缘的步骤号和时间,某一步缺计数不影响后续步骤。 */
export function antigravityForkEntries(
  sessions: readonly TokenSession[], files: readonly LocatedLog[], parsed: Map<string, ParsedLogFile>
): Map<string, readonly TokenEntry[]> {
  const paths = new Map(files.map(f => [f.providerSessionId.toLowerCase(), f.path]));
  const result = new Map<string, readonly TokenEntry[]>();
  for (const { provider, providerSessionId: id, fork } of sessions) {
    if (provider !== 'antigravity' || !fork) continue;
    const path = paths.get(id.toLowerCase());
    if (!path) continue;
    const child = parsed.get(path);
    if (!child) continue;
    const parentPath = fork.parent && paths.get(fork.parent.trim().toLowerCase());
    const parent = parentPath ? parsed.get(parentPath) : undefined;
    const created = fork.createdMs;
    if (created === null || parent === child) {
      result.set(path, []);
      continue;
    }
    const inherited = new Map(parent?.entries.map(entry => [stepIndex(entry), entry.ts]));
    const missing = parent?.state?.missing;
    const unknown = new Set(Array.isArray(missing) ? missing : []);
    result.set(path, child.entries.filter(entry => {
      if (entry.ts < created) return false;
      const index = stepIndex(entry);
      if (inherited.get(index) === entry.ts) return false;
      // 父记录缺失时只计严格晚于分叉的步骤。同刻需要父记录证明该步是新增。
      return entry.ts > created || (!!parent && !unknown.has(index) && !inherited.has(index));
    }));
  }
  return result;
}
