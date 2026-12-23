import Database from 'better-sqlite3';
import type { Worker } from 'node:worker_threads';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { SessionTimeline } from '@gugu/session-core/session-record';
import { sqlite } from '@main/db/client';
import { resolveDatabasePath } from '@main/db/path';
import { startDesktopWorker } from '@main/worker-manifest';
import { log } from '@main/lib/logger';
import { readIndexState, sessionIndexPath, type TurnRow } from './store';
import type { IndexCommand, IndexReply, IndexSource } from './worker';

type IndexResult = Extract<IndexReply, { result: string }>['result'];
type Waiter = { resolve: (result: IndexResult) => void; reject: (error: Error) => void };
let worker: Worker | undefined;
let reader: Database.Database | undefined;
let indexReady = false;
let nextId = 0;
const waiters = new Map<number, Waiter>();
const followers = new Set<() => void>();
// A thread that ended (out of its heap: @@@worker-heap) is started again by the next request, after a wait that doubles
// with each end in a row, so a read that ends it every time does not end it in a loop.
const RESTART_MS = 1000;
const RESTART_MAX_MS = 60_000;
let ends = 0;
let restartAt = 0;

function startWorker(): Worker {
  const own = startDesktopWorker('session-index', { workerData: { database: resolveDatabasePath() } });
  const fail = (error: Error) => {
    if (worker !== own) return;
    worker = undefined;
    ends += 1;
    const wait = Math.min(RESTART_MS * 2 ** (ends - 1), RESTART_MAX_MS);
    restartAt = Date.now() + wait;
    log.warn('sessionIndex: worker ended; the next request starts another', {
      error: error.message, code: (error as NodeJS.ErrnoException).code, ends, restartInMs: wait, pending: waiters.size });
    for (const waiter of waiters.values()) waiter.reject(error);
    waiters.clear();
  };
  own.on('message', (reply: IndexReply) => {
    const waiter = waiters.get(reply.id);
    if (!waiter) return;
    waiters.delete(reply.id);
    if ('error' in reply) waiter.reject(Object.assign(new Error(reply.error), { name: reply.name }));
    else {
      indexReady = true;
      ends = 0;
      waiter.resolve(reply.result);
    }
  });
  own.on('error', fail);
  own.on('exit', code => fail(new Error(`Session index worker exited (${code})`)));
  own.unref();
  return own;
}

async function run(command: IndexCommand): Promise<IndexResult> {
  const wait = worker ? 0 : restartAt - Date.now();
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  const own = worker ??= startWorker();
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    waiters.set(id, { resolve, reject });
    try { own.postMessage({ id, command }); }
    catch (error) { waiters.delete(id); reject(error); }
  });
}

function readIndex(): Database.Database | undefined {
  if (!indexReady) return;
  return reader ??= new Database(sessionIndexPath(sqlite.name), { readonly: true, timeout: 0 });
}

export function removeSessionFromIndex(sessionId: string) { return run({ kind: 'delete', sessionId }); }

export async function prepareSessionIndex(): Promise<void> {
  if (!indexReady) await run({ kind: 'ready' });
}

export async function stopSessionIndex(): Promise<void> {
  for (const stop of followers) stop();
  const own = worker;
  try {
    // The worker replies in order. Flush timeline changes before closing its database.
    if (own && waiters.size) await run({ kind: 'ready' });
  } finally {
    if (worker === own) worker = undefined;
    if (own) await own.terminate();
    reader?.close();
    reader = undefined;
    indexReady = false;
  }
}

export function sessionIndexed(sessionId: string): boolean {
  const index = readIndex();
  if (!index) return sqlite.prepare('SELECT 1 FROM kv WHERE key = ?').get(`session-index:${sessionId}`) !== undefined;
  const state = readIndexState(index, sessionId);
  return state !== undefined && state.retry_at === null;
}

export function sessionIndexDue(sessionId: string, now: number): boolean {
  const index = readIndex();
  if (!index) return !sessionIndexed(sessionId);
  const state = readIndexState(index, sessionId);
  return !state || (state.retry_at !== null && state.retry_at <= now);
}

export function indexedTurnCount(sessionId: string): number {
  return ((readIndex() ?? sqlite).prepare('SELECT count(*) AS n FROM session_index_turns WHERE session_id = ?').get(sessionId) as { n: number }).n;
}

export function lastIndexedTurn(sessionId: string): TurnRow | null {
  return (readIndex() ?? sqlite).prepare(`SELECT turn_id, started_at, ended_at, initiator, outcome_kind, outcome_message FROM session_index_turns
    WHERE session_id = ? ORDER BY started_at IS NULL, started_at DESC LIMIT 1`).get(sessionId) as TurnRow | undefined ?? null;
}

