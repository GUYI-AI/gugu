import Database from 'better-sqlite3';
import { Worker } from 'node:worker_threads';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { SessionTimeline } from '@gugu/session-core/session-record';
import { sqlite } from '@main/db/client';
import { resolveDatabasePath } from '@main/db/path';
import { desktopWorkerPath } from '@main/worker-manifest';
import { log } from '@main/lib/logger';
import type { DisplayRepairPosition } from '../session-timeline/display-repair';
import { nativePromptSearchPrefix } from '../sessions/native-prompt-receipt-keys';
import { readIndexState, sessionIndexPath, type TurnRow } from './store';
import type { IndexCommand, IndexPreparation, IndexReply, IndexSource } from './worker';

type IndexResult = Extract<IndexReply, { result: string }>['result'];
type Waiter = {
  resolve: (result: IndexResult) => void;
  reject: (error: Error) => void;
  promise: Promise<IndexResult>;
  display?: IndexSource & { sessionId: string };
};
let worker: Worker | undefined;
let reader: Database.Database | undefined;
let indexReady = false;
let nextId = 0;
const waiters = new Map<number, Waiter>();
const followers = new Set<() => void>();
const refreshingReceipts = new Map<string, Promise<void>>();

function startWorker(): Worker {
  const own = new Worker(desktopWorkerPath('session-index'), { workerData: { database: resolveDatabasePath() }, name: 'session-index' });
  const fail = (error: Error) => {
    if (worker !== own) return;
    worker = undefined;
    for (const waiter of waiters.values()) waiter.reject(error);
    waiters.clear();
  };
  own.on('message', (reply: IndexReply) => {
    const waiter = waiters.get(reply.id);
    if (!waiter) return;
    if ('prepare' in reply) {
      void prepareIndexDisplay(own, reply.id, waiter, reply.repair);
      return;
    }
    waiters.delete(reply.id);
    if ('error' in reply) waiter.reject(Object.assign(new Error(reply.error), { name: reply.name }));
    else {
      indexReady = true;
      waiter.resolve(reply.result);
    }
  });
  own.on('error', fail);
  own.on('exit', code => fail(new Error(`Session index worker exited (${code})`)));
  own.unref();
  return own;
}

