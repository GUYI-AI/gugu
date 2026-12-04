import { Readable } from 'node:stream';
import { createZstdDecompress } from 'node:zlib';
import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';

import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import type { RecordEntry, RecordImageRef } from '../contract';
import { openWindowByteSource } from '../window-cache/file-source';
import type { WindowByteSource } from '../window-cache/types';
import { decodePictureData, elidedBytes, readElidedPicture } from './picture-elider';

/** 核对用的首尾各取多少个字。 */
const PROBE_CHARS = 32;

/** V8 implements a substring as a view of its parent, so a kept probe would keep the whole picture on the heap. */
function detached(text: string): string {
  return Buffer.from(text, 'latin1').toString('latin1');
}

/**
 * 给一行解出来的工具图记下原文位置(`RecordImageRef`),`lineStart` 是这一行第一个字节在文件里的位置。
 *
 * 图的 base64 在记录里是原样一段(codex 是 `data:<type>;base64,` 后面那段,claude 是 `source.data`):解码只是把它从
 * JSON 里切出来,所以这一行的原文里找得到同一串字。找不到(写记录的那一家转义了 `/` 之类)就记 null,那一张照旧随存档
 * 存原图 —— 只是省不下,不会错。Fill 保留大图的原位置，后续图的字节偏移需要加回跳过的正文。
 */
export function locateImages(entries: RecordEntry[], line: string, lineStart: number, path: string): void {
  let from = 0;
  const lineHadElisions = elidedBytes(line, lineStart) > 0;
  for (const entry of entries) {
    const event = entry.event;
    if (event?.kind !== 'tool_update' || !event.images?.length) continue;
    (entry as Extract<RecordEntry, { event: NormalizedEvent }>).imageOrigins = event.images.map(({ data }) => {
      if (!lineHadElisions && data.length < PROBE_CHARS * 2) return null; // 小图随存档存着就是了,不值一次读盘
      let at = line.indexOf(data, from);
      if (at < 0) at = line.indexOf(data);
      if (at < 0) return null;
      from = at + data.length;
      const prefix = line.slice(0, at);
      const start = lineStart + Buffer.byteLength(prefix, 'utf8') + (lineHadElisions ? elidedBytes(prefix, lineStart) : 0);
      const elided = readElidedPicture(data);
      if (elided) return elided.start === start ? { path, ...elided } : null;
      return {
        path,
        start,
        chars: data.length,
        head: detached(data.slice(0, PROBE_CHARS)),
        tail: detached(data.slice(-PROBE_CHARS)),
      };
    });
  }
}

/** `SessionRecordSource.checkAt` for a plain JSONL record: its inode and the hash of the 4 KiB before `position`. */
export async function jsonlCheckAt(path: string, position: number): Promise<string | null> {
  if (path.endsWith('.zst') || !Number.isSafeInteger(position) || position < 0) return null;
  let handle: FileHandle | null = null;
  try {
    handle = await open(path, 'r');
    const info = await handle.stat();
    if (info.size < position) return null;
    const from = Math.max(0, position - CHECK_BYTES);
    const buffer = Buffer.alloc(position - from);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
    return `${info.ino}:${createHash('sha256').update(buffer.subarray(0, bytesRead)).digest('hex')}`;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}
const CHECK_BYTES = 4096;

async function* compressedChunks(source: WindowByteSource, limit: number) {
  for (let offset = 0; offset < limit;) {
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, limit - offset));
    const count = await source.read(chunk, 0, chunk.length, offset);
    if (!count) break;
    offset += count;
    yield chunk.subarray(0, count);
  }
}

/** These offsets come from the timeline's own record, never a renderer request. */
export async function readRecordImage(ref: RecordImageRef): Promise<string | null> {
  if (ref.chars <= 0 || ref.chars > 8 * 1024 * 1024) return null;
  const bytes = ref.bytes ?? ref.chars;
  if (!Number.isSafeInteger(bytes) || bytes < ref.chars || bytes > ref.chars * 6) return null;
  const buffer = await readRecordBytes(ref.path, ref.start, bytes);
  return buffer ? verifyPictureBody(ref, buffer) : null;
}

/** The largest stretch of a record read back at once: a held tool output's line. */
const MAX_READ_BYTES = 256 * 1024 * 1024;
/** Decoded offsets in a `.zst` archive are reached by decoding from the start: an in-view read stops here. */
const MAX_ZST_START = 128 * 1024 * 1024;

/** `readRecordBytes` reads this stretch back; what it never reads is not left in the record. */
export function recordReadable(path: string, start: number, bytes: number): boolean {
  return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_READ_BYTES
    && !(path.endsWith('.zst') && start > MAX_ZST_START);
}

/**
 * `bytes` bytes of a record from `start` (decoded offsets in a `.zst` archive), or null when the record is shorter or
 * was replaced while it was read.
 */
export async function readRecordBytes(path: string, start: number, bytes: number): Promise<Buffer | null> {
  if (!recordReadable(path, start, bytes)) return null;
  const buffer = Buffer.alloc(bytes);
  let read = 0;
  const source = await openWindowByteSource(path);
  try {
    const original = await source.snapshot();
    if (path.endsWith('.zst')) {
      const input = Readable.from(compressedChunks(source, Math.min(original.size, 32 * 1024 * 1024)));
      const stream = createZstdDecompress();
      input.on('error', error => stream.destroy(error));
      try {
        let offset = 0;
        for await (const chunk of input.pipe(stream) as AsyncIterable<Buffer>) {
          const from = Math.max(0, start - offset);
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
        const count = await source.read(buffer, read, buffer.length - read, start + read);
        if (!count) break;
        read += count;
      }
    }
    if ((await source.snapshot()).sourceInstance !== original.sourceInstance) return null;
  } finally {
    await source.close();
  }
  return read === bytes ? buffer : null;
}

function verifyPictureBody(ref: RecordImageRef, buffer: Buffer): string | null {
  const raw = buffer.toString('latin1');
  const data = buffer.length === ref.chars ? raw : decodePictureData(raw);
  return data.length === ref.chars && data.startsWith(ref.head) && data.endsWith(ref.tail) && /^[a-z0-9+/]+={0,2}$/i.test(data) ? data : null;
}