function indexSessionRecord(sessionId: string, source: IndexSource, options?: { backfill?: boolean; force?: boolean; respectRetry?: boolean }): Promise<IndexResult> {
  return run({ kind: 'read', sessionId, source, ...options });
}

/** A session's record as it is, and as the fold process folds it (`foldedIndexSources`). */
export type IndexSources = { plain(): IndexSource; folded(): Promise<IndexSource> };

/**
 * The record indexed from the fold's archive, the fold asked for only when the record changed since it was indexed:
 * the worker compares the record's stamp first, and a fold for an index already current would be wasted.
 */
export async function indexFoldedRecord(sessionId: string, sources: IndexSources, options?: { backfill?: boolean; force?: boolean; respectRetry?: boolean }): Promise<IndexResult> {
  if (!options?.force) {
    const checked = await run({ kind: 'read', sessionId, source: sources.plain(), ...options, check: true });
    if (checked !== 'stale') return checked;
  }
  return indexSessionRecord(sessionId, await sources.folded(), options);
}

const FLUSH_MS = 500;

/** The interactive timeline publishes changes; the worker owns all search projection and writes. */
export function followSessionIndex(sessionId: string, timeline: SessionTimeline, sources: IndexSources): () => void {
  const changed = new Map<string, TranscriptTurn>();
  const removed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reset = false;
  let initial = true;
  let opening: string | undefined;
  const report = (error: unknown) => log.warn('sessionIndex: update failed', { sessionId, error: String(error) });
  const requestSnapshot = (force: boolean) => indexFoldedRecord(sessionId, sources, { force, backfill: true });
  // What came since the last flush is taken at once: batches that come while a snapshot is read go to the next one.
  const flush = () => {
    timer = undefined;
    const turns = new Map(changed);
    const gone = new Set(removed);
    const whole = initial || reset;
    const force = reset;
    initial = false;
    reset = false;
    changed.clear();
    removed.clear();
    void flushed(turns, gone, whole, force).catch(report);
  };
  const flushed = async (turns: Map<string, TranscriptTurn>, gone: Set<string>, whole: boolean, force: boolean) => {
    let complete = false;
    if (whole) {
      // Before the first journal commit a folded read sees the native name of the active turn. The live
      // timeline already hides that alias, so it cannot publish a removal for it. Use its complete view.
      const { turns: [first], hasOlder, runtime } = await timeline.getSnapshot({ limit: 1 });
      if (first && !hasOlder && first.id === runtime?.activeTurnId) {
        opening = first.id;
        turns.clear();
        turns.set(first.id, first);
        complete = true;
      } else {
        opening = undefined;
        void requestSnapshot(force).catch(report);
      }
    }
    if (opening && turns.get(opening)?.outcome) {
      // The closing patch can be just an outcome; retain the opening messages under the same name.
      const first = (await timeline.getSnapshot()).turns.find(turn => turn.id === opening);
      if (first) turns.set(opening, first);
      opening = undefined;
    }
    if (turns.size || gone.size) await run({ kind: 'update', sessionId, turns: [...turns.values()], removed: [...gone], complete });
  };
  timer = setTimeout(flush, FLUSH_MS);
  const stop = timeline.subscribe(timeline.getCursor(), result => {
    if (!result.ok) {
      reset = true;
      changed.clear();
      removed.clear();
    } else {
      for (const id of result.batch.removedTurnIds) { changed.delete(id); removed.add(id); }
      for (const turn of result.batch.turns) { changed.set(turn.id, turn); removed.delete(turn.id); }
    }
    timer ??= setTimeout(flush, FLUSH_MS);
  });
  const unfollow = () => {
    if (!followers.delete(unfollow)) return;
    stop();
    if (timer) { clearTimeout(timer); flush(); }
    // A reference the record had not caught up with yet (still `waiting`, its turn held out of the checkpoint,
    // @@@no-resident-turns) is never asked again once nobody follows this session and it goes on to be archived
    // (`indexSessionsInBackground` never revisits an archived one). A last read here, while the record is at its
    // latest, gives it a final chance to fill such a reference in before that window closes. No `force`: the cheap
    // stamp check (`worker.ts`) skips it when nothing changed, and a stamp it cannot trust (`null`, a native source
    // whose path it could not resolve) already reads as stale, so the one case this matters for is not skipped.
    // `backfill: false`: archiving sets `archived_at` before this session's entry (and so this follower) closes, and
    // a backfill read refuses an archived row (`worker.ts`) — this one read must not.
    void indexFoldedRecord(sessionId, sources, {}).catch(report);
  };
  followers.add(unfollow);
  return unfollow;
}
