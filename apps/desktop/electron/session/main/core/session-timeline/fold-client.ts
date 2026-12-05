import { Worker } from 'node:worker_threads';
import type { TimelineArchive } from '@gugu/session-core/session-record';
import { desktopWorkerPath } from '../../worker-manifest';
import type { FoldReply, FoldRequest } from './fold';
import type { FoldLane } from './fold-schedule';

type Pending = {
  resolve(archive: TimelineArchive | null): void;
  reject(error: Error): void;
  sessionId: string;
  startedAt: number | null;
  fileBytes: number | null;
};

/** The fold thread itself failed (it exited, ran out of memory, or is shutting down), not the record it was reading. */
export class FoldThreadError extends Error {
  override name = 'FoldThreadError';
}

export type FoldClient = {
  /**
   * The record folded off the main thread (`fold.ts`), ready for `createSessionTimeline({ archive })`; null when it has
   * no resume point. `lane`: who waits for it, a reader opening the session or the index (`fold-schedule.ts`).
   */
  fold(request: FoldRequest, lane: FoldLane): Promise<TimelineArchive | null>;
  dispose(): Promise<void>;
};

/** One fold thread, started on first use; it runs at most one fold for opens and one for the index at a time. */
export function createFoldClient(warn: (message: string, detail: Record<string, unknown>) => void,
  info?: (message: string, detail: Record<string, unknown>) => void): FoldClient {
  let worker: Worker | null = null;
  let nextId = 0;
  const pending = new Map<number, Pending>();
  const fail = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  function start(): Worker {
    // @@@fold-heap - three folds run at most (`fold-schedule.ts`), and a fold's heap does not grow with its record: a fold
    // of a 3 GB record peaks at 108–136 MB under this limit. Without a limit of its own, this thread's heap grows as if
    // memory were free (~320 MB for that same fold, ~500 MB measured once), and the process ran out of memory with the
    // main thread at 2.9 GB and folds side by side at 0.8 GB.
    const own = new Worker(desktopWorkerPath('session-timeline-fold'), { name: 'session-timeline-fold',
      resourceLimits: { maxOldGenerationSizeMb: 512 } });
    own.on('message', (reply: FoldReply) => {
      if ('warning' in reply) { warn('sessionTimeline: fold thread', { warning: reply.warning }); return; }
      const request = pending.get(reply.id);
      if (!request) return;
      if ('started' in reply) {
        request.fileBytes = reply.started.fileBytes;
        request.startedAt = reply.started.at;
        info?.('sessionTimeline: fold started', { sessionId: request.sessionId, fileBytes: request.fileBytes,
          workerStartedAt: request.startedAt });
      } else if ('error' in reply) {
        pending.delete(reply.id);
        request.reject(Object.assign(new Error(reply.error.message), { name: reply.error.name }));
      } else {
        pending.delete(reply.id);
        request.resolve(reply.archive);
      }
    });
    own.on('error', (error) => {
      if (worker !== own) return;
      worker = null;
      fail(new FoldThreadError(`Session timeline fold thread failed: ${error.message}`, { cause: error }));
      void own.terminate();
    });
    own.on('exit', (code) => {
      if (worker !== own) return;
      worker = null;
      fail(new FoldThreadError(`Session timeline fold thread exited (${code})`));
    });
    own.unref();
    return own;
  }
  return {
    fold(request, lane) {
      const own = worker ??= start();
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const finished = (success: boolean, error?: Error) => info?.('sessionTimeline: fold finished', {
          sessionId: request.sessionId, fileBytes: entry.fileBytes, success,
          durationMs: entry.startedAt === null ? 0 : Date.now() - entry.startedAt,
          started: entry.startedAt !== null, errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? error?.name,
        });
        const entry: Pending = { sessionId: request.sessionId, startedAt: null, fileBytes: null,
          resolve: archive => { finished(true); resolve(archive); }, reject: error => { finished(false, error); reject(error); } };
        pending.set(id, entry);
        try { own.postMessage({ id, request, lane }); } catch (error) {
          pending.delete(id);
          entry.reject(new FoldThreadError(`Session timeline fold thread unreachable: ${(error as Error).message}`, { cause: error }));
        }
      });
    },
    async dispose() {
      const own = worker;
      worker = null;
      fail(new FoldThreadError('Session timeline fold is shutting down'));
      if (own) await own.terminate();
    },
  };
}
