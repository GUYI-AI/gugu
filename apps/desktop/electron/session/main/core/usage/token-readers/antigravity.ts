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
async function locate(paths: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const path of paths) {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || relative(path, await realpath(path))) return [];
      found.push(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return found;
}

// 过长工具行只跳过该行。若计数标记可能跨块,也要保留不完整信号。
const planner = Buffer.from('"PLANNER_RESPONSE"');
function hasPlannerMarker(previous: Buffer, part: Buffer) {
  return part.includes(planner) || (previous.length > 0
    && Buffer.concat([previous, part.subarray(0, planner.length - 1)]).includes(planner));
}

// 限制单行内存。超长行可能是工具输出,跳到下一个换行符继续读,保留旧计数。
async function* transcriptLines(stream: AsyncIterable<Buffer>) {
  const limit = 32 * 1024 ** 2;
  let frames = new JsonlFramer();
  let pending = 0;
  let suffix = Buffer.alloc(0);
  let plannerSeen = false;
  for await (const chunk of stream) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0x0a, start);
      const stop = end === -1 ? chunk.length : end + 1;
      const part = chunk.subarray(start, stop);
      pending += part.length;
      if (pending !== part.length || end === -1) plannerSeen ||= hasPlannerMarker(suffix, part);
      if (end === -1) {
        const last = part.length < planner.length ? Buffer.concat([suffix, part]) : part;
        suffix = Buffer.from(last.subarray(1 - planner.length));
      }
      if (pending <= limit) {
        for (const line of frames.write(part)) yield { line, tail: false };
      } else if (pending - part.length <= limit) {
        frames = new JsonlFramer();
      }
      if (end !== -1) {
        if (pending > limit && plannerSeen) yield { line: null, tail: false };
        pending = 0;
        if (suffix.length) suffix = Buffer.alloc(0);
        plannerSeen = false;
      }
      start = stop;
    }
  }
  if (pending > limit) yield { line: null, tail: true };
  for (const line of frames.end()) yield { line, tail: true };
}

// 区分不计费、计数缺失和完整计数。相同步号以最后一次写入为准。
function collectSteps(latest: Map<number, TokenEntry | null | undefined>, datedInput: boolean) {
  const entries: TokenEntry[] = [];
  const missing: number[] = [];
  let invalidCounters = !latest.size && !datedInput;
  for (const index of [...latest.keys()].sort((a, b) => a - b)) {
    const entry = latest.get(index);
    if (entry) entries.push(entry);
    else missing.push(index);
    if (entry === null) invalidCounters = true;
  }
  return { entries, missing, invalidCounters };
}

async function readSteps(stream: AsyncIterable<Buffer>, id: string) {
  const latest = new Map<number, TokenEntry | null | undefined>();
  let datedInput = false;
  let partial = false;
  for await (const { line, tail } of transcriptLines(stream)) {
    if (line === null) {
      partial = true;
      continue;
    }
    // 工具结果常远大于计数行。和 Claude 一样先筛选,不把工具正文解析成对象。
    const checkInput = !latest.size && !datedInput && line.includes('"USER_INPUT"');
    if (!tail && !checkInput && !line.includes('"PLANNER_RESPONSE"')) continue;
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line); }
    catch {
      if (!tail) throw new Error('Invalid transcript record');
      // 首扫也能保留末尾半行之前的完整步骤。已有快照则优先保留原值。
      partial = true;
      break;
    }
    if (row?.type !== 'PLANNER_RESPONSE') {
      if (checkInput && row?.type === 'USER_INPUT') {
        datedInput = typeof row.created_at === 'string' && Number.isFinite(Date.parse(row.created_at));
      }
      continue;
    }
    if (!counter(row.step_index)) { partial = true; continue; }
    const index = row.step_index;
    latest.set(index, row.status === 'DONE' ? step(id, index, row) : undefined);
    if (latest.size > 100_000) throw new Error('Transcript snapshot limit exceeded');
  }
  return { ...collectSteps(latest, datedInput), partial };
}

async function readSnapshot(file: string, id: string): Promise<ParsedLogFile> {
  const handle = await open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || !before.size || relative(file, await realpath(file))) {
      throw new Error('Unusable transcript snapshot');
    }
    const stream = handle.createReadStream({ autoClose: false, end: before.size - 1, highWaterMark: 1 << 20 });
    const { entries, ...state } = await readSteps(stream, id);
    const after = await handle.stat();
    const current = await lstat(file);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
      || current.dev !== after.dev || current.ino !== after.ino || current.nlink !== 1 || relative(file, await realpath(file))) {
      throw new Error('Transcript changed during scan');
    }
    return { v: TOKEN_CACHE_VERSION, offset: before.size, state: { ...state, ctimeMs: after.ctimeMs, mtimeMs: after.mtimeMs }, entries };
  } finally {
    await handle.close();
  }
}

