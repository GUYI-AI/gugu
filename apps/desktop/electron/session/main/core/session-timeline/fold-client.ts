import type { HostTurnEnds } from '@gugu/session-core/session-record/host-turn-end';
import type { ManagedProcess, ProcessHost } from '@gugu/session-wire/process';
import { desktopWorkerPath } from '../../worker-manifest';
import { resolveDatabasePath } from '@main/db/path';
import type { FoldRequest } from './fold';
import { FoldFeed } from './fold-feed';
import { FOLD_DATABASE_ENV, type FeedCall, type FoldError, type FoldMessage, type FoldReply } from './fold-protocol';
import type { FoldLane } from './fold-schedule';
import type { Conversion, ConversionVerdict } from './journal-convert';

type Pending = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  sessionId: string | null;
  /** The process reads for it now: its turn came (`began`), or it is a call of a live fold, which waits for none. */
  reads: string | null;
  startedAt: number | null;
  fileBytes: number | null;
};

/**
 * The fold process itself failed (it exited, ran out of memory, or is shutting down), not the record it was reading.
 * `reading`: the sessions it was reading a source of when it ended; none when it was not reading for a request (a live
 * fold follows its record by itself).
 */
export class FoldProcessError extends Error {
  override name = 'FoldProcessError';
  readonly reading: readonly string[];
  constructor(message: string, options: ErrorOptions & { reading?: readonly string[] } = {}) {
    super(message, options);
    this.reading = options.reading ?? [];
  }
}

/** How much of what the fold process last wrote to stderr is kept, to say why it ended (V8's out-of-memory report). */
const STDERR_TAIL_CHARS = 4096;

export type FoldClient = {
  /**
   * Both sources read to now in the fold process and its checkpoint written (`fold.ts`), for the index to read; a fold
   * the session has open there writes its own. `lane`: who waits for it (`fold-schedule.ts`).
   */
  fold(request: FoldRequest, lane: FoldLane): Promise<void>;
  /**
   * The session's fold kept live in the fold process, as a timeline reads it (`FoldFeed`). `failed`: its sources failed,
   * or the process did (`FoldProcessError`); the feed is stale from then on, and its reader opens the session again.
   */
  open(request: FoldRequest, options: { hostEnds?: HostTurnEnds; failed(error: Error): void }): Promise<FoldFeed>;
  /** The session's archive, the folder of `checkpoint`, removed by the process between the session's folds; it alone removes it. */
  drop(checkpoint: string): Promise<void>;
  /** The session's v1 journal converted and checked in the fold process (`journal-convert.ts`): the verdict. */
  convert(request: FoldRequest, conversion: Conversion): Promise<ConversionVerdict>;
  dispose(): Promise<void>;
};

/**
 * One fold process, started on first use: the folds asked for once and the live ones of the open sessions. It ending
 * (its heap ran out, it crashed) fails what was asked of it and the feeds it kept (`FoldProcessError`), with the sessions
 * it was folding said in the log; the next request starts another.
 */
