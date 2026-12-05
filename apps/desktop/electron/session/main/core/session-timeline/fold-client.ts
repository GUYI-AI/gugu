import { Worker } from 'node:worker_threads';
import type { TimelineArchive } from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import { desktopWorkerPath } from '../../worker-manifest';
import type { FoldAck, FoldReply, FoldRequest } from './fold';
import {
  FOLD_HEAP_MARGIN_BYTES, FOLD_HEAP_RECHECK_FOR_MS, FOLD_HEAP_RECHECK_MS, FoldHeapShortError, estimateFoldHeap, foldHeapQuota, mainHeap, type FoldHeapReading,
} from './fold-admission';

type Job = {
  id: number;
  request: FoldRequest;
  resolve(archive: TimelineArchive | null): void;
  reject(error: Error): void;
  head?: TimelineArchive;
  expected?: number;
  turns: TranscriptTurn[];
  startedAt: number | null;
  /** Heap this fold is expected to need, read from its record before admission. */
  estimate?: number;
  waitLogged?: boolean;
};

/** A thread and the fold it runs, from admission until the thread reports the fold `done` and is ended. */
type Slot = { worker: Worker | null; job: Job | null };

export type FoldClient = {
  /** The record folded off the main thread (`fold.ts`), ready for `createSessionTimeline({ archive })`; null when it has no resume point. */
  fold(request: FoldRequest): Promise<TimelineArchive | null>;
  dispose(): Promise<void>;
};

export type FoldAdmission = {
  threads: number;
  /** Heap a fold is expected to need (fold-admission.ts). */
  estimate(request: FoldRequest): number | Promise<number>;
  /** Heap kept free beside the folds (fold-admission.ts). */
  marginBytes: number;
  mainHeap(): Pick<FoldHeapReading, 'limit' | 'mainUsed'>;
};

const defaultAdmission = (): FoldAdmission => ({ threads: 1, estimate: estimateFoldHeap, marginBytes: FOLD_HEAP_MARGIN_BYTES, mainHeap });

/**
 * Fold threads admitted by the shared heap quota (fold-admission.ts @@@fold-heap-quota); the app runs one. Each thread runs
 * one fold at a time, so a thread's heap belongs to one record. Waiting folds start in arrival order: the first in line
 * starts when its estimate fits the quota and no running fold writes the same checkpoint, and later ones never pass it.
 * With nothing running, a fold that does not fit is refused, and `heapFreed` is called once the quota has room again.
 */
