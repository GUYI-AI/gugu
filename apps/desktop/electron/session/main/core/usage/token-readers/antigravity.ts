import { lstat, open, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { readJsonlLines } from '@gugu/core/local/jsonl.mjs';
import { isLocalDay } from '../local-day';
import { TOKEN_CACHE_VERSION } from '../token-cache-version';
import type { ParsedLogFile } from '../token-log-file';
import type { TokenSession } from '../token-scan';
import type { SnapshotReader, TokenEntry } from './types';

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

// Only an exact Gugu-managed UUID path is eligible. Reject junctions, symlinks, hard links and
// ambiguous legacy/current duplicates. Never enumerate sibling conversations or open a native DB.
async function locate(root: string, id: string) {
  if (!uuid.test(id)) return null;
  let found: string | undefined;
  for (const product of ['antigravity-cli', 'antigravity-acp']) {
    const path = join(root, product, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
    try {
      const info = await lstat(path);
      if (found || !info.isFile() || info.nlink !== 1 || relative(resolve(path), await realpath(path))) return null;
      found = path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return found;
}

async function readSnapshot(file: string, id: string): Promise<ParsedLogFile> {
  const handle = await open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || !before.size || before.size > 32 * 1024 ** 2
      || relative(resolve(file), await realpath(file))) throw new Error('Unusable transcript snapshot');
    const latest = new Map<number, TokenEntry | null>();
    const stream = handle.createReadStream({ autoClose: false, end: before.size - 1 });
    for await (const line of readJsonlLines(stream)) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try { row = JSON.parse(line); }
      catch { throw new Error('Incomplete transcript snapshot'); }
      if (!row || !counter(row.step_index)) continue;
      const index = row.step_index;
      latest.delete(index);
      if (row.type !== 'PLANNER_RESPONSE' || row.status !== 'DONE') continue;
      latest.set(index, step(id, index, row));
      if (latest.size > 100_000) throw new Error('Transcript snapshot limit exceeded');
    }
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('Transcript changed during scan');
    const entries: TokenEntry[] = [];
    for (const index of [...latest.keys()].sort((a, b) => a - b)) {
      const entry = latest.get(index);
      if (entry) entries.push(entry);
    }
    return { v: TOKEN_CACHE_VERSION, offset: before.size, state: { incomplete: latest.size !== entries.length }, entries };
  } finally {
    await handle.close();
  }
}

export const antigravityTokenReader: SnapshotReader = {
  provider: 'antigravity',
  async locate([root], ids) {
    const paths = new Map<string, string[]>();
    if (root) for (const id of ids) {
      const file = await locate(root, id).catch(() => null);
      if (file) paths.set(id, [file]);
    }
    return paths;
  },
  readSnapshot,
};

function same(a: TokenEntry, b: TokenEntry) {
  return a.key.split(':')[1] === b.key.split(':')[1] && a.ts === b.ts && a.input === b.input && a.output === b.output
    && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;
}

/** Exclude only a proven copied prefix. Skip ambiguous forks instead of billing a parent twice. */
export function antigravityForkOffsets(sessions: readonly TokenSession[],
  files: Array<{ path: string; providerSessionId: string }>, parsed: Map<string, ParsedLogFile>) {
  const logs = new Map(files.map(f => [f.providerSessionId, parsed.get(f.path)]));
  const offsets = new Map<string, number>();
  for (const { provider, providerSessionId: id, fork } of sessions) {
    if (provider !== 'antigravity' || !fork) continue;
    const child = logs.get(id);
    if (!child) continue;
    const parent = fork.parent ? logs.get(fork.parent) : null;
    offsets.set(id, child.entries.length);
    if (!parent || parent === child || parent.state?.incomplete || child.state?.incomplete || fork.createdMs === null) continue;
    let start = 0;
    while (start < parent.entries.length && start < child.entries.length
      && same(parent.entries[start]!, child.entries[start]!)) start++;
    const created = fork.createdMs;
    if (start && child.entries.slice(start).every(e => e.ts > created)) offsets.set(id, start);
  }
  return offsets;
}
