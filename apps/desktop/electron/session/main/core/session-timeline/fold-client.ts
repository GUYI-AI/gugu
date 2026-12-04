import { Worker } from 'node:worker_threads';
import type { DisplayHead } from '@gugu/session-core/session-record/display-contract';
import { desktopWorkerPath } from '../../worker-manifest';
import type { DisplayLeaseSession } from './display-lease';
import type { FoldJob, FoldRequest, FoldWorkerMessage, FoldWorkerReply } from './fold';
import {
  estimateFoldHeap, FOLD_PRIORITY_ORDER, foldHeapQuota, foldThreadCount, mainHeap, type FoldHeapReading,
} from './fold-admission';

type Job = {
  id: number;
  sessionId: string;
  message: FoldJob;
  rank: number;
  /** Heap this fold is expected to need; undefined while the estimate is still being read. */
  estimate?: number;
  resolve(head: DisplayHead): void;
  reject(error: Error): void;
  startedAt: number | null;
  fileBytes: number | null;
  checkpointFailed?: boolean;
  waitLogged?: boolean;
};

type Slot = { worker: Worker | null; job: Job | null };

export type FoldClient = {
  /** The worker returns only the committed display head. */
  fold(request: FoldRequest, repair?: FoldJob['repair']): Promise<DisplayHead>;
  maintain(session: DisplayLeaseSession): void;
  dispose(): Promise<void>;
};

export type FoldAdmission = {
  threads: number;
  estimate(request: FoldRequest): Promise<number>;
  mainHeap(): Pick<FoldHeapReading, 'limit' | 'mainUsed'>;
};

const defaultAdmission = (): FoldAdmission => ({ threads: foldThreadCount(), estimate: estimateFoldHeap, mainHeap });

/**
 * A pool of fold threads (fold-admission.ts @@@fold-heap-quota). Each thread runs one fold at a time, so a thread's heap
 * belongs to one session. Waiting folds start in priority order; the first in line starts when its estimate fits the quota,
 * and later ones never pass it. With nothing running the first in line always starts, however large.
 */
