import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

/** Set by a test: runs once, right after the reader's next look at what file it reads (a stat by path or of its handle). */
let afterLook: (() => Promise<void>) | null = null;
async function looked<T>(info: T): Promise<T> {
  const then = afterLook;
  afterLook = null;
  await then?.();
  return info;
}
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fs>();
  return {
    ...real,
    stat: async (...args: Parameters<typeof real.stat>) => looked(await real.stat(...args)),
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const ownStat = handle.stat.bind(handle);
      return Object.assign(handle, { stat: async (...rest: Parameters<typeof handle.stat>) => looked(await ownStat(...rest)) });
    },
  };
});
const { TailReader } = await import('./tail-reader');

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { afterLook = null; while (cleanups.length) await cleanups.pop()!(); });

it('reads the file it looked at, though another replaces it while it reads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tail-reader-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'S.jsonl');
  const seen: string[] = [];
  const reader = new TailReader(file, 0, { onLines: (lines) => { seen.push(...lines); }, onRestart: (reason) => seen.push(reason) }, () => {});
  await writeFile(file, '{"n":"old-one"}\n{"n":"old-');
  await reader.pump();
  expect(seen).toEqual(['{"n":"old-one"}']);
  // The old file's half line is finished, and a rewrite renames a new file over it just as the reader reads.
  await appendFile(file, 'two"}\n');
  await writeFile(`${file}.tmp`, '{"n":"rewritten-one"}\n{"n":"rewritten-two"}\n');
  afterLook = () => rename(`${file}.tmp`, file);
  await reader.pump();
  expect(afterLook).toBeNull();
  await reader.pump();
  expect(seen).toEqual(['{"n":"old-one"}', '{"n":"old-two"}', 'source_replaced', '{"n":"rewritten-one"}', '{"n":"rewritten-two"}']);
});

it('hands a large increment on a segment at a time, each segment\'s lines before the next is read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tail-reader-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'S.jsonl');
  const line = `${JSON.stringify({ n: 'x'.repeat(1000) })}\n`;
  const count = 3 * 1024;
  await writeFile(file, line.repeat(count));
  const readAt: number[] = [];
  let seen = 0;
  const reader = new TailReader(file, 0, {
    onLines: (lines) => { seen += lines.length; readAt.push((reader as unknown as { offset: number }).offset); },
    onRestart: () => {},
  }, () => {});
  await reader.pump();
  expect(seen).toBe(count);
  // The first lines were handed on while most of the file was still unread.
  expect(readAt[0]).toBeLessThan(line.length * count / 2);
});
