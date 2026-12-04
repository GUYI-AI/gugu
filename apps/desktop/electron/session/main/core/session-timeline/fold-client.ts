import { Worker } from 'node:worker_threads';
import type { TimelineArchive } from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import { desktopWorkerPath } from '../../worker-manifest';
import type { FoldAck, FoldReply, FoldRequest } from './fold';
import { FOLD_HEAP_PER_FOLD_BYTES, foldHeapQuota, foldThreadCount, mainHeap, type FoldHeapReading } from './fold-admission';

type Job = {
  id: number;
  request: FoldRequest;
  resolve(archive: TimelineArchive | null): void;
  reject(error: Error): void;
  head?: TimelineArchive;
  expected?: number;
  turns: TranscriptTurn[];
  startedAt: number | null;
  fileBytes: number | null;
  waitLogged?: boolean;
};

/** A thread and the fold it runs, from admission until the thread reports the fold `done`. */
type Slot = { worker: Worker | null; job: Job | null };

export type FoldClient = {
  /** The record folded off the main thread (`fold.ts`), ready for `createSessionTimeline({ archive })`; null when it has no resume point. */
  fold(request: FoldRequest): Promise<TimelineArchive | null>;
  dispose(): Promise<void>;
};

export type FoldAdmission = {
  threads: number;
  /** Heap one fold is expected to need (fold-admission.ts). */
  estimateBytes: number;
  mainHeap(): Pick<FoldHeapReading, 'limit' | 'mainUsed'>;
};

const defaultAdmission = (): FoldAdmission => ({ threads: foldThreadCount(), estimateBytes: FOLD_HEAP_PER_FOLD_BYTES, mainHeap });

/**
 * A pool of fold threads (fold-admission.ts @@@fold-heap-quota). Each thread runs one fold at a time, so a thread's heap
 * belongs to one record. Waiting folds start in arrival order: the first in line starts when its estimate fits the quota
 * and no running fold writes the same checkpoint, and later ones never pass it. With nothing running the first in line
 * always starts.
 */
export function createFoldClient(warn: (message: string, detail: Record<string, unknown>) => void,
  info?: (message: string, detail: Record<string, unknown>) => void,
  admission: FoldAdmission = defaultAdmission(),
  spawn = () => new Worker(desktopWorkerPath('session-timeline-fold'), { name: 'session-timeline-fold' })): FoldClient {
  const slots: Slot[] = Array.from({ length: admission.threads }, () => ({ worker: null, job: null }));
  const queue: Job[] = [];
  let nextId = 0;
  let disposed = false;
  let pumping = false;
  let pumpAgain = false;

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
        slot.job = null;
        pump();
      } else if ('warning' in reply) {
        warn('sessionTimeline: fold thread', { ...detail, warning: reply.warning });
      } else if ('started' in reply) {
        job.fileBytes = reply.started.fileBytes;
        job.startedAt = reply.started.at;
        info?.('sessionTimeline: fold started', { ...detail, fileBytes: job.fileBytes, workerStartedAt: job.startedAt });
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
    const quota = foldHeapQuota({ ...admission.mainHeap(), workerUsed: used });
    const claimed = live.reduce((sum, slot, index) => slot.job ? sum + Math.max(0, admission.estimateBytes - used[index]!) : sum, 0);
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
      const running = slots.filter(candidate => candidate.job).length;
      if (running === 0) {
        // Nothing to share the heap with: start now. The estimate only bounds who may join it.
        dispatch(slot, job, { running: 0, quotaBytes: null });
        continue;
      }
      const { quota, available } = await headroom();
      if (disposed || queue[0] !== job || slot.job) continue;
      if (admission.estimateBytes > available) {
        if (!job.waitLogged) {
          job.waitLogged = true;
          info?.('sessionTimeline: fold waiting for heap', { requestId: job.id, sessionId: job.request.sessionId,
            estimateBytes: admission.estimateBytes, quotaBytes: quota, availableBytes: available, running });
        }
        return;
      }
      dispatch(slot, job, { running, quotaBytes: quota, availableBytes: available });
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
            requestId: id, sessionId: request.sessionId, fileBytes: job.fileBytes, success,
            durationMs: job.startedAt === null ? 0 : Date.now() - job.startedAt,
            started: job.startedAt !== null, errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? error?.name,
          });
        };
        const job: Job = { id, request, turns: [], startedAt: null, fileBytes: null,
          resolve: archive => { if (settled) return; finished(true); resolve(archive); },
          reject: error => { if (settled) return; finished(false, error); reject(error); } };
        queue.push(job);
        pump();
      });
    },
    async dispose() {
      disposed = true;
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
