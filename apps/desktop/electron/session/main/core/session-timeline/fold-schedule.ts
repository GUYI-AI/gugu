/**
 * Which folds the fold thread starts now (`fold-worker.ts`).
 *
 * Two lanes: `open`, a reader opening the session waits for it; `index`, the search index asked and nobody waits. Each
 * lane runs at most its width of folds at once (`FOLD_LANE_WIDTH`), in the order asked, and one session never folds
 * twice at once. So:
 * - at most the two widths' sum of folds run, and a fold's heap does not grow with its record (`fold.ts`): the thread's
 *   heap is bounded by that many folds, however many sessions open at once;
 * - an open waits only for earlier opens and for a fold of its own session already running, never for the index;
 * - a session's folds run in the order asked, each going on from the checkpoint the one before wrote.
 */
export type FoldLane = 'open' | 'index';
export type FoldJob = { session: string; lane: FoldLane };

/**
 * How many folds each lane runs at once. Two opens: a session clicked while a large one folds shows in about a second
 * instead of after that whole fold (measured: 1.2 s against 6.4–7.6 s behind a 1.55 GB record). The fold thread's
 * heap is capped (`fold-client.ts`), so a wider lane makes folds share that cap, not raise it.
 */
export const FOLD_LANE_WIDTH: Readonly<Record<FoldLane, number>> = { open: 2, index: 1 };

/** The queued jobs to start now, given those running; `queued` is in the order asked. */
export function startable<J extends FoldJob>(queued: readonly J[], running: readonly FoldJob[],
  width: Readonly<Record<FoldLane, number>> = FOLD_LANE_WIDTH): J[] {
  const busy: Record<FoldLane, number> = { open: 0, index: 0 };
  for (const job of running) busy[job.lane] += 1;
  const sessions = new Set(running.map((job) => job.session));
  const start: J[] = [];
  for (const job of queued) {
    if (busy[job.lane] < width[job.lane] && !sessions.has(job.session)) {
      start.push(job);
      busy[job.lane] += 1;
    }
    // A session's later folds stay behind its earlier one, started or not.
    sessions.add(job.session);
  }
  return start;
}
