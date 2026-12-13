import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { expect, it } from 'vitest';
import type { RecordEntry } from '../contract';
import { locateImages, readRecordImage } from './record-images';

it.each([false, true])('reads only the verified image bytes (compressed: %s)', async compressed => {
  const root = await mkdtemp(join(tmpdir(), 'record-image-'));
  try {
    const path = join(root, compressed ? 'session.jsonl.zst' : 'session.jsonl');
    const data = Buffer.from('image captured by the test tool').toString('base64');
    const prefix = Buffer.from('{"other":"上一张","image":"');
    const source = Buffer.concat([prefix, Buffer.from(data + '"}\n')]);
    await writeFile(path, compressed ? zstdCompressSync(source) : source);
    const ref = { path, start: prefix.length, chars: data.length, head: data.slice(0, 8), tail: data.slice(-8) };
    await expect(readRecordImage(ref)).resolves.toBe(data);
    await expect(readRecordImage({ ...ref, start: ref.start - 1 })).resolves.toBeNull();
    await expect(readRecordImage({ ...ref, tail: 'wrong' })).resolves.toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('places each image of a line at its byte in the file, in the order written or not', () => {
  const image = (fill: string) => Buffer.from(fill.repeat(60)).toString('base64');
  const [a, b, c] = [image('一'), image('b'), image('c')];
  // `c` comes before `a` in the line but after it in the entries: found by searching the line again from its start.
  const line = `{"note":"上一张图","c":"${c}","a":"${a}","mid":"中间的字😀","b":"${b}"}`;
  const tool = (data: string[]) => ({ event: { kind: 'tool_update', images: data.map((d) => ({ data: d, mimeType: 'image/png' })) } }) as unknown as RecordEntry;
  const entries = [tool([a, b]), tool([c])];
  locateImages(entries, line, 1000, '/record.jsonl');
  const bytes = Buffer.from(line);
  const origins = entries.flatMap((entry) => (entry as { imageOrigins?: Array<{ start: number } | null> }).imageOrigins ?? []);
  expect(origins.map((origin) => origin?.start)).toEqual([a, b, c].map((data) => 1000 + bytes.indexOf(Buffer.from(data))));
});
