import { availableParallelism } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import type { FoldPriority } from './fold';

// @@@fold-heap-quota - how many sessions may fold at once.
// Electron 45 builds V8 with a shared pointer-compression cage: the main thread and every worker allocate from one heap of
// about 4.4 GB. More threads add no room, and a worker that pushes the total past the limit aborts the whole process. So the
// quota is what is left of that one heap, never the machine's free memory, and no thread gets a heap limit of its own (a
// limit would only turn a long session into one that cannot open).

/**
 * Heap one fold is expected to need. Measured peaks do not follow the record's length (a 1.55 GB record peaked at 0.36 GB,
 * a 0.84 GB one at 0.30 GB), so every fold counts the same. Five long records folding together reached 0.40 GB on one
 * thread and 0.81 GB on four; the estimate is about twice the single peak, for what was not measured (a line is parsed whole).
 */
export const FOLD_HEAP_PER_FOLD_BYTES = 0.8 * 1024 * 1024 * 1024;
/**
 * Heap kept free for the main thread and the renderer bridges while folds run. Not reached in those runs: with 2 GB already
 * held by the main thread, 1.27 GB of the heap was still free at the peak.
 */
export const FOLD_HEAP_MARGIN_BYTES = 512 * 1024 * 1024;

export const FOLD_PRIORITY_ORDER: Record<FoldPriority, number> = { viewing: 0, opened: 1, background: 2 };

export type FoldHeapReading = { limit: number; mainUsed: number; workerUsed: readonly number[] };

/**
 * The one place the quota formula lives: shared heap limit − heap used by every thread − margin.
 * The owner may still change how it is computed; callers only compare an estimate against its result.
 */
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

/** Every fold is estimated at FOLD_HEAP_PER_FOLD_BYTES (see there). */
export function estimateFoldHeap(): Promise<number> {
  return Promise.resolve(FOLD_HEAP_PER_FOLD_BYTES);
}