export function createFoldClient(warn: (message: string, detail: Record<string, unknown>) => void,
  spawn = () => new Worker(desktopWorkerPath('session-timeline-fold'), { name: 'session-timeline-fold' }),
  info?: (message: string, detail: Record<string, unknown>) => void,
  spawnMaintenance = () => new Worker(desktopWorkerPath('session-timeline-fold'), {
    name: 'session-display-maintenance', workerData: { displayMaintenance: true },
  }),
  admission: FoldAdmission = defaultAdmission()): FoldClient {
  const slots: Slot[] = Array.from({ length: admission.threads }, () => ({ worker: null, job: null }));
  const queue: Job[] = [];
  let maintenance: Worker | null = null;
  let nextId = 0;
  let disposed = false;
  let pumping = false;
  let pumpAgain = false;
  const stopping = new Set<Promise<unknown>>();

  function terminate(own: Worker): void {
    const done = own.terminate().catch((error: unknown) => {
      warn('sessionTimeline: fold thread cleanup failed', { error: String(error) });
    }).finally(() => stopping.delete(done));
    stopping.add(done);
  }

  /** Only the fold this thread was running fails; the other threads keep going. */
  function lost(slot: Slot, own: Worker, error: Error, terminateWorker: boolean): void {
    if (slot.worker !== own) return;
    slot.worker = null;
    const job = slot.job;
    slot.job = null;
    job?.reject(error);
    if (terminateWorker) terminate(own);
    pump();
  }

  function end(slot: Slot, own: Worker): void {
    slot.job = null;
    own.unref();
    pump();
  }

  function start(slot: Slot): Worker {
    const own = spawn();
    own.on('message', (reply: FoldWorkerReply) => {
      if (slot.worker !== own) return;
      if ('maintenance' in reply) {
        maintain(reply.maintenance);
        return;
      }
      const job = slot.job;
      if (!job || job.id !== reply.id) return;
      const detail = { requestId: reply.id, sessionId: job.sessionId };
      if ('warning' in reply) {
        job.checkpointFailed = true;
        warn('sessionTimeline: fold thread', { ...detail, warning: reply.warning });
      } else if ('started' in reply) {
        job.fileBytes = reply.started.fileBytes;
        job.startedAt = reply.started.at;
        info?.('sessionTimeline: fold started', { ...detail, fileBytes: job.fileBytes, workerStartedAt: job.startedAt });
      } else {
        if ('error' in reply) job.reject(Object.assign(new Error(reply.error.message), { name: reply.error.name }));
        else job.resolve(reply.head);
        end(slot, own);
      }
    });
    own.on('error', error => lost(slot, own, error, true));
    own.on('exit', code => lost(slot, own, new Error(`Session timeline fold thread exited (${code})`), false));
    own.unref();
    return own;
  }

  function estimate(job: Job): Promise<number> {
    return admission.estimate(job.message.request).catch((error: unknown) => {
      warn('sessionTimeline: fold estimate failed', { requestId: job.id, sessionId: job.sessionId, error: String(error) });
      return Infinity;
    });
  }

  /** The quota, and what is left of it once the running folds may still grow to their estimates. */
  async function headroom(): Promise<{ quota: number; available: number }> {
    const live = slots.filter(slot => slot.worker);
    const used = await Promise.all(live.map(slot => slot.worker!.getHeapStatistics().then(heap => heap.used_heap_size, () => 0)));
    const quota = foldHeapQuota({ ...admission.mainHeap(), workerUsed: used });
    const claimed = live.reduce((sum, slot, index) =>
      slot.job ? sum + Math.max(0, (slot.job.estimate ?? Infinity) - used[index]!) : sum, 0);
    return { quota, available: quota - claimed };
  }

  function dispatch(slot: Slot, job: Job, detail: Record<string, unknown>): void {
    queue.splice(queue.indexOf(job), 1);
    let own: Worker;
    try { own = slot.worker ??= start(slot); }
    catch (error) { job.reject(error as Error); return; }
    slot.job = job;
    own.ref();
    info?.('sessionTimeline: fold admitted', { requestId: job.id, sessionId: job.sessionId,
      priority: job.message.request.priority ?? 'opened', estimateBytes: job.estimate ?? null, ...detail });
    try { own.postMessage(job.message); }
    catch (error) { end(slot, own); job.reject(error as Error); }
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
      const running = slots.filter(candidate => candidate.job).length;
      if (running === 0) {
        // Nothing to share the heap with: start now, whatever its size. The estimate only bounds who may join it.
        if (job.estimate === undefined) void estimate(job).then(bytes => { job.estimate = bytes; pump(); });
        dispatch(slot, job, { running: 0, quotaBytes: null });
        continue;
      }
      job.estimate ??= await estimate(job);
      if (disposed || queue[0] !== job || slot.job) continue;
      const { quota, available } = await headroom();
      if (disposed || queue[0] !== job || slot.job) continue;
      if (job.estimate > available) {
        if (!job.waitLogged) {
          job.waitLogged = true;
          info?.('sessionTimeline: fold waiting for heap', { requestId: job.id, sessionId: job.sessionId,
            estimateBytes: job.estimate, quotaBytes: quota, availableBytes: available, running });
        }
        return;
      }
      dispatch(slot, job, { running, quotaBytes: quota, availableBytes: available });
    }
  }

  function startMaintenance(): Worker {
    const own = spawnMaintenance();
    own.on('message', (reply: FoldWorkerReply) => {
      if (maintenance === own && 'maintenance' in reply && reply.error) {
        warn('sessionTimeline: display maintenance failed', { sessionId: reply.maintenance.sessionId, error: reply.error });
      }
    });
    own.on('error', error => {
      if (maintenance !== own) return;
      maintenance = null;
      warn('sessionTimeline: display maintenance worker failed', { error: String(error) });
      terminate(own);
    });
    own.on('exit', () => { if (maintenance === own) maintenance = null; });
    own.unref();
    return own;
  }

  function maintain(session: DisplayLeaseSession): void {
    if (disposed) return;
    try { (maintenance ??= startMaintenance()).postMessage({ maintenance: session } satisfies FoldWorkerMessage); }
    catch (error) { warn('sessionTimeline: display maintenance request failed', { sessionId: session.sessionId, error: String(error) }); }
  }

  return {
    async fold(request, repair) {
      if (disposed) throw new Error('Session timeline fold is shutting down');
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const finished = (success: boolean, error?: Error) => info?.('sessionTimeline: fold finished', {
          requestId: id, sessionId: request.sessionId, fileBytes: job.fileBytes, success: success && !job.checkpointFailed,
          checkpointFailed: job.checkpointFailed, durationMs: job.startedAt === null ? 0 : Date.now() - job.startedAt,
          started: job.startedAt !== null, errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? error?.name,
        });
        const job: Job = { id, sessionId: request.sessionId, startedAt: null, fileBytes: null,
          message: { id, request, ...(repair ? { repair } : {}) },
          rank: FOLD_PRIORITY_ORDER[request.priority ?? 'opened'],
          resolve: head => { finished(true); resolve(head); }, reject: error => { finished(false, error); reject(error); } };
        // Stable: after every waiting fold of the same or a more urgent priority.
        const at = queue.findIndex(waiting => waiting.rank > job.rank);
        queue.splice(at === -1 ? queue.length : at, 0, job);
        pump();
      });
    },
    maintain,
    async dispose() {
      disposed = true;
      const error = new Error('Session timeline fold is shutting down');
      for (const job of queue.splice(0)) job.reject(error);
      for (const slot of slots) {
        const own = slot.worker, job = slot.job;
        slot.worker = null;
        slot.job = null;
        job?.reject(error);
        if (own) terminate(own);
      }
      const collector = maintenance;
      maintenance = null;
      if (collector) terminate(collector);
      await Promise.all(stopping);
    },
  };
}
