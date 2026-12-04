import { availableParallelism } from 'node:os';
import { getHeapStatistics } from 'node:v8';

// @@@fold-heap-quota - how many records may fold at once.
// Electron builds V8 with a shared pointer-compression cage: the main thread and every worker allocate from one heap of
// about 4 GB. More threads add no room, and a worker that pushes the total past the limit aborts the whole process. So the
// quota is what is left of that one heap, never the machine's free memory, and no thread gets a heap limit of its own (a
// limit would only turn a long record into one that cannot open).

/**
 * Heap one fold is expected to need. A fold holds the whole conversation it restores: the 1.55 GB record of the longest
 * measured conversation peaked at 1.17 GB on its thread, so every fold counts as that much. The margin covers the rest.
 */
export const FOLD_HEAP_PER_FOLD_BYTES = 1.2 * 1024 * 1024 * 1024;
/** Heap kept free for the main thread and the renderer bridges while folds run. */
export const FOLD_HEAP_MARGIN_BYTES = 512 * 1024 * 1024;

export type FoldHeapReading = { limit: number; mainUsed: number; workerUsed: readonly number[] };

/** The one place the quota formula lives: shared heap limit − heap used by every thread − margin. */
export function foldHeapQuota(reading: FoldHeapReading, margin = FOLD_HEAP_MARGIN_BYTES): number {
  return reading.limit - reading.mainUsed - reading.workerUsed.reduce((sum, used) => sum + used, 0) - margin;
}

/** Fold threads: half the cores, at least 2 and at most 4. */
export function foldThreadCount(cores = availableParallelism()): number {
  return Math.min(4, Math.max(2, Math.floor(cores / 2)));
}

/** The main thread's share of the reading; worker heaps are added by the pool that owns them. */
export function mainHeap(): Pick<FoldHeapReading, 'limit' | 'mainUsed'> {
  const heap = getHeapStatistics();
  return { limit: heap.heap_size_limit, mainUsed: heap.used_heap_size };
}
