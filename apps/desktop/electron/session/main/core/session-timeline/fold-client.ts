import type { Worker } from 'node:worker_threads';
import type { HostTurnEnds } from '@gugu/session-core/session-record/host-turn-end';
import { startDesktopWorker } from '../../worker-manifest';
import { resolveDatabasePath } from '@main/db/path';
import type { FoldRequest } from './fold';
import { FoldFeed } from './fold-feed';
import type { FeedCall, FoldMessage, FoldReply } from './fold-protocol';
import type { FoldLane } from './fold-schedule';

type Pending = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  sessionId: string | null;
  startedAt: number | null;
  fileBytes: number | null;
};

/** The fold thread itself failed (it exited, ran out of memory, or is shutting down), not the record it was reading. */
export class FoldThreadError extends Error {
  override name = 'FoldThreadError';
}

export type FoldClient = {
  /**
   * Both sources read to now on the fold thread and its checkpoint written (`fold.ts`), for the index to read; a fold
   * the session has open there writes its own. `lane`: who waits for it (`fold-schedule.ts`).
   */
  fold(request: FoldRequest, lane: FoldLane): Promise<void>;
  /**
   * The session's fold kept live on the fold thread, as a timeline reads it (`FoldFeed`). `failed`: its sources failed,
   * or the thread did; the feed is stale from then on, and its reader opens the session again.
   */
  open(request: FoldRequest, options: { hostEnds?: HostTurnEnds; failed(error: Error): void }): Promise<FoldFeed>;
  dispose(): Promise<void>;
};

/** One fold thread, started on first use: the folds asked for once and the live ones of the open sessions. */
export function createFoldClient(warn: (message: string, detail: Record<string, unknown>) => void,
  info?: (message: string, detail: Record<string, unknown>) => void): FoldClient {
  let worker: Worker | null = null;
  let nextId = 0;
  const pending = new Map<number, Pending>();
  const feeds = new Map<number, { feed: FoldFeed; failed(error: Error): void }>();
  const fail = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    for (const { failed } of feeds.values()) failed(error);
    feeds.clear();
  };
  function start(): Worker {
    // @@@fold-heap - the thread holds the open sessions' tails and folds at most the schedule's widths at once
    // (`fold-schedule.ts`); a fold's heap does not grow with its record. Its heap is capped (@@@worker-heap): uncapped,
    // it grows as if memory were free, and the process ran out of memory with the main thread at 2.9 GB.
    // The host's database, for the prompt receipts the fold names turns by (`native-prompt-receipt-keys.ts`).
    const own = startDesktopWorker('session-timeline-fold', { workerData: { database: resolveDatabasePath() } });
    own.on('message', (reply: FoldReply) => {
      if ('warning' in reply) { warn('sessionTimeline: fold thread', { warning: reply.warning }); return; }
      if ('feed' in reply) {
        const live = feeds.get(reply.feed);
        if (!live) return;
        if ('push' in reply) live.feed.receive(reply.push);
        else {
          feeds.delete(reply.feed);
          live.failed(Object.assign(new Error(reply.failed.message), { name: reply.failed.name }));
        }
        return;
      }
      const request = pending.get(reply.id);
      if (!request) return;
      if ('started' in reply) {
        request.fileBytes = reply.started.fileBytes;
        request.startedAt = reply.started.at;
        info?.('sessionTimeline: fold started', { sessionId: request.sessionId, fileBytes: request.fileBytes, workerStartedAt: request.startedAt });
        return;
      }
      pending.delete(reply.id);
      if ('error' in reply) request.reject(Object.assign(new Error(reply.error.message), { name: reply.error.name }));
      else if ('folded' in reply) request.resolve(undefined);
      else if ('opened' in reply) request.resolve(reply.opened);
      else request.resolve(reply.result);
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
  const post = (message: FoldMessage) => {
    if ('close' in message) feeds.delete(message.feed);
    const own = worker;
    if (!own) return;
    try { own.postMessage(message); } catch (error) { warn('sessionTimeline: fold thread unreachable', { error: String(error) }); }
  };
  /** A request answered by the thread; `sessionId`: a fold, logged as it starts and finishes. */
  function ask(message: (id: number) => FoldMessage, sessionId: string | null): Promise<unknown> {
    const own = worker ??= start();
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const finished = (success: boolean, error?: Error) => sessionId && info?.('sessionTimeline: fold finished', {
        sessionId, fileBytes: entry.fileBytes, success, durationMs: entry.startedAt === null ? 0 : Date.now() - entry.startedAt,
        started: entry.startedAt !== null, errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? error?.name,
      });
      const entry: Pending = { sessionId, startedAt: null, fileBytes: null,
        resolve: value => { finished(true); resolve(value); }, reject: error => { finished(false, error); reject(error); } };
      pending.set(id, entry);
      try { own.postMessage(message(id)); } catch (error) {
        pending.delete(id);
        entry.reject(new FoldThreadError(`Session timeline fold thread unreachable: ${(error as Error).message}`, { cause: error }));
      }
    });
  }
  const link = { post, call: (feed: number, call: FeedCall) => ask((id) => ({ id, feed, call }), null) };
  return {
    async fold(request, lane) {
      await ask((id) => ({ id, fold: request, lane }), request.sessionId);
    },
    async open(request, options) {
      const opened = await ask((id) => ({ id, open: request }), request.sessionId) as ConstructorParameters<typeof FoldFeed>[1];
      const feed = new FoldFeed(opened.feed, opened, link, options.hostEnds);
      feeds.set(feed.id, { feed, failed: options.failed });
      return feed;
    },
    async dispose() {
      const own = worker;
      worker = null;
      fail(new FoldThreadError('Session timeline fold is shutting down'));
      if (own) await own.terminate();
    },
  };
}
