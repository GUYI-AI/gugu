import { Worker } from 'node:worker_threads';
import type { DisplayHead } from '@gugu/session-core/session-record/display-contract';
import { desktopWorkerPath } from '../../worker-manifest';
import type { DisplayLeaseSession } from './display-lease';
import type { FoldJob, FoldRequest, FoldWorkerMessage, FoldWorkerReply } from './fold';

type Pending = {
  sessionId: string;
  resolve(head: DisplayHead): void;
  reject(error: Error): void;
  startedAt: number | null;
  fileBytes: number | null;
  checkpointFailed?: boolean;
};

export type FoldClient = {
  /** The worker returns only the committed display head. */
  fold(request: FoldRequest, repair?: FoldJob['repair']): Promise<DisplayHead>;
  maintain(session: DisplayLeaseSession): void;
  dispose(): Promise<void>;
};

/** One lazy worker. Requests for different sessions share it and interleave their reads. */
export function createFoldClient(warn: (message: string, detail: Record<string, unknown>) => void,
  spawn = () => new Worker(desktopWorkerPath('session-timeline-fold'), { name: 'session-timeline-fold' }),
  info?: (message: string, detail: Record<string, unknown>) => void,
  spawnMaintenance = () => new Worker(desktopWorkerPath('session-timeline-fold'), {
    name: 'session-display-maintenance', workerData: { displayMaintenance: true },
  })): FoldClient {
  let worker: Worker | null = null;
  let maintenance: Worker | null = null;
  let nextId = 0;
  let disposed = false;
  const pending = new Map<number, Pending>();
  const stopping = new Set<Promise<unknown>>();

  function terminate(own: Worker): void {
    const done = own.terminate().catch((error: unknown) => {
      warn('sessionTimeline: fold thread cleanup failed', { error: String(error) });
    }).finally(() => stopping.delete(done));
    stopping.add(done);
  }

  function fail(error: Error): void {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  }

  function lost(own: Worker, error: Error, terminateWorker: boolean): void {
    if (worker !== own) return;
    worker = null;
    fail(error);
    if (terminateWorker) terminate(own);
  }

  function end(own: Worker, id: number): void {
    pending.delete(id);
    if (pending.size === 0) own.unref();
  }

  function start(): Worker {
    const own = spawn();
    own.on('message', (reply: FoldWorkerReply) => {
      if (worker !== own) return;
      if ('maintenance' in reply) {
        maintain(reply.maintenance);
        return;
      }
      const entry = pending.get(reply.id);
      if (!entry) return;
      const detail = { requestId: reply.id, sessionId: entry.sessionId };
      if ('warning' in reply) {
        entry.checkpointFailed = true;
        warn('sessionTimeline: fold thread', { ...detail, warning: reply.warning });
      } else if ('started' in reply) {
        entry.fileBytes = reply.started.fileBytes;
        entry.startedAt = reply.started.at;
        info?.('sessionTimeline: fold started', { ...detail, fileBytes: entry.fileBytes, workerStartedAt: entry.startedAt });
      } else {
        end(own, reply.id);
        if ('error' in reply) entry.reject(Object.assign(new Error(reply.error.message), { name: reply.error.name }));
        else entry.resolve(reply.head);
      }
    });
    own.on('error', error => lost(own, error, true));
    own.on('exit', code => lost(own, new Error(`Session timeline fold thread exited (${code})`), false));
    own.unref();
    return own;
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
          requestId: id, sessionId: request.sessionId, fileBytes: entry.fileBytes, success: success && !entry.checkpointFailed,
          checkpointFailed: entry.checkpointFailed, durationMs: entry.startedAt === null ? 0 : Date.now() - entry.startedAt,
          started: entry.startedAt !== null, errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? error?.name,
        });
        const entry: Pending = { sessionId: request.sessionId, startedAt: null, fileBytes: null,
          resolve: head => { finished(true); resolve(head); }, reject: error => { finished(false, error); reject(error); } };
        let own: Worker;
        try { own = worker ??= start(); }
        catch (error) { entry.reject(error as Error); return; }
        pending.set(id, entry);
        own.ref();
        try { own.postMessage({ id, request, ...(repair ? { repair } : {}) } satisfies FoldJob); }
        catch (error) { end(own, id); entry.reject(error as Error); }
      });
    },
    maintain,
    async dispose() {
      disposed = true;
      const own = worker;
      worker = null;
      fail(new Error('Session timeline fold is shutting down'));
      if (own) terminate(own);
      const collector = maintenance;
      maintenance = null;
      if (collector) terminate(collector);
      await Promise.all(stopping);
    },
  };
}
