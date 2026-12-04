import { stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { getHeapStatistics } from 'node:v8';
import type { DisplayHead } from '@gugu/session-core/session-record/display-contract';
import type { FoldPriority, FoldRequest } from './fold';

// @@@fold-heap-quota - how many sessions may fold at once.
// Electron 45 builds V8 with a shared pointer-compression cage: the main thread and every worker allocate from one heap of
// about 4.4 GB. More threads add no room, and a worker that pushes the total past the limit aborts the whole process. So the
// quota is what is left of that one heap, never the machine's free memory, and no thread gets a heap limit of its own (a
// limit would only turn a long session into one that cannot open).

/** Heap a fold needs per byte it holds (current segment + records not yet read). Placeholder until measured on mac1. */
export const FOLD_HEAP_MULTIPLIER = 4;
/** Heap kept free for the main thread and the renderer bridges while folds run. Placeholder until measured on mac1. */
export const FOLD_HEAP_MARGIN_BYTES = 512 * 1024 * 1024;
/** Longest the main thread waits for an estimate; a slower one counts as unknown. */
export const FOLD_ESTIMATE_TIMEOUT_MS = 1_000;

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

/**
 * (current segment bytes + record bytes after the committed head) × multiplier. A session never folded counts its whole
 * record. Anything unreadable, or slower than FOLD_ESTIMATE_TIMEOUT_MS, is Infinity: it then runs only when nothing else does.
 */
export async function estimateFoldHeap(request: FoldRequest): Promise<number> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<number>(resolve => { timer = setTimeout(() => resolve(Infinity), FOLD_ESTIMATE_TIMEOUT_MS); });
  try {
    return await Promise.race([heldBytes(request).then(bytes => bytes * FOLD_HEAP_MULTIPLIER, () => Infinity), late]);
  } finally { clearTimeout(timer); }
}

async function heldBytes(request: FoldRequest): Promise<number> {
  // Loaded here, not at import: the pool should not pull the display store and its native module into every importer.
  const { sessionDisplayDirectory } = await import('./display-store');
  const directory = sessionDisplayDirectory(request.userData, request.sessionId);
  const stored = await committedHead(directory);
  const recordPath = request.locator.recordPath ?? stored?.head.source.path;
  if (!recordPath) return Infinity;
  const recordBytes = (await stat(recordPath)).size;
  const segmentBytes = stored?.segmentFile ? (await stat(join(directory, stored.segmentFile)).catch(() => null))?.size ?? 0 : 0;
  return segmentBytes + Math.max(0, recordBytes - (stored?.head.sourceBytes ?? 0));
}

async function committedHead(directory: string): Promise<{ head: DisplayHead; segmentFile: string | null } | null> {
  const file = join(directory, 'directory.sqlite');
  if (!(await stat(file).catch(() => null))) return null;
  const { default: Database } = await import('better-sqlite3');
  // Read-only and timeout 0: a writer holding the directory makes this throw (⇒ unknown), never block the main thread.
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
  try {
    const row = db.prepare('SELECT json FROM head WHERE id = 1').get() as { json: string | null } | undefined;
    if (!row?.json) return null;
    const head = JSON.parse(row.json) as DisplayHead;
    const segment = head.currentSegment === null ? undefined : db.prepare('SELECT file FROM segments WHERE generation = ? AND number = ?')
      .get(head.generation, head.currentSegment) as { file: string } | undefined;
    return { head, segmentFile: segment?.file ?? null };
  } finally { db.close(); }
}