export function createFoldClient(warn: (message: string, detail: Record<string, unknown>) => void,
  info?: (message: string, detail: Record<string, unknown>) => void,
  heapFreed?: () => void,
  admission: FoldAdmission = defaultAdmission(),
  spawn = () => new Worker(desktopWorkerPath('session-timeline-fold'), { name: 'session-timeline-fold' })): FoldClient {
  const slots: Slot[] = Array.from({ length: admission.threads }, () => ({ worker: null, job: null }));
  const queue: Job[] = [];
  let nextId = 0;
  let disposed = false;
  let pumping = false;
  let pumpAgain = false;
  let recheck: { timer: ReturnType<typeof setInterval>; since: number; estimate: number } | null = null;

  /** After a refusal: tell `heapFreed` once the quota has room for the smallest refused fold, or give up after the bound. */
  function awaitRoom(estimate: number): void {
    if (recheck) { recheck.estimate = Math.min(recheck.estimate, estimate); return; }
    if (!heapFreed) return;
    const timer = setInterval(() => void headroom().then(({ available }) => {
      if (recheck?.timer !== timer) return;
      const room = available >= recheck.estimate;
      if (!room && Date.now() - recheck.since < FOLD_HEAP_RECHECK_FOR_MS) return;
      clearInterval(timer);
      recheck = null;
      if (room) heapFreed!();
      else warn('sessionTimeline: fold heap still short; refused sessions open again when reopened', { availableBytes: available });
    }, (error: unknown) => warn('sessionTimeline: fold heap recheck failed', { error: String(error) })), FOLD_HEAP_RECHECK_MS);
    timer.unref?.();
    recheck = { timer, since: Date.now(), estimate };
  }

  /** Only the fold this thread was running fails; the other threads keep going. */
  function lost(slot: Slot, own: Worker, error: Error): void {
    if (slot.worker !== own) return;
    slot.worker = null;
    const job = slot.job;
    slot.job = null;
    job?.reject(error);
    pump();
  }

  function start(slot: Slot): Worker {
    const own = spawn();
    own.on('message', (reply: FoldReply) => {
      const job = slot.job;
      if (slot.worker !== own || !job || job.id !== reply.id) return;
      const detail = { requestId: reply.id, sessionId: job.request.sessionId };
      if ('done' in reply) {
        // An idle thread keeps the fold's garbage until a collection that may not come for minutes (1.19 GB measured after
        // the longest record); ending it returns that heap to the shared cage now, and the next fold starts a fresh one.
        slot.job = null;
        slot.worker = null;
        void own.terminate();
        pump();
      } else if ('warning' in reply) {
        warn('sessionTimeline: fold thread', { ...detail, warning: reply.warning });
      } else if ('started' in reply) {
        job.startedAt = reply.started.at;
        info?.('sessionTimeline: fold started', { ...detail, estimateBytes: job.estimate, workerStartedAt: job.startedAt });
      } else if ('error' in reply) {
        job.reject(Object.assign(new Error(reply.error.message), { name: reply.error.name }));
      } else if ('archive' in reply) {
        job.resolve(null);
      } else {
        if ('head' in reply) {
          job.head = reply.head;
          job.expected = reply.turns;
        } else {
          for (const turn of reply.turns) job.turns.push(turn);
        }
        if (job.turns.length === job.expected) {
          const head = job.head!;
          job.resolve({ ...head, parser: { ...head.parser, transcript: { ...head.parser.transcript, committed: job.turns } } });
          return;
        }
        // After this turn of the event loop, so whatever waits on the main thread runs between two slices.
        setImmediate(() => own.postMessage({ id: reply.id, ack: true } satisfies FoldAck));
      }
    });
    own.on('error', (error) => {
      if (slot.worker !== own) return;
      lost(slot, own, error);
      void own.terminate();
    });
    own.on('exit', code => lost(slot, own, new Error(`Session timeline fold thread exited (${code})`)));
    own.unref();
    return own;
  }

  /** The quota, and what is left of it once the running folds may still grow to their estimates. */
  async function headroom(): Promise<{ quota: number; available: number }> {
    const live = slots.filter(slot => slot.worker);
    const used = await Promise.all(live.map(slot => slot.worker!.getHeapStatistics().then(heap => heap.used_heap_size, () => 0)));
    const quota = foldHeapQuota({ ...admission.mainHeap(), workerUsed: used }, admission.marginBytes);
    const claimed = live.reduce((sum, slot, index) => slot.job ? sum + Math.max(0, slot.job.estimate! - used[index]!) : sum, 0);
    return { quota, available: quota - claimed };
  }

  function dispatch(slot: Slot, job: Job, detail: Record<string, unknown>): void {
    queue.shift();
    let own: Worker;
    try { own = slot.worker ??= start(slot); }
    catch (error) { job.reject(error as Error); return; }
    slot.job = job;
    info?.('sessionTimeline: fold admitted', { requestId: job.id, sessionId: job.request.sessionId, ...detail });
    try { own.postMessage({ id: job.id, request: job.request }); }
    catch (error) { slot.job = null; job.reject(error as Error); }
  }

  /** One admission pass at a time; anything that changes the pool asks for another pass. */
  function pump(): void {
    if (disposed) return;
    if (pumping) { pumpAgain = true; return; }
    pumping = true;
    void admit().catch((error: unknown) => warn('sessionTimeline: fold admission failed', { error: String(error) }))
      .finally(() => {
        pumping = false;
        if (pumpAgain) { pumpAgain = false; pump(); }
      });
  }

  async function admit(): Promise<void> {
    while (!disposed && queue.length > 0) {
      const slot = slots.find(candidate => !candidate.job);
      if (!slot) return;
      const job = queue[0]!;
      // One writer per checkpoint file: a second fold of the same record waits for the first to finish its write.
      if (slots.some(candidate => candidate.job?.request.checkpoint === job.request.checkpoint)) return;
      job.estimate ??= await admission.estimate(job.request);
      const estimate = job.estimate;
      const running = slots.filter(candidate => candidate.job).length;
      const { quota, available } = await headroom();
      if (disposed || queue[0] !== job || slot.job) continue;
      if (estimate > available && running === 0) {
        // Nothing else would free heap: waiting here would keep the session loading for good, folding it aborts the app.
        queue.shift();
        info?.('sessionTimeline: fold refused for heap', { requestId: job.id, sessionId: job.request.sessionId,
          estimateBytes: estimate, quotaBytes: quota, availableBytes: available });
        job.reject(new FoldHeapShortError(`Not enough heap to fold this session now (${Math.round(available / 2 ** 20)} MB free)`));
        awaitRoom(estimate);
        continue;
      }
      if (estimate > available) {
        if (!job.waitLogged) {
          job.waitLogged = true;
          info?.('sessionTimeline: fold waiting for heap', { requestId: job.id, sessionId: job.request.sessionId,
            estimateBytes: estimate, quotaBytes: quota, availableBytes: available, running });
        }
        return;
      }
      dispatch(slot, job, { running, estimateBytes: estimate, quotaBytes: quota, availableBytes: available });
    }
  }

  return {
    fold(request) {
      if (disposed) return Promise.reject(new Error('Session timeline fold is shutting down'));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        let settled = false;
        const finished = (success: boolean, error?: Error) => {
          settled = true;
          info?.('sessionTimeline: fold finished', {
            requestId: id, sessionId: request.sessionId, estimateBytes: job.estimate, success,
            durationMs: job.startedAt === null ? 0 : Date.now() - job.startedAt,
            started: job.startedAt !== null, errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? error?.name,
          });
        };
        const job: Job = { id, request, turns: [], startedAt: null,
          resolve: archive => { if (settled) return; finished(true); resolve(archive); },
          reject: error => { if (settled) return; finished(false, error); reject(error); } };
        queue.push(job);
        pump();
      });
    },
    async dispose() {
      disposed = true;
      if (recheck) clearInterval(recheck.timer);
      recheck = null;
      const error = new Error('Session timeline fold is shutting down');
      for (const job of queue.splice(0)) job.reject(error);
      const stopping: Promise<unknown>[] = [];
      for (const slot of slots) {
        const own = slot.worker, job = slot.job;
        slot.worker = null;
        slot.job = null;
        job?.reject(error);
        if (own) stopping.push(own.terminate());
      }
      await Promise.all(stopping);
    },
  };
}
