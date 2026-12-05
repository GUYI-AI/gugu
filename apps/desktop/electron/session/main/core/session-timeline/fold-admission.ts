import { getHeapStatistics } from 'node:v8';
import { createSessionRecordSource, timelineCost } from '@gugu/session-core/session-record';
import type { FoldRequest } from './fold';

// @@@fold-heap-quota - how many records may fold at once.
// Electron builds V8 with a shared pointer-compression cage: the main thread and every worker allocate from one heap of
// about 4 GB. More threads add no room, and a worker that pushes the total past the limit aborts the whole process. So the
// quota is what is left of that one heap, never the machine's free memory, and no thread gets a heap limit of its own (a
// limit would only turn a long record into one that cannot open). Folds run one at a time: the quota sees the main thread
// and the fold thread only, not the app's other workers, so their room is kept in the margin, and two long folds side by
// side were measured to abort the app with room still showing. A server runs on plain node, whose heap limit follows the
// machine's memory (2240 MB by default), so a fold is counted by what it reads, never as the longest one.
//
// When even one fold does not fit, it is refused (`FoldHeapShortError`) instead of started: the session shows that memory
// is short and opens again once the heap has room (fold-client.ts `heapFreed`). Folding it anyway aborts the whole app.

/** Heap one fold is expected to need: what loading its timeline from the checkpoint takes, as the timeline answers it
 * (session-core timeline-cost.ts). */
export function estimateFoldHeap(request: FoldRequest): Promise<number> {
  return timelineCost(createSessionRecordSource(request.locator), request.checkpoint);
}

/**
 * Heap kept free beside the folds: 512 MB for the main thread's own growth, and 1.4 GB for the workers the quota cannot
 * read (the session index reached 1.37 GB beside the five longest measured conversations).
 */
export const FOLD_HEAP_MARGIN_BYTES = (512 + 1400) * 1024 * 1024;

export type FoldHeapReading = { limit: number; mainUsed: number; workerUsed: readonly number[] };

export class FoldHeapShortError extends Error {
  override name = 'FoldHeapShortError';
}

/** How often a refused fold rechecks the heap, and for how long. Memory the main thread frees comes back through its
 * garbage collector, which raises no event, so this is a timer; it runs only while a fold was refused. */
export const FOLD_HEAP_RECHECK_MS = 2_000;
export const FOLD_HEAP_RECHECK_FOR_MS = 10 * 60_000;

/** The one place the quota formula lives: shared heap limit − heap used by every thread − margin. */
export function foldHeapQuota(reading: FoldHeapReading, margin = FOLD_HEAP_MARGIN_BYTES): number {
  return reading.limit - reading.mainUsed - reading.workerUsed.reduce((sum, used) => sum + used, 0) - margin;
}

/** The main thread's share of the reading; worker heaps are added by the pool that owns them. */
export function mainHeap(): Pick<FoldHeapReading, 'limit' | 'mainUsed'> {
  const heap = getHeapStatistics();
  return { limit: heap.heap_size_limit, mainUsed: heap.used_heap_size };
}
