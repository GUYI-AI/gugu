/**
 * Which folds the fold thread starts now (`fold-worker.ts`).
 *
 * Two lanes: `open`, a reader opening the session waits for it; `index`, the search index asked and nobody waits. Each
 * lane runs one fold at a time, in the order asked, and one session never folds twice at once. So:
 * - at most two folds run, and a fold's heap does not grow with its record (`fold.ts`): the thread's heap is bounded by
 *   two folds, however many sessions open at once;
 * - an open waits only for earlier opens and for a fold of its own session already running, never for the index;
 * - a session's folds run in the order asked, each going on from the checkpoint the one before wrote.
 */
export type FoldLane = 'open' | 'index';
export type FoldJob = { session: string; lane: FoldLane };

/** The queued jobs to start now, given those running; `queued` is in the order asked. */
export function startable<J extends FoldJob>(queued: readonly J[], running: readonly FoldJob[]): J[] {
  const lanes = new Set(running.map((job) => job.lane));
  const sessions = new Set(running.map((job) => job.session));
  const start: J[] = [];
  for (const job of queued) {
    if (!lanes.has(job.lane) && !sessions.has(job.session)) {
      start.push(job);
      lanes.add(job.lane);
    }
    // A session's later folds stay behind its earlier one, started or not.
    sessions.add(job.session);
  }
  return start;
}
