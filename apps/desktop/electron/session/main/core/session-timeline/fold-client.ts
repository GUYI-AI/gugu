import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { TimelineArchive } from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import { desktopWorkerPath } from '../../worker-manifest';
import type { FoldAck, FoldReply, FoldRequest } from './fold';

type Pending = {
  input: FoldRequest;
  resolve(archive: TimelineArchive | null): void;
  reject(error: Error): void;
  head?: TimelineArchive;
  expected?: number;
  turns: TranscriptTurn[];
  queuedAt: number;
  queueMs: number;
  startedAt: number | null;
  fileBytes: number | null;
  checkpointFailed?: boolean;
};

export const FOLD_WORKER_RESOURCE_LIMITS = { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 32 };
export const FOLD_TOO_LARGE = 'ERR_SESSION_TIMELINE_FOLD_TOO_LARGE';

function workerFailure(error: Error): Error {
  if ((error as NodeJS.ErrnoException).code !== 'ERR_WORKER_OUT_OF_MEMORY') return error;
  return Object.assign(new Error('The session record is too long to fold at the moment', { cause: error }), { code: FOLD_TOO_LARGE });
}

export type FoldClient = {
  /** The record folded off the main thread (`fold.ts`), ready for `createSessionTimeline({ archive })`; null when it has no resume point. */
  fold(request: FoldRequest): Promise<TimelineArchive | null>;
  dispose(): Promise<void>;
};

/** One fold at a time, through its checkpoint write: an OOM belongs to that request, not the opens waiting behind it. */
export function createFoldClient(warn: (message: string, detail: Record<string, unknown>) => void,
  spawn = (scratch: string) => new Worker(desktopWorkerPath('session-timeline-fold'), {
    name: 'session-timeline-fold', resourceLimits: FOLD_WORKER_RESOURCE_LIMITS, workerData: { recordIndexDirectory: scratch },
  }), info?: (message: string, detail: Record<string, unknown>) => void): FoldClient {
  let worker: Worker | null = null;
  let nextId = 0;
  let active: number | null = null;
  let disposed = false;
  const pending = new Map<number, Pending>();
  const stopping = new Set<Promise<unknown>>();
  const scratches = new Map<Worker, string>();
  const terminate = (own: Worker) => {
    const done = own.terminate().catch((error: unknown) => {
      warn('sessionTimeline: fold thread cleanup failed', { error: String(error) });
    }).then(() => rm(scratches.get(own)!, { recursive: true, force: true }).catch((error: unknown) => {
      warn('sessionTimeline: decoder scratch cleanup failed', { error: String(error) });
    })).finally(() => { stopping.delete(done); scratches.delete(own); });
    stopping.add(done);
    return done;
  };
  const fail = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  const finish = (id: number, request: Pending) => {
    pending.delete(id);
    const head = request.head!;
    request.resolve({ ...head, parser: { ...head.parser, transcript: { ...head.parser.transcript, committed: request.turns } } });
  };
  function next(): void {
    if (disposed || active !== null) return;
    const entry = pending.entries().next().value;
    if (!entry) return;
    const [id, request] = entry;
    let own: Worker;
    try { own = worker ??= start(); }
    catch (error) { pending.delete(id); request.reject(error as Error); next(); return; }
    active = id;
    request.queueMs = Date.now() - request.queuedAt;
    own.ref();
    try { own.postMessage({ id, request: request.input }); }
    catch (error) { lost(own, error as Error); }
  }
  function lost(own: Worker, error: Error): void {
    if (worker !== own) return;
    worker = null;
    const id = active;
    active = null;
    if (id !== null) {
      const request = pending.get(id);
      pending.delete(id);
      request?.reject(workerFailure(error));
    }
    void terminate(own);
    next();
  }
  function complete(id: number, request: Pending): void {
    if (request.head) finish(id, request);
    else { pending.delete(id); request.resolve(null); }
    active = null;
    worker?.unref();
    next();
  }
  function start(): Worker {
    const scratch = join(tmpdir(), `session-record-fold-${randomUUID()}`);
    const own = spawn(scratch);
    scratches.set(own, scratch);
    own.on('message', (reply: FoldReply) => {
      if (worker !== own) return;
      const request = pending.get(reply.id);
      if (!request || reply.id !== active) return;
      if ('warning' in reply) { request.checkpointFailed = true; warn('sessionTimeline: fold thread', { warning: reply.warning }); return; }
      if ('started' in reply) {
        request.fileBytes = reply.started.fileBytes;
        request.startedAt = reply.started.at;
        info?.('sessionTimeline: fold started', { sessionId: request.input.sessionId, fileBytes: request.fileBytes,
          workerStartedAt: request.startedAt, queueMs: request.queueMs });
      } else if ('error' in reply) {
        pending.delete(reply.id);
        request.reject(Object.assign(new Error(reply.error.message), { name: reply.error.name }));
        active = null;
        own.unref();
        next();
      } else if ('complete' in reply) {
        complete(reply.id, request);
      } else if ('archive' in reply) {
        request.expected = 0;
      } else {
        if ('head' in reply) {
          request.head = reply.head;
          request.expected = reply.turns;
        } else {
          for (const turn of reply.turns) request.turns.push(turn);
        }
        if (request.turns.length === request.expected) return;
        // After this turn of the event loop, so whatever waits on the main thread runs between two slices.
        setImmediate(() => {
          if (worker === own && active === reply.id) own.postMessage({ id: reply.id, ack: true } satisfies FoldAck);
        });
      }
    });
    own.on('error', (error) => lost(own, error));
    own.on('exit', (code) => lost(own, new Error(`Session timeline fold thread exited (${code})`)));
    own.unref();
    return own;
  }
  return {
    fold(request) {
      if (disposed) return Promise.reject(new Error('Session timeline fold is shutting down'));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const finished = (success: boolean, error?: Error) => info?.('sessionTimeline: fold finished', {
          sessionId: request.sessionId, fileBytes: own.fileBytes, success: success && !own.checkpointFailed,
          checkpointFailed: own.checkpointFailed,
          durationMs: own.startedAt === null ? 0 : Date.now() - own.startedAt,
          started: own.startedAt !== null, errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? error?.name,
        });
        const own: Pending = { input: request, turns: [], queuedAt: Date.now(), queueMs: 0, startedAt: null, fileBytes: null,
          resolve: archive => { finished(true); resolve(archive); }, reject: error => { finished(false, error); reject(error); } };
        pending.set(id, own);
        next();
      });
    },
    async dispose() {
      disposed = true;
      const own = worker;
      worker = null;
      active = null;
      fail(new Error('Session timeline fold is shutting down'));
      if (own) await terminate(own);
      await Promise.all(stopping);
    },
  };
}