export function createFoldClient(warn: (message: string, detail: Record<string, unknown>) => void,
  info?: (message: string, detail: Record<string, unknown>) => void, host?: ProcessHost): FoldClient {
  let running: Promise<ManagedProcess> | null = null;
  /** Which process `running` is: one that ends after another was started (or after `dispose`) says nothing. */
  let generation = 0;
  let nextId = 0;
  const pending = new Map<number, Pending>();
  const feeds = new Map<number, { feed: FoldFeed; sessionId: string; failed(error: Error): void }>();
  const fail = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    for (const { failed } of feeds.values()) failed(error);
    feeds.clear();
  };
  /** The sessions the process held when it ended: those it was folding, and those it kept live. */
  const held = () => ({
    folding: [...pending.values()].flatMap(({ sessionId, fileBytes }) => sessionId ? [{ sessionId, fileBytes }] : []),
    open: [...new Set([...feeds.values()].map(({ sessionId }) => sessionId))],
  });
  const reading = () => [...new Set([...pending.values()].flatMap(({ reads }) => reads ?? []))];
  const receive = (reply: FoldReply) => {
    if ('warning' in reply) { warn('sessionTimeline: fold process', { warning: reply.warning }); return; }
    if ('feed' in reply) {
      const live = feeds.get(reply.feed);
      if (!live) return;
      if ('push' in reply) live.feed.receive(reply.push);
      else {
        feeds.delete(reply.feed);
        live.failed(errorFrom(reply.failed));
      }
      return;
    }
    const request = pending.get(reply.id);
    if (!request) return;
    if ('began' in reply) { request.reads = request.sessionId; return; }
    if ('started' in reply) {
      request.fileBytes = reply.started.fileBytes;
      request.startedAt = reply.started.at;
      info?.('sessionTimeline: fold started', { sessionId: request.sessionId, fileBytes: request.fileBytes, workerStartedAt: request.startedAt });
      return;
    }
    pending.delete(reply.id);
    if ('error' in reply) request.reject(errorFrom(reply.error));
    else if ('folded' in reply) request.resolve(undefined);
    else if ('opened' in reply) request.resolve(reply.opened);
    else request.resolve(reply.result);
  };
  async function start(own: number): Promise<ManagedProcess> {
    // @@@fold-heap - the process holds the open sessions' tails and folds at most the schedule's widths at once
    // (`fold-schedule.ts`); a fold's heap does not grow with its record. @@@fold-process - a process, not a thread of
    // the main process: a thread whose heap runs out inside native code (a string handed to fs, say) aborts the whole
    // process, whatever its own cap; a process of its own ends alone.
    // The host's database, for the prompt receipts the fold names turns by (`native-prompt-receipt-keys.ts`).
    const child = await (host ?? (await import('@main/harness-worker-host')).harnessWorkerHost).spawn({
      entry: desktopWorkerPath('session-timeline-fold'),
      env: { ...process.env, [FOLD_DATABASE_ENV]: resolveDatabasePath() },
      // Started again by the next request, never by itself: what it was asked is failed to its askers first.
      supervision: { restart: 'never' },
    });
    let stderr = '';
    const errors: string[] = [];
    child.onStdio((stream, chunk) => { if (stream === 'stderr') stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS); });
    child.onMessage((reply) => receive(reply as FoldReply));
    // An error of the process or its pipes is said as it comes and kept for its end; only its exit ends it: Electron's
    // utility process says a V8 fatal error (out of memory) before it exits, and the exit still carries the signal.
    child.onError((error) => {
      errors.push(String(error));
      warn('sessionTimeline: fold process error', { error: String(error), ...held() });
    });
    child.onExit((exit) => {
      if (own !== generation) return;
      generation += 1;
      running = null;
      warn('sessionTimeline: fold process ended', { code: exit.code, signal: exit.signal ?? null, errors, ...held(), stderr });
      fail(new FoldProcessError(`Session timeline fold process exited (${exit.signal ?? exit.code})`, { reading: reading() }));
      void child.dispose();
    });
    return child;
  }
  const post = (message: FoldMessage) => {
    const own = running;
    if (!own) return;
    void own.then((process) => process.send(message)).catch((error: unknown) => warn('sessionTimeline: fold process unreachable', { error: String(error) }));
  };
  /** A request answered by the process; `sessionId`: a fold, logged as it starts and finishes. */
  function ask(message: (id: number) => FoldMessage, sessionId: string | null, reads: string | null = null): Promise<unknown> {
    const own = running ??= start(generation);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const finished = (success: boolean, error?: Error) => sessionId && info?.('sessionTimeline: fold finished', {
        sessionId, fileBytes: entry.fileBytes, success, durationMs: entry.startedAt === null ? 0 : Date.now() - entry.startedAt,
        started: entry.startedAt !== null, errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? error?.name,
      });
      const entry: Pending = { sessionId, reads, startedAt: null, fileBytes: null,
        resolve: value => { finished(true); resolve(value); }, reject: error => { finished(false, error); reject(error); } };
      pending.set(id, entry);
      const refused = (what: string, error: unknown) => {
        pending.delete(id);
        entry.reject(new FoldProcessError(`Session timeline fold process ${what}: ${(error as Error).message}`, { cause: error }));
      };
      // @@@fold-exit - only the exit ends the process: a send it refuses (it is going, its exit not yet said) fails this
      // request alone, and its exit, when it comes, fails what it held. Only a process that never started is forgotten
      // here: no exit will come for it.
      own.then((process) => {
        try { process.send(message(id)); } catch (error) { refused('unreachable', error); }
      }, (error: unknown) => {
        if (running === own) running = null;
        refused('not started', error);
      });
    });
  }
  /**
   * @@@feed-of-its-process - a feed speaks only to the process that opened it: each process numbers its feeds from 1, and
   * a feed let go of after its process ended would close, or read, another session's feed in the next one.
   */
  const linkTo = (own: Promise<ManagedProcess> | null, sessionId: string) => ({
    post: (message: FoldMessage) => { if (running === own) post(message); },
    async call(feed: number, call: FeedCall): Promise<unknown> {
      if (running !== own) throw new FoldProcessError('Session timeline fold process of this feed ended');
      return ask((id) => ({ id, feed, call }), null, sessionId);
    },
    // A process that ended writes nothing more: its feed closes as it is (that exit failed the feed already).
    async close(feed: number): Promise<void> {
      if (!running || running !== own) return;
      feeds.delete(feed);
      await ask((id) => ({ id, feed, close: true }), null).catch((error: unknown) => {
        if (!(error instanceof FoldProcessError)) throw error;
      });
    },
  });
  return {
    async fold(request, lane) {
      await ask((id) => ({ id, fold: request, lane }), request.sessionId);
    },
    async convert(request, conversion) {
      return await ask((id) => ({ id, convert: request, conversion }), request.sessionId) as ConversionVerdict;
    },
    async open(request, options) {
      const opened = await ask((id) => ({ id, open: request }), request.sessionId) as ConstructorParameters<typeof FoldFeed>[1];
      const feed = new FoldFeed(opened.feed, opened, linkTo(running, request.sessionId), options.hostEnds);
      feeds.set(feed.id, { feed, sessionId: request.sessionId, failed: options.failed });
      return feed;
    },
    async drop(checkpoint) {
      // Started if it is not running: only it removes a session's archive, in the session's queue.
      await ask((id) => ({ id, drop: checkpoint }), null);
    },
    async dispose() {
      const own = running;
      running = null;
      generation += 1;
      fail(new FoldProcessError('Session timeline fold is shutting down'));
      if (own) await own.then((process) => process.dispose(), () => {});
    },
  };
}

/** An error the fold process sent, as it was thrown there: its name, and a journal's link it could not reach. */
function errorFrom({ name, message, link }: FoldError): Error {
  return Object.assign(new Error(message), { name }, link !== undefined ? { link } : {});
}
