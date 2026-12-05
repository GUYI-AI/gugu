import { Worker } from 'node:worker_threads';
import type { TimelineArchive } from '@gugu/session-core/session-record';
import { desktopWorkerPath } from '../../worker-manifest';
import type { FoldReply, FoldRequest } from './fold';

type Pending = {
  resolve(archive: TimelineArchive | null): void;
  reject(error: Error): void;
  sessionId: string;
  startedAt: number | null;
  fileBytes: number | null;
};

export type FoldClient = {
  /** The record folded off the main thread (`fold.ts`), ready for `createSessionTimeline({ archive })`; null when it has no resume point. */
  fold(request: FoldRequest): Promise<TimelineArchive | null>;
  dispose(): Promise<void>;
};

/** One fold thread, started on first use; opens running at once share it, each holding its resident turns only. */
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
    const spawnedAt = Date.now();
    const own = new Worker(desktopWorkerPath('session-timeline-fold'), { name: 'session-timeline-fold' });
    own.once('online', () => info?.('openTrace', { where: 'fold-thread', event: 'online', ms: Date.now() - spawnedAt }));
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
      fail(error);
      void own.terminate();
    });
    own.on('exit', (code) => {
      if (worker !== own) return;
      worker = null;
      fail(new Error(`Session timeline fold thread exited (${code})`));
    });
    own.unref();
    return own;
  }
  return {
    fold(request) {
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
        try { own.postMessage({ id, request }); } catch (error) { pending.delete(id); reject(error as Error); }
      });
    },
    async dispose() {
      const own = worker;
      worker = null;
      fail(new Error('Session timeline fold is shutting down'));
      if (own) await own.terminate();
    },
  };
}
