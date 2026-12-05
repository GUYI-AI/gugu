import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { readRecordImage } from './record-images';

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
