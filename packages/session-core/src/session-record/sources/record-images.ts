import { Readable } from 'node:stream';
import { createZstdDecompress } from 'node:zlib';

import type { ToolImage } from '../../acp/models/turns/tool-calls';
import type { TranscriptItem, TranscriptTurn } from '../../acp/models/turns/turn';
import type { RecordEntry, RecordImageRef } from '../contract';
import { openWindowByteSource } from '../window-cache/file-source';
import type { WindowByteSource } from '../window-cache/types';

/** 核对用的首尾各取多少个字。 */
const PROBE_CHARS = 32;

const ZSTD_CHUNK_BYTES = 64 * 1024;
const MAX_ZSTD_INPUT_BYTES = 32 * 1024 * 1024;
const MAX_DECODED_START_BYTES = 128 * 1024 * 1024;

/** V8 implements a substring as a view of its parent, so a kept probe would keep the whole picture on the heap. */
function detached(text: string): string {
  return Buffer.from(text, 'latin1').toString('latin1');
}

/**
 * 给一行解出来的工具图记下原文位置(`RecordImageRef`),`lineStart` 是这一行第一个字节在文件里的位置。
 *
 * 图的 base64 在记录里是原样一段(codex 是 `data:<type>;base64,` 后面那段,claude 是 `source.data`):解码只是把它从
 * JSON 里切出来,所以这一行的原文里找得到同一串字。找不到(写记录的那一家转义了 `/` 之类)就记 null,那一张照旧随存档
 * 存原图 —— 只是省不下,不会错。
 * A committed turn (gugu's journal: a whole turn a line) has its pictures located the same way, in the order
 * `forEachImage` meets them.
 */
export function locateImages(entries: RecordEntry[], line: string, lineStart: number, path: string): void {
  // The images of a line come in the order written: each search starts where the last image ended, and bytes are
  // counted from the last image's start, so a line's text is measured once however many images it holds, and a line
  // with one image measures only what comes before it.
  let from = 0;
  let base = { chars: 0, bytes: 0 };
  for (const entry of entries) {
    const event = entry.event;
    const pictures: string[] = [];
    if (event?.kind === 'tool_update') for (const { data } of event.images ?? []) pictures.push(data);
    else if (entry.committed) forEachImage([entry.committed], (data) => pictures.push(data));
    if (pictures.length === 0) continue;
    (entry as { imageOrigins?: readonly (RecordImageRef | null)[] }).imageOrigins = pictures.map((data) => {
      if (data.length < PROBE_CHARS * 2) return null; // 小图随存档存着就是了,不值一次读盘
      let at = line.indexOf(data, from);
      if (at < 0) {
        at = line.indexOf(data);
        if (at < 0) return null;
        base = { chars: 0, bytes: 0 };
      }
      const bytes = base.bytes + Buffer.byteLength(line.slice(base.chars, at), 'utf8');
      base = { chars: at, bytes };
      from = at + data.length;
      return {
        path,
        start: lineStart + bytes,
        chars: data.length,
        head: detached(data.slice(0, PROBE_CHARS)),
        tail: detached(data.slice(-PROBE_CHARS)),
      };
    });
  }
}

/** Every tool picture the turns hold, nested ones too, in the order drawn. */
export function forEachImage(turns: readonly TranscriptTurn[], visit: (data: string) => void): void {
  const walk = (items: readonly TranscriptItem[]): void => {
    for (const item of items) {
      const node = item as unknown as { images?: ToolImage[]; children?: TranscriptItem[] };
      for (const image of node.images ?? []) visit(image.data);
      if (node.children) walk(node.children);
    }
  };
  for (const turn of turns) walk(turn.items);
}

async function* compressedChunks(source: WindowByteSource, limit: number) {
  for (let offset = 0; offset < limit;) {
    const chunk = Buffer.allocUnsafe(Math.min(ZSTD_CHUNK_BYTES, limit - offset));
    const count = await source.read(chunk, 0, chunk.length, offset);
    if (!count) break;
    offset += count;
    yield chunk.subarray(0, count);
  }
}

/** These offsets come from the timeline's own record, never a renderer request. */
export async function readRecordImage(ref: RecordImageRef): Promise<string | null> {
  if (ref.chars <= 0 || ref.chars > 8 * 1024 * 1024) return null;
  const buffer = Buffer.alloc(ref.chars);
  let read = 0;
  const source = await openWindowByteSource(ref.path);
  try {
    const original = await source.snapshot();
    if (ref.path.endsWith('.zst')) {
      // Decoded offsets are sequential in a zstd archive. Keep an in-view fetch bounded.
      if (ref.start > MAX_DECODED_START_BYTES) return null;
      const input = Readable.from(compressedChunks(source, Math.min(original.size, MAX_ZSTD_INPUT_BYTES)));
      const stream = createZstdDecompress();
      input.on('error', error => stream.destroy(error));
      try {
        let offset = 0;
        for await (const chunk of input.pipe(stream) as AsyncIterable<Buffer>) {
          const from = Math.max(0, ref.start - offset);
          if (from < chunk.length) read += chunk.copy(buffer, read, from);
          if (read === buffer.length) break;
          offset += chunk.length;
        }
      } finally {
        input.destroy();
        stream.destroy();
      }
    } else {
      while (read < buffer.length) {
        const count = await source.read(buffer, read, buffer.length - read, ref.start + read);
        if (!count) break;
        read += count;
      }
    }
    if ((await source.snapshot()).sourceInstance !== original.sourceInstance) return null;
  } finally {
    await source.close();
  }
  const data = buffer.toString('ascii');
  return read === buffer.length && data.startsWith(ref.head) && data.endsWith(ref.tail) && /^[a-z0-9+/]+={0,2}$/i.test(data) ? data : null;
}
