import { StringDecoder } from 'node:string_decoder';
import { describe, expect, it } from 'vitest';
import { JsonlLines } from './jsonl-lines';

type Read = { lines: string[]; offsets: number[]; pending: number; end: number };

/** What the lines of `bytes` are: the bytes split on every newline, each part decoded whole, blank parts skipped. */
function reference(bytes: Buffer): Read {
  const read: Read = { lines: [], offsets: [], pending: 0, end: 0 };
  let start = 0;
  for (let at = bytes.indexOf(10); at !== -1; start = at + 1, at = bytes.indexOf(10, start)) {
    const text = bytes.toString('utf8', start, at);
    if (text.trim()) { read.lines.push(text); read.offsets.push(start); }
  }
  return { ...read, pending: bytes.length - start, end: start };
}

/** The reader before: decode the chunks, split the text, measure each line back into bytes. */
function decodedSplit(chunks: Buffer[]): Read {
  const decoder = new StringDecoder('utf8');
  const read: Read = { lines: [], offsets: [], pending: 0, end: 0 };
  let partial = '';
  for (const chunk of chunks) {
    const text = decoder.write(chunk);
    if (!text.includes('\n')) { partial += text; continue; }
    const parts = (partial + text).split('\n');
    partial = parts.pop() ?? '';
    for (const part of parts) {
      if (part.trim()) { read.lines.push(part); read.offsets.push(read.end); }
      read.end += Buffer.byteLength(part, 'utf8') + 1;
    }
  }
  return read;
}

function split(chunks: Buffer[]): Read {
  const reader = new JsonlLines();
  const read: Read = { lines: [], offsets: [], pending: 0, end: 0 };
  for (const chunk of chunks) {
    // The caller reuses its buffer: hand over a copy that is overwritten right after.
    const reused = Buffer.from(chunk);
    reader.push(reused, (lines, offsets) => { read.lines.push(...lines); read.offsets.push(...offsets); });
    reused.fill(0x58);
  }
  return { ...read, pending: reader.pendingBytes, end: reader.lineOffset };
}

const PIECES = ['{"type":"user","message":"hi"}', '{"text":"中文内容"}', '{"e":"😀🧪"}', '', '   ', '\t', '\r', '{"a":1}\r',
  ' ', '　{"wide":true}', 'x'.repeat(700), '{"long":"' + '字'.repeat(400) + '"}'];

function record(random: (n: number) => number, valid: boolean): Buffer {
  const parts: Buffer[] = [];
  const count = random(40);
  for (let i = 0; i < count; i += 1) {
    parts.push(Buffer.from(PIECES[random(PIECES.length)]!, 'utf8'));
    // A byte that is no UTF-8 on its own: a stray continuation byte, or a lead byte cut short.
    if (!valid && random(4) === 0) parts.push(Buffer.from([random(2) ? 0x80 : 0xe4, 0xb8]));
    parts.push(Buffer.from('\n'));
  }
  if (random(2)) parts.push(Buffer.from(PIECES[random(PIECES.length)]!, 'utf8'));
  return Buffer.concat(parts);
}

function chunked(bytes: Buffer, random: (n: number) => number): Buffer[] {
  const chunks: Buffer[] = [];
  for (let at = 0; at < bytes.length;) {
    const size = 1 + random(random(3) ? 7 : 300);
    chunks.push(bytes.subarray(at, at + size));
    at += size;
  }
  return chunks;
}

function seeded(seed: number) {
  let state = seed;
  return (n: number) => { state = (state * 1103515245 + 12345) % 2 ** 31; return n > 0 ? state % n : 0; };
}

describe('JSONL bytes into lines', () => {
  it('gives every line and its byte position, however the bytes are cut', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const random = seeded(seed);
      const bytes = record(random, random(2) === 0);
      expect(split(chunked(bytes, random)), `seed ${seed}`).toEqual(reference(bytes));
    }
  });

  it('gives the lines the decode-then-split reader gave, at the same positions, on valid UTF-8', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const random = seeded(seed);
      const chunks = chunked(record(random, true), random);
      const { lines, offsets } = split(chunks);
      const before = decodedSplit(chunks);
      expect({ lines, offsets }, `seed ${seed}`).toEqual({ lines: before.lines, offsets: before.offsets });
    }
  });

  it('on bytes that are no UTF-8, gives the same text, but positions that are the bytes\' own', () => {
    let drifted = 0;
    for (let seed = 1; seed <= 500; seed += 1) {
      const random = seeded(seed);
      const bytes = record(random, false);
      const chunks = chunked(bytes, random);
      const before = decodedSplit(chunks);
      expect(split(chunks).lines, `seed ${seed}`).toEqual(before.lines);
      // Measured back from decoded text, a replacement character counts 3 bytes for the 1 or 2 it stands for.
      if (JSON.stringify(before.offsets) !== JSON.stringify(reference(bytes).offsets)) drifted += 1;
    }
    expect(drifted).toBeGreaterThan(0);
  });

  it('goes on from a line boundary it was reset to', () => {
    const bytes = Buffer.from('{"a":"一"}\n{"b":2}\n{"c":3', 'utf8');
    const second = bytes.indexOf(10) + 1;
    const reader = new JsonlLines();
    const seen: Array<[string, number]> = [];
    reader.push(bytes.subarray(0, 5), () => {});
    reader.reset(second);
    reader.push(bytes.subarray(second), (lines, offsets) => lines.forEach((line, i) => seen.push([line, offsets[i]!])));
    expect(seen).toEqual([['{"b":2}', second]]);
    expect(reader.pendingBytes).toBe('{"c":3'.length);
    expect(reader.lineOffset).toBe(second + '{"b":2}'.length + 1);
  });
});