async function prepareIndexDisplay(own: Worker, id: number, waiter: Waiter, repair?: DisplayRepairPosition): Promise<void> {
  let reply: IndexPreparation;
  try {
    if (!waiter.display) throw new Error('Search worker requested preparation outside a record read');
    const { prepareSessionDisplayForIndex } = await import('../session-timeline/record-timeline');
    const ready = await prepareSessionDisplayForIndex(waiter.display, repair);
    reply = { id, prepared: ready && { userData: ready.userData } };
  } catch (error) {
    reply = { id, error: error instanceof Error ? error.message : String(error), name: error instanceof Error ? error.name : 'Error' };
  }
  if (own !== worker || waiters.get(id) !== waiter) return;
  try { own.postMessage(reply); }
  catch (error) {
    waiters.delete(id);
    waiter.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

async function run(command: IndexCommand, display?: Waiter['display']): Promise<IndexResult> {
  const own = worker ??= startWorker();
  const id = ++nextId;
  const waiter = Promise.withResolvers<IndexResult>();
  waiters.set(id, { ...waiter, display });
  try { own.postMessage({ id, command }); }
  catch (error) { waiters.delete(id); waiter.reject(error); }
  return waiter.promise;
}

/** Display readers finish in the worker before its request settles. */
export async function waitForSessionIndexDisplayReaders(sessionId?: string): Promise<void> {
  const running = [...waiters.values()].filter(one => one.display && (sessionId === undefined || one.display.sessionId === sessionId));
  const refreshes = sessionId === undefined ? [...refreshingReceipts.values()] : [refreshingReceipts.get(sessionId)];
  await Promise.allSettled([...running.map(one => one.promise), ...refreshes]);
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
  return !state || pendingReceipts(sessionId, 1).length > 0 || (state.retry_at !== null && state.retry_at <= now);
}

export function indexedTurnCount(sessionId: string): number {
  return ((readIndex() ?? sqlite).prepare('SELECT count(*) AS n FROM session_index_turns WHERE session_id = ?').get(sessionId) as { n: number }).n;
}

export function lastIndexedTurn(sessionId: string): TurnRow | null {
  return (readIndex() ?? sqlite).prepare(`SELECT turn_id, started_at, ended_at, initiator, outcome_kind, outcome_message FROM session_index_turns
    WHERE session_id = ? ORDER BY started_at IS NULL, started_at DESC LIMIT 1`).get(sessionId) as TurnRow | undefined ?? null;
}

export async function indexSessionRecord(sessionId: string, source: IndexSource, options?: { backfill?: boolean; force?: boolean; respectRetry?: boolean }): Promise<IndexResult> {
  if (!source.locator && !source.journal) return 'unchanged';
  if (sessionIndexed(sessionId)) await flushIndexReceipts(sessionId, source);
  const result = await run({ kind: 'read', sessionId, ...options }, { sessionId, ...source });
  if (result === 'indexed') await flushIndexReceipts(sessionId, source);
  return result;
}

export async function refreshSessionIndexReceipts(sessionId: string): Promise<void> {
  if (!indexReady || !sessionIndexed(sessionId)) return;
  const { indexSource, locateRow, readSessionRow } = await import('../session-timeline/session-rows');
  const row = readSessionRow(sessionId, { includeArchived: true });
  if (row) await flushIndexReceipts(sessionId, indexSource(row, locateRow(row)));
}

function pendingReceipts(sessionId: string, limit: number): { key: string; value: string }[] {
  const from = nativePromptSearchPrefix(sessionId);
  return sqlite.prepare<[string, string, number], { key: string; value: string }>(
    'SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key LIMIT ?',
  ).all(from, from.slice(0, -1) + ';', limit);
}

function flushIndexReceipts(sessionId: string, source: IndexSource): Promise<void> {
  const prior = refreshingReceipts.get(sessionId);
  if (prior) return prior;
  if (!source.locator && !source.journal) return Promise.resolve();
  const flush = (async () => {
    const prefix = nativePromptSearchPrefix(sessionId);
    const clear = sqlite.prepare<[string, string]>('DELETE FROM kv WHERE key = ? AND value = ?');
    for (;;) {
      const pending = pendingReceipts(sessionId, 20);
      if (!pending.length) return;
      const receipts = pending.map(({ key }) => key.slice(prefix.length));
      const result = await run({ kind: 'read', sessionId, receipts }, { sessionId, ...source });
      if (result !== 'indexed') return;
      sqlite.transaction(() => {
        for (const { key, value } of pending) clear.run(key, value);
      })();
    }
  })().finally(() => refreshingReceipts.delete(sessionId));
  refreshingReceipts.set(sessionId, flush);
  return flush;
}

const FLUSH_MS = 500;

/** The interactive timeline publishes changes; the worker owns all search projection and writes. */
export function followSessionIndex(sessionId: string, timeline: SessionTimeline, source: () => IndexSource): () => void {
  const changed = new Map<string, TranscriptTurn>();
  const removed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reset = false;
  let initial = true;
  const report = (error: unknown) => log.warn('sessionIndex: update failed', { sessionId, error: String(error) });
  const requestSnapshot = async (force: boolean) => indexSessionRecord(sessionId, source(), { force, backfill: true });
  const flush = () => {
    timer = undefined;
    if (initial || reset) {
      void requestSnapshot(reset).catch(report);
      initial = false;
    }
    if (changed.size || removed.size) {
      void run({ kind: 'update', sessionId, turns: [...changed.values()], removed: [...removed] }).catch(report);
    }
    reset = false;
    changed.clear();
    removed.clear();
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
  };
  followers.add(unfollow);
  return unfollow;
}
