import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { TailReader, type TailResume } from './tail-reader';

it('keeps an append out of the initial byte range and completes its split UTF-8 line on the next read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tail-range-'));
  const path = join(root, 'record.jsonl');
  const first = JSON.stringify({ text: 'first' });
  const second = JSON.stringify({ text: '续写' });
  const bytes = Buffer.from(first + '\n' + second + '\n');
  const split = bytes.indexOf(Buffer.from('续')) + 1;
  const delivered: Array<[string, number]> = [];
  const collect = (lines: string[], offsets: number[]) => {
    lines.forEach((line, index) => delivered.push([line, offsets[index]]));
  };
  const reader = new TailReader(path, 0, { onLines: collect, onRestart: () => { throw new Error('Unexpected restart'); } }, () => {});
  try {
    await writeFile(path, bytes.subarray(0, split));
    await reader.readInitial('live', async (lines, offsets) => {
      collect(lines, offsets);
      await appendFile(path, bytes.subarray(split));
    });
    const cursor = Buffer.byteLength(first + '\n');
    expect(delivered).toEqual([[first, 0]]);
    expect(await reader.resumePoint()).toMatchObject({ lineOffset: cursor, size: bytes.length });
    await reader.catchUp();
    expect(delivered).toEqual([[first, 0], [second, cursor]]);
    expect(await reader.resumePoint()).toMatchObject({ lineOffset: bytes.length });
  } finally {
    reader.stop();
    await rm(root, { recursive: true, force: true });
  }
});

it('resumes at the end of a partially read prefix block', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tail-prefix-'));
  const path = join(root, 'record.jsonl');
  const openReader = () => new TailReader(path, 0, { onLines: () => {}, onRestart: () => {} }, () => {});
  const reader = openReader();
  const reopened = openReader();
  try {
    const lines = Array.from({ length: 900 }, (_, index) => JSON.stringify({ index, text: '记录'.repeat(300) }));
    const text = lines.join('\n') + '\n';
    await writeFile(path, text);
    let resume: TailResume | null = null;
    const delivered: string[] = [];
    await reader.readPrefix(Buffer.byteLength(text), async (batch) => {
      delivered.push(...batch);
      resume = await reader.resumePoint();
      reader.stop();
    }, { openTail: true });

    expect(delivered.length).toBeGreaterThan(0);
    expect(delivered.length).toBeLessThan(lines.length);
    const offset = Buffer.byteLength(delivered.join('\n') + '\n');
    expect(resume).toMatchObject({ lineOffset: offset, size: Buffer.byteLength(text) });
    if (!resume) throw new Error('Missing prefix checkpoint');
    const tail: string[] = [];
    expect(await reopened.resumeFrom(resume, (batch, offsets) => {
      if (!tail.length) expect(offsets[0]).toBe(offset);
      tail.push(...batch);
    })).toBe(true);
    expect([...delivered, ...tail]).toEqual(lines);
  } finally {
    reader.stop();
    reopened.stop();
    await rm(root, { recursive: true, force: true });
  }
});

it('rejects further live delivery and checkpoints after a partially applied block', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tail-failed-block-'));
  const path = join(root, 'record.jsonl');
  const delivered: string[] = [];
  const failure = new Error('partial delivery failure');
  let rejectBlock = false;
  const reader = new TailReader(path, 0, { onRestart: () => {}, onLines: async (lines) => {
    if (rejectBlock) {
      delivered.push(lines[0]!);
      throw failure;
    }
    delivered.push(...lines);
  } }, () => {});
  const fresh = new TailReader(path, 0, { onRestart: () => {}, onLines: () => {} }, () => {});
  try {
    await writeFile(path, 'first\n');
    await reader.catchUp();
    const checkpoint = (await reader.resumePoint())!;
    rejectBlock = true;
    await appendFile(path, 'partially-applied\nnot-applied\n');
    await expect(reader.catchUp()).rejects.toThrow('partial delivery failure');
    rejectBlock = false;
    await appendFile(path, 'later\n');

    await expect(reader.catchUp()).rejects.toThrow('partial delivery failure');
    await expect(reader.resumePoint()).rejects.toThrow('partial delivery failure');
    expect(delivered).toEqual(['first', 'partially-applied']);

    const replayed: string[] = [];
    expect(await fresh.resumeFrom(checkpoint, lines => replayed.push(...lines))).toBe(true);
    expect(replayed).toEqual(['partially-applied', 'not-applied', 'later']);
  } finally {
    fresh.stop();
    reader.stop();
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['original', ''])('notifies a disappearance once for a previously observed file (%j)', async (original) => {
  const root = await mkdtemp(join(tmpdir(), 'tail-removed-'));
  const path = join(root, 'record.jsonl');
  const events: string[] = [];
  const reader = new TailReader(path, 0, {
    onRestart: reason => { events.push(reason); },
    onLines: lines => { events.push(...lines); },
  }, () => {});
  try {
    await writeFile(path, original ? original + '\n' : '');
    await reader.catchUp();
    const previous = original ? [original] : [];
    await rename(path, join(root, 'old.jsonl'));
    await reader.catchUp();
    expect(events).toEqual([...previous, 'source_unreadable']);
    expect(await reader.resumePoint()).toBeNull();
    await reader.catchUp();
    expect(events).toEqual([...previous, 'source_unreadable']);

    await writeFile(path, 'new\n');
    await reader.catchUp();
    expect(events).toEqual([...previous, 'source_unreadable', 'source_replaced', 'new']);
  } finally {
    reader.stop();
    await rm(root, { recursive: true, force: true });
  }
});
