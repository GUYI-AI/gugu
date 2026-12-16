import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { withCheckpointWrite } from './checkpoint-write';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

async function checkpointFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'checkpoint-write-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'S.json');
}

it('writes a checkpoint at once though a writer killed while writing it left its lock behind', async () => {
  const file = await checkpointFile();
  // What a file lock leaves when the process holding it is killed: fresh for its stale time (30 s), held by nobody.
  await mkdir(`${file}.lock`);
  const started = Date.now();
  await withCheckpointWrite(file, () => writeFile(file, 'saved'));
  expect(await readFile(file, 'utf8')).toBe('saved');
  expect(Date.now() - started).toBeLessThan(1_000);
});

it('writes one session\'s checkpoint one write at a time', async () => {
  const file = await checkpointFile();
  const order: string[] = [];
  const gate = Promise.withResolvers<void>();
  const first = withCheckpointWrite(file, async () => { order.push('first starts'); await gate.promise; order.push('first ends'); });
  const second = withCheckpointWrite(file, async () => { order.push('second'); });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(order).toEqual(['first starts']);
  gate.resolve();
  await Promise.all([first, second]);
  expect(order).toEqual(['first starts', 'first ends', 'second']);
});
