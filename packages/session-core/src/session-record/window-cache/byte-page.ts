import type { BytePageCursor, BytePageResult, WindowBudget, WindowByteSource } from './types';
export type { BytePageCursor, BytePageResult, WindowByteSource, SourceSnapshot } from './types';
export const WINDOW_FRAME_BYTES = 64 * 1024;

/** Returns raw bytes, including partial JSON/UTF-8; decoding owns record framing. */
export async function readBytePage(source: WindowByteSource, { budget, cursor, signal }: {
  budget: WindowBudget; cursor?: BytePageCursor; signal?: AbortSignal;
}): Promise<BytePageResult> {
  signal?.throwIfAborted();
  const initial = await source.snapshot();
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(initial.size) || initial.size < 0) throw new RangeError('Invalid source size');
  if (cursor && !sameSource(cursor, initial)) return { kind: 'reset', reason: 'source_changed' };
  const end = cursor?.before ?? initial.size;
  if (!Number.isSafeInteger(end) || end < 0 || end > initial.size) throw new RangeError('Invalid byte-page cursor');
  const start = Math.max(0, end - WINDOW_FRAME_BYTES);
  // The admission callback runs only after the aggregate budget reserves this allocation.
  let bytes = new Uint8Array(0);
  let failure: { error: unknown } | undefined;
  const consumed = await budget.read('sourceBytes', end - start, async () => {
    bytes = new Uint8Array(end - start);
    let offset = 0;
    try {
      for (let count = 1; count && offset < bytes.length && !signal?.aborted; offset += count) {
        const remaining = bytes.length - offset;
        count = await source.read(bytes, offset, remaining, start + offset);
        if (!Number.isSafeInteger(count) || count < 0 || count > remaining) throw new RangeError('Invalid read length');
      }
    } catch (error) { failure = { error }; }
    return offset;
  });
  if (failure) throw failure.error;
  signal?.throwIfAborted();
  const final = await source.snapshot();
  signal?.throwIfAborted();
  if (consumed !== bytes.length || !sameSource(initial, final) || final.size !== initial.size) return { kind: 'reset', reason: 'source_changed' };
  return { kind: 'page', snapshot: initial, start, end, bytes,
    older: start > 0 ? { sourceId: initial.sourceId, sourceInstance: initial.sourceInstance,
      snapshotRevision: initial.snapshotRevision, before: start } : null };
}

function sameSource(a: Omit<BytePageCursor, 'before'>, b: Omit<BytePageCursor, 'before'>): boolean {
  return a.sourceId === b.sourceId && a.sourceInstance === b.sourceInstance && a.snapshotRevision === b.snapshotRevision;
}