export const antigravityTokenReader: SnapshotReader = {
  provider: 'antigravity',
  async locateSnapshots([root], ids) {
    if (!root) return [];
    const files: LocatedLog[] = [];
    const canonical = await realpath(root).catch(() => null);
    for (const id of ids) {
      if (!uuid.test(id)) continue;
      // 只按配置根与会话标识缓存。联接失效或导出在两个产品目录间迁移,都不改变缓存键。
      const cachePath = join(resolve(root), 'brain', id);
      const paths = canonical ? ['antigravity-cli', 'antigravity-acp'].map(product =>
        join(canonical, product, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')) : [];
      const [path, alternate] = await locate(paths).catch(() => []);
      files.push({ path: path ?? cachePath, providerSessionId: id, cachePath, alternate,
        cacheOnly: path ? undefined : 'missing' });
    }
    return files;
  },
  async readSnapshot(path, id, alternate) {
    const primary = await readSnapshot(path, id);
    if (!alternate) return primary;
    // 新旧目录共存时,只接受与另一份前缀完全相符的较长记录。冲突时保留上次可信快照。
    const other = await readSnapshot(alternate, id);
    const [short, long] = primary.entries.length < other.entries.length ? [primary, other] : [other, primary];
    if (short.state?.invalidCounters && Array.isArray(short.state.missing) && short.state.missing.length) {
      throw new Error('Unresolved transcript counters');
    }
    if (!short.entries.every((entry, i) => {
      const copy = long.entries[i];
      return entry.key === copy.key && entry.ts === copy.ts && sameTokenCounts(entry, copy);
    })) throw new Error('Conflicting transcript exports');
    // 两份导出任一仍在写入时,不能用另一份的旧时间确认截短。
    const alternateStamp = [alternate, other.offset, other.state?.mtimeMs, other.state?.ctimeMs].join(':');
    return { ...long, state: { ...long.state, alternateStamp, alternateMtimeMs: other.state?.mtimeMs,
      ctimeMs: primary.state?.ctimeMs, partial: !!short.state?.partial || !!long.state?.partial } };
  },
};

function stepIndex(entry: TokenEntry): number {
  return Number(entry.key.slice(entry.key.lastIndexOf(':') + 1));
}

function sameTokenCounts(a: TokenEntry, b: TokenEntry): boolean {
  return a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;
}

// 父记录可用时每次重算。只有前缀完整、分界明确,才给将来缺父记录时存一个回退点。
function rememberBoundary(child: ParsedLogFile, parent: ParsedLogFile, first: TokenEntry | undefined, created: number) {
  const state = child.state ?? {};
  const previous = state.forkBoundary;
  const ready = first && !parent.state?.partial && !state.partial
    && [state.missing, parent.state?.missing].every(missing =>
      !Array.isArray(missing) || !missing.some(index => index <= stepIndex(first)));
  if (!ready || !first) {
    if (!previous) return false;
    delete state.forkBoundary;
    return true;
  }
  if (Array.isArray(previous) && previous[0] === created && previous[1] === first.key && previous[2] === first.ts) return false;
  child.state = { ...state, forkBoundary: [created, first.key, first.ts] };
  return true;
}

/** 只在已知父子关系内排除继承的前缀。 */
export function antigravityForkEntries(
  sessions: readonly TokenSession[], files: readonly LocatedLog[], parsed: Map<string, ParsedLogFile>,
  changed: Set<string>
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
    const inherited = new Map(parent?.entries.map(entry => [stepIndex(entry), entry]));
    const missing = parent?.state?.missing;
    const unknown = new Set(Array.isArray(missing) ? missing : []);
    // SQLite CURRENT_TIMESTAMP 只存整秒。缺少父记录时,这一秒内的子步骤可能早于分叉。
    const firstCertain = created % 1000 === 0 ? created + 1000 : created + 1;
    // 只记父子确实分开的位置。父会话随后被删除,也不丢当时已确认的同秒新增步骤。
    const boundary = child.state?.forkBoundary;
    const firstOwn = !parent && Array.isArray(boundary) && boundary[0] === created
      ? child.entries.find(e => e.key === boundary[1] && e.ts === boundary[2]) : undefined;
    let diverged = false;
    const own = child.entries.filter(entry => {
      if (entry.ts < created) return false;
      const index = stepIndex(entry);
      if (firstOwn) return index >= stepIndex(firstOwn);
      if (diverged) return true;
      if (!parent || unknown.has(index)) return entry.ts >= firstCertain;
      const copy = inherited.get(index);
      // 同序号同时间戳落在分叉的精度区间内,无法区分复制后的修正和独立请求,保守地只计一次。
      // 超出精度区间后,计数有差异即视为已经分开。
      if (copy && copy.ts === entry.ts && (entry.ts < firstCertain || sameTokenCounts(entry, copy))) return false;
      diverged = true;
      return true;
    });
    result.set(path, own);
    if (parent && rememberBoundary(child, parent, own[0], created)) changed.add(path);
  }
  return result;
}
